import { amount, documentCategory, documentFormat, duration, eventNames, metric, projectRoute, readingDate, tripField } from './vehicle-history.js';
import { endpoint } from './garage-api.js';

export function element(tag, className = '', text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(text, onClick) {
  const node = element('button', 'action', text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function link(text, href) {
  const node = element('a', 'action', text);
  node.href = href; node.target = '_blank'; node.rel = 'noopener noreferrer';
  return node;
}

function metricList(pairs) {
  const list = element('dl', 'metric-list');
  for (const { label, value } of pairs) {
    if (!label || value == null || value === '') continue;
    const pair = element('div', 'metric');
    pair.append(element('dt','metric-label',label), element('dd','metric-value',String(value)));
    list.append(pair);
  }
  return list;
}

function record(date, type, title, summary) {
  const row = element('li', 'record-row');
  const body = element('div','record-body');
  if (type !== title) body.append(element('span','event-type',type));
  body.append(element('h3','record-title',title));
  if (summary && summary !== title) body.append(element('p','record-meta',summary));
  row.append(element('span','record-date',readingDate(date)), body);
  return {row,body};
}

export function showOriginal(vehicle, doc) {
  const dialog = document.getElementById('viewer');
  const container = document.getElementById('original');
  const heading = document.getElementById('viewer-title');
  const args = {vehicle, document:doc.id};
  const url = endpoint('content', {...args, disposition:'inline'});
  const title = doc.title || doc.originalName || 'Documento';
  heading.textContent = title;
  container.replaceChildren();
  // Event attachments may lack their MIME. The browser selects the correct reader.
  const preview = doc.mimeType?.startsWith('image/') ? document.createElement('img') : document.createElement('iframe');
  preview.setAttribute(preview.tagName === 'IMG' ? 'alt' : 'title', title);
  preview.referrerPolicy = 'no-referrer';
  preview.src = url;
  container.append(preview);
  document.getElementById('viewer-actions').replaceChildren(link('Abrir original',url),
    link('Descargar',endpoint('content',{...args,disposition:'attachment'})));
  dialog.showModal();
}

export function documentRecord(vehicle, doc) {
  const {row,body} = record(doc.date,documentCategory(doc),doc.title || doc.originalName || 'Documento',
    [documentFormat(doc), metric(Number.isFinite(doc.sizeBytes) ? doc.sizeBytes / 1024 : null,'kB')].filter(Boolean).join(' · '));
  for (const event of doc.relatedEvents || []) {
    const type = eventNames[event.type];
    const label = event.title !== doc.title ? event.title : null;
    const context = [...new Set([type,label,event.date ? readingDate(event.date) : null].filter(Boolean))].join(' · ');
    if (context) body.append(element('p','record-meta',context));
  }
  const actions = element('div','record-actions');
  actions.append(button('Ver documento', () => showOriginal(vehicle,doc)),
    link('Descargar',endpoint('content',{vehicle, document:doc.id, disposition:'attachment'})));
  body.append(actions);
  return row;
}

function routeDiagram(trip) {
  const figure = element('figure','trip-trace');
  const lines = projectRoute(trip.routeSegments);
  if (!lines.length) {
    figure.append(element('figcaption','route-caption',trip.legacy ? 'La versión anterior del archivo no ofrece el recorrido GPS.' : 'Este trayecto no tiene posiciones GPS disponibles.'));
    return figure;
  }
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 560 220'); svg.setAttribute('role','img');
  svg.setAttribute('aria-label','Recorrido GPS del trayecto, con el norte arriba');
  for (const points of lines) {
    const shape = document.createElementNS(svg.namespaceURI,points.length === 1 ? 'circle' : 'polyline');
    if (points.length === 1) {
      shape.setAttribute('cx',points[0][0]);shape.setAttribute('cy',points[0][1]);shape.setAttribute('r','3');
    } else {
      shape.setAttribute('points',points.map(p=>p.map(x=>x.toFixed(2)).join(',')).join(' '));
      shape.setAttribute('fill','none');shape.setAttribute('stroke','currentColor');shape.setAttribute('stroke-width','3');
    }
    svg.append(shape);
  }
  figure.append(svg,element('figcaption','route-caption',trip.routeTruncated ? 'Recorrido parcial con los puntos disponibles.' : 'Recorrido GPS registrado · Norte arriba'));
  return figure;
}

export function tripDetail(trip) {
  const block = element('div','record-detail');
  const metrics = [
    {label:'Distancia',value:metric(trip.distanceKm,'km')}, {label:'Duración',value:duration(trip.durationSeconds)},
    {label:'Combustible estimado',value:metric(trip.estimatedLiters,'l')}, {label:'Cobertura de combustible',value:duration(trip.fuelCoveredSeconds)},
    {label:'Muestras',value:Number.isFinite(trip.samples) ? trip.samples : null}
  ];
  const shown = new Set(metrics.filter(item => item.value != null).map(item => item.label));
  if (shown.has('Distancia')) shown.add('Distancia registrada');
  const additional = (trip.details || []).filter(item => !shown.has(item.label)).map(tripField);
  block.append(metricList([...metrics, ...additional]),routeDiagram(trip));
  return block;
}

function tripDisclosure(tripId, loadTrip) {
  const details = element('details','record-detail');
  const toggle = element('summary','action','Ver trayecto');
  details.append(toggle);
  const panel = element('div');
  details.append(panel);
  let loaded = false;
  async function load() {
    toggle.textContent = details.open ? 'Ocultar trayecto' : 'Ver trayecto';
    if (!details.open || loaded) return;
    loaded = true;
    panel.textContent = 'Cargando trayecto…';
    try { panel.replaceChildren(tripDetail(await loadTrip(tripId))); }
    catch {
      loaded = false;
      panel.replaceChildren(element('p','notice','No se pudo cargar el trayecto.'), button('Volver a intentar',load));
    }
  }
  details.addEventListener('toggle',load);
  return details;
}

export function tripRecord(trip, loadTrip) {
  const instant = typeof trip.date === 'string' && /T\d{2}:\d{2}/.test(trip.date) ? new Date(trip.date) : null;
  const time = instant && !Number.isNaN(instant.getTime()) ? instant.toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit'}) : null;
  const {row,body} = record(trip.date,'Trayecto',time ? 'Salida a las ' + time : 'Trayecto registrado',trip.summary);
  body.append(metricList([{label:'Distancia',value:metric(trip.distanceKm,'km')}, {label:'Duración',value:duration(trip.durationSeconds)}]), tripDisclosure(trip.id,loadTrip));
  return row;
}

export function eventRecord(vehicle, event, loadTrip, documentsById) {
  const {row,body} = record(event.date,eventNames[event.type] || 'Evento',event.title,event.summary);
  const details = event.details || [];
  const fields = event.type === 'trip' ? details.map(tripField) : details;
  const summaryFields = event.type === 'trip' ? fields.filter(field => ['Distancia','Duración'].includes(field.label)) : fields;
  body.append(metricList([{label:'Kilometraje',value:metric(event.odometerKm,'km')},
    {label:'Importe',value:amount(event.amountEur)}, ...summaryFields]));
  if (event.type === 'trip') {
    const other = fields.filter(field => !summaryFields.includes(field));
    if (other.length) {
      const measurements = element('details','record-detail');
      measurements.append(element('summary','','Datos de medición'),metricList(other));
      body.append(measurements);
    }
  }
  if (event.tripId) body.append(tripDisclosure(event.tripId,loadTrip));
  if (event.sourceId) body.append(link('Descargar registro original',
    endpoint('history-content',{vehicle,document:event.sourceId,disposition:'attachment'})));
  const attachments = element('div','attachment-list');
  for (const attachment of event.attachments || []) {
    const doc = documentsById.get(attachment.id) || attachment;
    attachments.append(button(attachment.title || 'Ver documento adjunto', () => showOriginal(vehicle,doc)));
  }
  if (attachments.childElementCount) body.append(attachments);
  return row;
}

export function technicalRecord(vehicle, file) {
  const {row,body} = record(file.date,'Archivo técnico',file.title || file.originalName,file.summary);
  body.append(link('Descargar archivo',endpoint('history-content',{vehicle, document:file.id, disposition:'attachment'})));
  return row;
}

const localTimestamp = new Intl.DateTimeFormat('es-ES', {dateStyle:'short',timeStyle:'medium'});
function energySeries({label,unit,points,estimatedTime,truncated}) {
  const disclosure = element('details','record-detail energy-series');
  disclosure.append(element('summary','action',label + ' · ' + points.length + (points.length === 1 ? ' muestra' : ' muestras')));
  const samples = [...points].sort((a,b) => Date.parse(a.at)-Date.parse(b.at));
  const first = Date.parse(samples[0].at), last = Date.parse(samples.at(-1).at);
  const values = samples.map(p => p.value);
  const low = Math.min(...values), high = Math.max(...values);
  const chart = document.createElementNS('http://www.w3.org/2000/svg','svg');
  chart.setAttribute('viewBox','0 0 360 96');
  chart.setAttribute('aria-hidden','true');
  const position = (v, min, max, length) => max === min ? length / 2 : (v-min)/(max-min)*length;
  for (const point of samples) {
    const dot = document.createElementNS(chart.namespaceURI,'circle');
    dot.setAttribute('cx',String(4+position(Date.parse(point.at),first,last,352)));
    dot.setAttribute('cy',String(92-position(point.value,low,high,88)));
    dot.setAttribute('r','2.3'); dot.setAttribute('fill','currentColor');
    chart.append(dot);
  }
  disclosure.append(chart,element('p','record-meta','Rango registrado: '+metric(low,unit)+' – '+metric(high,unit)));
  if (estimatedTime) disclosure.append(element('p','record-meta','Las horas de estas muestras son aproximadas.'));
  if (truncated) disclosure.append(element('p','record-meta','Se muestra una selección de las muestras archivadas.'));
  const readings = element('table','energy-readings');
  const head = readings.createTHead().insertRow();
  for (const title of ['Fecha y hora',label]) head.append(element('th','',title));
  const body = readings.createTBody();
  for (const point of samples) {
    const tr = body.insertRow();
    tr.insertCell().textContent = localTimestamp.format(new Date(point.at));
    tr.insertCell().textContent = metric(point.value,unit);
  }
  disclosure.append(readings);
  return disclosure;
}

export function energyRecord(device) {
  const {row,body} = record(device.latestAt,'Victron',device.name,
    device.type === 'smartshunt' ? 'Monitor de batería' : device.type === 'smartsolar' ? 'Regulador solar' : '');
  const newest = Date.parse(device.latestAt);
  if (Number.isFinite(newest)) body.append(element('p','record-meta','Última lectura archivada: '+localTimestamp.format(new Date(newest))));
  const fields = device.metrics.map(({label,value,unit}) => ({label,value:metric(value,unit)}));
  if (Number.isSafeInteger(device.history.blocks)) fields.push({label:'Bloques archivados',value:device.history.blocks});
  if (Number.isSafeInteger(device.history.readings)) fields.push({label:'Muestras archivadas',value:device.history.readings});
  body.append(metricList(fields));
  const coverage = {partial:'Historial parcial del dispositivo.',available_device_history:'Historial disponible en el dispositivo.'};
  if (coverage[device.history.coverage]) body.append(element('p','record-meta',coverage[device.history.coverage]));
  for (const sample of device.series) {
    if (sample.points.length) body.append(energySeries(sample));
  }
  return row;
}

export function archiveRecord(item, vehicleNames) {
  const {row,body} = record(item.updatedAt,item.category,item.name,
    item.vehicleId ? vehicleNames.get(item.vehicleId) || 'Vehículo asignado' : 'Pendiente de identificar el vehículo');
  body.append(metricList([{label:'Estado',value:item.status},{label:'Tamaño',value:metric(Number.isFinite(item.sizeBytes) ? item.sizeBytes / 1024 : null,'kB')}]));
  if (item.canDownload) body.append(link('Descargar original',endpoint('archive-content',{document:item.id})));
  return row;
}
