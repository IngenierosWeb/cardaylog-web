const el = id => document.getElementById(id);
const status = el('status');
const garage = el('garage');
const login = el('login');
let selection = 0;

function endpoint(action, args = {}) {
  return '/api/portal?' + new URLSearchParams({ action, ...args });
}

async function request(action, args) {
  const response = await fetch(endpoint(action, args), { cache: 'no-store' });
  if (!response.ok) throw Object.assign(new Error(), { status: response.status });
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
  garage.hidden = true;
  el('logout').hidden = true;
  el('files').hidden = true;
  el('vehicles').replaceChildren();
  el('documents').replaceChildren();
  login.hidden = false;
  status.textContent = message;
}

function docRow(vehicle, doc) {
  const row = document.createElement('li');
  const copy = document.createElement('div');
  const format = doc.mimeType === 'application/pdf' ? 'PDF' : doc.mimeType?.startsWith('image/') ? 'Imagen' : '';
  const date = /^\d{4}-\d{2}-\d{2}/.test(doc.date || '') ? doc.date.slice(0, 10).split('-').reverse().join('/') : '';
  const size = Number.isFinite(doc.sizeBytes) ? new Intl.NumberFormat('es', { maximumFractionDigits: 1 }).format(doc.sizeBytes / 1024) + ' kB' : '';
  copy.append(element('p', 'title', doc.title || doc.originalName || 'Documento'), element('p', 'meta', [format, date, size].filter(Boolean).join(' · ')));
  const actions = element('div', 'actions', '');
  for (const [disposition, label] of [['inline', 'Abrir'], ['attachment', 'Descargar']]) {
    const link = element('a', 'action', label);
    link.href = endpoint('content', { vehicle, document: doc.id, disposition });
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', label + ' ' + (doc.title || doc.originalName || 'documento'));
    actions.append(link);
  }
  row.append(copy, actions);
  return row;
}

async function choose(vehicle, button) {
  const current = ++selection;
  for (const item of el('vehicles').children) item.setAttribute('aria-pressed', String(item === button));
  el('files').hidden = false;
  el('files-title').textContent = 'Documentación de ' + vehicle.name;
  el('documents').replaceChildren();
  const message = el('file-status');
  message.textContent = 'Cargando documentos…';
  try {
    const { documents } = await request('documents', { vehicle: vehicle.id });
    if (current !== selection) return;
    el('documents').replaceChildren(...documents.map(doc => docRow(vehicle.id, doc)));
    message.textContent = documents.length ? '' : 'Todavía no hay documentos para este vehículo.';
  } catch (error) {
    if (current !== selection) return;
    if (error.status === 401) return signedOut('La sesión ha caducado. Vuelve a acceder.');
    if (error.status === 403) return signedOut('Tu cuenta ha perdido el acceso. Vuelve a identificarte.');
    message.textContent = 'No se pudo cargar la documentación. Selecciona el vehículo para reintentar.';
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
    if (error.status === 401 || error.status === 403) {
      const denied = result === 'denied' || error.status === 403;
      return signedOut(denied ? 'Esta cuenta no tiene acceso al garaje.' : result === 'retry' ? 'No se pudo completar el acceso. Inténtalo de nuevo.' : '');
    }
    signedOut(error.status === 503 ? 'El acceso está pendiente de configuración.' : 'El servicio no está disponible en este momento.');
    login.querySelector('.primary').hidden = true;
    el('retry').hidden = false;
  }
}

el('retry').addEventListener('click', () => { login.querySelector('.primary').hidden = false; start(); });
el('logout').addEventListener('click', async () => {
  try {
    const response = await fetch('/auth/logout', { method: 'POST' });
    if (!response.ok) throw new Error();
    signedOut('Has cerrado sesión.');
  } catch { status.textContent = 'No se pudo cerrar la sesión. Inténtalo de nuevo.'; }
});
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
start();
