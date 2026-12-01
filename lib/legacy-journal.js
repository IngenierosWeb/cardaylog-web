import { validId, allowedDownload } from './security.js';

const limit = 1024 * 1024;
const str = value => typeof value === 'string' ? value.trim() : '';
const number = value => Number.isFinite(value) ? value : null;
const list = value => Array.isArray(value) ? value.filter(row => row && typeof row === 'object') : [];
const field = (label,value) => value == null || value === '' ? [] : [{label,value:String(value)}];
const stamp = value => /^\d{4}(?:-\d\d(?:-\d\d(?:[T ].*)?)?)?$/.test(str(value)) ? value : null;

async function json(response) {
  if (!response.ok) throw Object.assign(new Error('Archive request failed'),{status:response.status});
  return response.json();
}

async function payloadOf(item,read,api) {
  if (!validId(item.id)) return null;
  const record = await json(await read('/history/'+item.id));
  if (!record.truncated) {
    try { return JSON.parse(record.preview); } catch { return null; }
  }
  return originalJson(item,read,api,'history');
}

async function originalJson(item,read,api,collection) {
  if (!validId(item.id) || !Number.isSafeInteger(item.sizeBytes) || item.sizeBytes <= 0 || item.sizeBytes > limit) return null;
  const ticket = await json(await read('/'+collection+'/'+item.id+'/link?disposition=attachment'));
  const file = await fetch(allowedDownload(ticket.url,api), {redirect:'error',cache:'no-store',signal:AbortSignal.timeout(6000)});
  if (!file.ok) throw Object.assign(new Error('Original unavailable'),{status:file.status});
  if (Number(file.headers.get('content-length')) !== item.sizeBytes) { await file.body?.cancel(); return null; }
  const reader = file.body.getReader(), chunks=[];
  let bytes=0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > item.sizeBytes) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  if (bytes !== item.sizeBytes) return null;
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/,'')); } catch { return null; }
}

function documentIndex(documents) {
  const byName = new Map();
  for (const doc of documents) {
    const name = str(doc.originalName).normalize('NFC').toLowerCase();
    if (!name || !validId(doc.id)) continue;
    byName.set(name, byName.has(name) ? null : {id:doc.id,title:doc.title,mimeType:doc.mimeType});
  }
  return path => byName.get(str(path).split(/[/\\]/).pop().normalize('NFC').toLowerCase());
}

function legacyEvents(item,payload,lookup) {
  const base={summary:'',odometerKm:null,amountEur:null,details:[],attachments:[]};
  if (Array.isArray(payload?.inspections)) return list(payload.inspections).map((row,i)=>{
    const when=stamp(row.date);
    const document=lookup(row.photo) || (when && lookup(String(i+1).padStart(2,'0')+'-itv-'+when+'.jpg'));
    return {...base,id:item.id+'-'+i,type:'inspection',title:'Inspección ITV',date:when,summary:str(row.result),
      odometerKm:number(row.km),attachments:document?[document]:[],
      details:[...field('Estación',str(row.station)),...field('Próxima ITV',stamp(row.next_date)),
        ...list(row.defects).flatMap(d=>field('Defecto',[d.code,d.severity,d.description].map(str).filter(Boolean).join(' · ')))]};
  });
  if (Array.isArray(payload?.documentos)) {
    const photos = new Map(list(payload.fuentes).map(p=>[p.id,p.archivo]));
    const providers = new Map(list(payload.proveedores).map(p=>[p.id,str(p.nombre_comercial)||str(p.nombre)]));
    const seen=new Set();
    return list(payload.documentos).flatMap((row,i)=>{
      if (row.id && seen.has(row.id)) return [];
      if (row.id) seen.add(row.id);
      const parts=list(row.lineas).map(l=>str(l.descripcion_impresa)).filter(Boolean);
      const printed=str(row.tipo_impreso).replaceAll('_',' ');
      const price=number(row.total_centimos) == null ? number(row.total_eur) : row.total_centimos/100;
      return [{...base,id:item.id+'-'+i,type:'maintenance',title:parts[0] || printed || 'Mantenimiento',
        date:stamp(row.fecha),summary:providers.get(row.proveedor_id) || '',
        odometerKm:row.kilometraje_utilizable === true ? number(row.kilometraje_impreso) : null,
        amountEur:row.incluir_en_totales === true ? price : null,
        details:[...field('Documento',printed),...parts.slice(1).flatMap(p=>field('Concepto',p)),
          ...field('Contabilidad',row.incluir_en_totales === false ? 'Excluido del total del expediente' : '')],
        attachments:(Array.isArray(row.fotos_ids)?row.fotos_ids:[]).map(id=>lookup(photos.get(id))).filter(Boolean)}];
    });
  }
  return [{...base,id:item.id,type:'archive',title:str(item.title) || 'Registro archivado',date:null,
    summary:str(item.summary) || 'Colección disponible en su formato original.',sourceId:item.id}];
}

function refueling(item,record,lookup) {
  if (!record || record.type !== 'refuel' || !str(record.id)) return null;
  const cost = number(record.amount_eur) ?? (Number.isSafeInteger(record.amount_cents) ? record.amount_cents / 100 : null);
  const when = stamp(record.refueled_at_local) || stamp(record.refueled_at);
  const attachments = new Map();
  for (const proof of Array.isArray(record.evidence) ? record.evidence : [record.evidence]) {
    const doc = lookup(proof?.file || proof?.photo);
    if (doc) attachments.set(doc.id,doc);
  }
  return {id:item.id,type:'refuel',title:'Repostaje',date:when,odometerKm:number(record.odometer_km),
    amountEur:cost,summary:str(record.station?.name) || str(record.station),
    details:[...field('Volumen',number(record.liters) == null ? null : record.liters+' L'),
      ...field('Precio unitario',number(record.price_per_liter_eur) == null ? null : record.price_per_liter_eur+' €/L'),
      ...field('Depósito',typeof record.full_tank === 'boolean' ? (record.full_tank ? 'Lleno' : 'Parcial') : '')],
    attachments:[...attachments.values()]};
}

export async function legacyView({action,trip,cursor,read,api}) {
  if (cursor && !/^\d{1,20}$/.test(cursor)) throw Object.assign(new Error('Invalid legacy cursor'),{status:400});
  const kind=action === 'timeline' ? 'results' : 'trips';
  if (action === 'trip') {
    const detail=await json(await read('/history/'+trip));
    if (detail.item?.kind !== 'trips') throw Object.assign(new Error('Missing trip'),{status:404});
    let payload;
    try { payload=JSON.parse(detail.preview); } catch { payload={}; }
    return {trip:{id:trip,date:stamp(payload.started),endedAt:stamp(payload.ended),distanceKm:number(payload.distance_km),
      durationSeconds:number(payload.duration_seconds),samples:number(payload.samples),estimatedLiters:payload.fuel_covered_seconds>0?number(payload.estimated_liters):null,
      fuelCoveredSeconds:number(payload.fuel_covered_seconds),details:[],routeSegments:[],routeTruncated:false,
      summary:str(detail.item.summary),legacy:true},legacy:true};
  }
  const page=await json(await read('/history?'+new URLSearchParams({kind,...(cursor?{cursor}:{})})));
  if (!Array.isArray(page.items)) throw new Error('Invalid legacy collection');
  if (action==='trips') return {trips:page.items.filter(item=>validId(item.id)).map(item=>({id:item.id,date:null,
    summary:str(item.summary),details:[],legacy:true})),nextCursor:page.nextCursor,legacy:true};
  const docs=(await json(await read('/documents'))).documents || [];
  const lookup=documentIndex(docs.filter(doc=>!doc.mimeType || ['application/pdf','image/jpeg','image/webp','image/png'].includes(doc.mimeType)));
  const events=[];
  for (const item of page.items) {
    if (!validId(item.id)) continue;
    const known=/(?:historial-mantenimiento|datos-itv)\.json$/i.test(item.originalName);
    const payload=known ? await payloadOf(item,read,api) : null;
    events.push(...legacyEvents(item,payload,lookup));
  }
  if (!cursor) {
    const seen=new Set();
    for (const item of docs.filter(doc=>/^\d+-repostaje\.json$/i.test(str(doc.originalName)))) {
      const source=await originalJson(item,read,api,'documents');
      const event=refueling(item,source,lookup);
      if (event && !seen.has(source.id)) {
        events.push(event);
        seen.add(source.id);
      }
    }
  }
  events.sort((a,b)=>(b.date || '').localeCompare(a.date || ''));
  return {events,nextCursor:page.nextCursor,legacy:true};
}
