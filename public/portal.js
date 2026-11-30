const el = id => document.getElementById(id);
const status = el('status');
const garage = el('garage');
const login = el('login');
let selection = 0;
let selectedVehicle, pageCursor;
let selectedKind = 'documents';
const sectionLabels = { documents: 'documentos', trips: 'trayectos', results: 'resultados', files: 'archivos' };

function endpoint(action, args = {}) {
  return '/api/portal?' + new URLSearchParams({ action, ...args });
}

async function request(action, args) {
  const response = await fetch(endpoint(action, args), { cache: 'no-store' });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error(), { status: response.status, reason: body?.reason });
  }
  return response.json();
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function signedOut(message) {
  selection++;
  selectedVehicle = null;
  garage.hidden = true;
  el('logout').hidden = true;
  el('files').hidden = true;
  el('vehicles').replaceChildren();
  el('documents').replaceChildren();
  login.hidden = false;
  el('retry').hidden = true;
  status.textContent = message;
}

function garageUnavailable(message, retry = true) {
  signedOut(message);
  login.hidden = true;
  garage.hidden = false;
  el('logout').hidden = false;
  el('retry').hidden = !retry;
}

function docRow(vehicle, doc, kind) {
  const row = document.createElement('li');
  const copy = document.createElement('div');
  const previewable = doc.mimeType === 'application/pdf' || ['image/jpeg', 'image/png', 'image/webp'].includes(doc.mimeType);
  const extension = (doc.originalName || '').match(/\.([a-z0-9]{1,6})$/i)?.[1]?.toUpperCase();
  const format = doc.mimeType === 'application/pdf' ? 'PDF' : doc.mimeType?.startsWith('image/') ? 'Imagen' : extension;
  const date = /^\d{4}-\d{2}-\d{2}/.test(doc.date || '') ? doc.date.slice(0, 10).split('-').reverse().join('/') : '';
  const size = Number.isFinite(doc.sizeBytes) ? new Intl.NumberFormat('es', { maximumFractionDigits: 1 }).format(doc.sizeBytes / 1024) + ' kB' : '';
  copy.append(element('p', 'title', doc.title || doc.originalName || 'Documento'), element('p', 'meta', [format, date, size].filter(Boolean).join(' · ')));
  const actions = element('div', 'actions', '');
  if (doc.summary) copy.append(element('p', 'summary', doc.summary));
  if (kind !== 'documents') {
    const detail = element('details', 'record-details', '');
    detail.append(element('summary', 'action', 'Ver detalle'));
    const content = element('div', 'record-preview', '');
    detail.append(content);
    let loaded = false;
    detail.addEventListener('toggle', async () => {
      if (!detail.open || loaded) return;
      loaded = true;
      const current = selection;
      content.textContent = 'Cargando detalle…';
      try {
        const data = await request('history-detail', { vehicle, document: doc.id });
        content.replaceChildren(element('pre', '', data.preview || 'Sin vista previa de texto. Puedes descargar el archivo.'));
        if (data.truncated) content.append(element('p', 'meta', 'Vista previa parcial. Descarga el archivo para consultar el resto.'));
      } catch (error) {
        if (current !== selection) return;
        if (error.status === 401) return signedOut('La sesión ha caducado. Vuelve a acceder.');
        if (error.status === 403) return garageUnavailable('Tu cuenta ya no tiene acceso a este registro.');
        loaded = false;
        content.textContent = 'No se pudo cargar el detalle. Cierra y abre el detalle para reintentar.';
      }
    });
    copy.append(detail);
  }
  for (const [disposition, label] of [['inline', 'Abrir'], ['attachment', 'Descargar']]) {
    if (disposition === 'inline' && (!previewable || kind !== 'documents')) continue;
    const link = element('a', 'action', label);
    link.href = endpoint(kind === 'documents' ? 'content' : 'history-content', { vehicle, document: doc.id, disposition });
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', label + ' ' + (doc.title || doc.originalName || 'documento'));
    actions.append(link);
  }
  row.append(copy, actions);
  return row;
}

function choose(vehicle, button) {
  selectedVehicle = vehicle;
  selectedKind = 'documents';
  for (const item of el('vehicles').children) item.setAttribute('aria-pressed', String(item === button));
  el('files').hidden = false;
  el('files-title').textContent = vehicle.name;
  return loadSection();
}

async function loadSection(cursor = null) {
  const current = ++selection;
  const vehicle = selectedVehicle;
  if (!vehicle) return;
  const kind = selectedKind, labels = sectionLabels[kind];
  for (const item of el('sections').children) item.setAttribute('aria-pressed', String(item.dataset.kind === kind));
  const more = el('load-page');
  more.hidden = true;
  pageCursor = cursor;
  if (!cursor) el('documents').replaceChildren();
  const message = el('file-status');
  message.textContent = 'Cargando ' + labels + '…';
  try {
    const data = kind === 'documents' ? await request('documents', { vehicle: vehicle.id }) :
      await request('history', { vehicle: vehicle.id, kind, ...(cursor ? { cursor } : {}) });
    if (current !== selection) return;
    const items = kind === 'documents' ? data.documents : data.items;
    el('documents').append(...items.map(doc => docRow(vehicle.id, doc, kind)));
    pageCursor = data.nextCursor || null;
    more.hidden = !pageCursor;
    more.textContent = 'Cargar más';
    const hasItems = el('documents').childElementCount > 0;
    message.textContent = hasItems ? '' : pageCursor ? 'Hay más registros por consultar.' : 'No hay ' + labels + ' sincronizados para este vehículo.';
  } catch (error) {
    if (current !== selection) return;
    if (error.status === 401) return signedOut('La sesión ha caducado. Vuelve a acceder.');
    if (error.status === 403) return garageUnavailable('Tu cuenta de Google ya no tiene acceso a este vehículo. Consulta de nuevo el garaje o cierra la sesión para cambiar de cuenta.');
    message.textContent = 'No se han podido cargar los ' + labels + '.';
    more.textContent = 'Volver a intentar';
    more.hidden = false;
  }
}

async function start() {
  el('retry').hidden = true;
  status.textContent = 'Cargando el garaje…';
  const result = new URLSearchParams(location.search).get('access');
  if (result) history.replaceState(null, '', '/');
  try {
    const { vehicles } = await request('vehicles');
    garage.hidden = false;
    login.hidden = true;
    el('logout').hidden = false;
    const buttons = vehicles.map(vehicle => {
      const button = element('button', 'vehicle', vehicle.name);
      button.addEventListener('click', () => choose(vehicle, button));
      return button;
    });
    el('vehicles').replaceChildren(...buttons);
    status.textContent = vehicles.length ? '' : 'Tu cuenta aún no tiene vehículos asignados.';
    if (vehicles.length) await choose(vehicles[0], buttons[0]);
  } catch (error) {
    if (error.status === 401) {
      const messages = {
        cancelled: 'Has cancelado el acceso con Google. Puedes volver a intentarlo.',
        expired: 'La solicitud de acceso ha caducado o se ha abierto en otro navegador. Inicia el acceso de nuevo desde esta pestaña.',
        retry: 'No se pudo verificar el acceso con Google. Vuelve a intentarlo.',
        connected: 'Google ha confirmado tu identidad, pero el navegador no ha conservado la sesión. Permite las cookies de este sitio y vuelve a acceder.'
      };
      return signedOut(messages[result] || '');
    }
    if (error.reason === 'access_denied') return garageUnavailable('Tu cuenta de Google está identificada, pero no tiene acceso al garaje. Pide una invitación o cierra la sesión para cambiar de cuenta.');
    if (error.reason === 'archive_unavailable') return garageUnavailable('Has iniciado sesión con Google. El archivo de vehículos no está disponible en este momento. Puedes reintentar sin volver a identificarte.');
    signedOut(error.status === 503 ? 'El acceso está pendiente de configuración.' : 'No se pudo contactar con CarDayLog. Comprueba tu conexión y vuelve a intentarlo.');
    login.hidden = true;
    el('retry').hidden = false;
  }
}

el('retry').addEventListener('click', start);
for (const item of el('sections').children) {
  item.addEventListener('click', () => {
    selectedKind = item.dataset.kind;
    loadSection();
  });
}
el('load-page').addEventListener('click', () => loadSection(pageCursor));
el('logout').addEventListener('click', async () => {
  try {
    const response = await fetch('/auth/logout', { method: 'POST' });
    if (!response.ok) throw new Error();
    signedOut('Has cerrado sesión.');
  } catch { status.textContent = 'No se pudo cerrar la sesión. Inténtalo de nuevo.'; }
});
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
start();
