import { element, eventRecord, tripRecord, documentRecord, technicalRecord, energyRecord, archiveRecord } from './garage-components.js';
import { sections, request, vehiclePage } from './garage-api.js';
import { physicalDocument, documentCategory } from './vehicle-history.js';

const el = id => document.getElementById(id);
const status = el('status'), garage = el('garage'), login = el('login');
let selection = 0, selectedVehicle, pageCursor;
let selectedKind = 'timeline';
let vehicleOptions = [];
let documents = [];
let documentsById = new Map();
let archiveInfo, archiveCursor, vehicleNames = new Map();

function signedOut(message) {
  selection++;
  selectedVehicle = null;
  garage.hidden = true;
  el('logout').hidden = true;
  el('account-menu').hidden = true;
  el('account-menu').open = false;
  el('vehicle-picker').hidden = true;
  el('files').hidden = true;
  archiveInfo = null;
  vehicleNames.clear();
  el('open-archive').hidden = true;
  el('account-archive').hidden = true;
  el('archive-rows').replaceChildren();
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
  el('account-menu').hidden = false;
  el('retry').hidden = !retry;
}

function choose(vehicle) {
  selectedVehicle = vehicle;
  selectedKind = 'timeline';
  el('account-archive').hidden = true;
  el('open-archive').hidden = !archiveInfo;
  el('energy-tab').hidden = vehicle.hasEnergy !== true;
  documents = [];
  documentsById = new Map();
  el('vehicles').value = vehicle.id;
  el('files').hidden = false;
  el('files-title').textContent = vehicle.name;
  return loadSection();
}

function onAccessError(error) {
  if (error.status === 401) {
    signedOut('La sesión ha caducado. Vuelve a acceder.');
    return true;
  }
  if (error.status === 403) {
    garageUnavailable('Tu cuenta ya no tiene acceso a este vehículo. Consulta de nuevo el garaje o cambia de cuenta.');
    return true;
  }
  return false;
}

function displayDocuments() {
  const category = el('category').value;
  const filtered = documents.filter(doc => !category || documentCategory(doc) === category);
  el('documents').replaceChildren(...filtered.map(doc => documentRecord(selectedVehicle.id,doc)));
  el('file-status').textContent = filtered.length ? '' : sections.documents.empty;
}

function showCategories(rows) {
  documents = rows.filter(physicalDocument);
  documentsById = new Map(documents.map(doc => [doc.id,doc]));
  const categories = [...new Set(documents.map(documentCategory))].sort((a,b) => a.localeCompare(b,'es'));
  const all = element('option','','Todas'); all.value = '';
  el('category').replaceChildren(all,...categories.map(name => { const option = element('option','',name); option.value = name; return option; }));
  el('category-filter').hidden = categories.length < 2;
  displayDocuments();
}

async function loadSection(cursor = null) {
  const current = ++selection, vehicle = selectedVehicle;
  if (!vehicle) return;
  const kind = selectedKind, section = sections[kind];
  el('section-title').textContent = section.title;
  for (const tab of el('sections').children) tab.setAttribute('aria-pressed', String(tab.dataset.kind === kind));
  const more = el('load-page'), message = el('file-status');
  el('category-filter').hidden = true;
  more.hidden = true;
  pageCursor = cursor;
  if (!cursor) el('documents').replaceChildren();
  message.textContent = 'Cargando ' + section.title.toLocaleLowerCase('es') + '…';
  try {
    const {rows,nextCursor,legacy} = await vehiclePage(vehicle.id,kind,cursor);
    if (current !== selection) return;
    if (kind === 'documents') return showCategories(rows);
    const loadTrip = async trip => {
      try { return (await request('trip',{vehicle:vehicle.id,trip})).trip; }
      catch (error) { if (selectedVehicle?.id === vehicle.id) onAccessError(error); throw error; }
    };
    const render = kind === 'timeline' ? row => eventRecord(vehicle.id,row,loadTrip,documentsById) :
      kind === 'trips' ? row => tripRecord(row,loadTrip) :
      kind === 'energy' ? energyRecord : row => technicalRecord(vehicle.id,row);
    el('documents').append(...rows.map(render));
    pageCursor = nextCursor;
    more.hidden = !pageCursor;
    more.textContent = 'Cargar más';
    message.textContent = el('documents').childElementCount ? (legacy ? 'Vista de las colecciones sincronizadas con la versión anterior del archivo.' : '') :
      nextCursor ? 'Hay más registros por consultar.' : section.empty;
  } catch (error) {
    if (current !== selection || onAccessError(error)) return;
    message.textContent = error.status === 404 && (kind === 'timeline' || kind === 'trips')
      ? 'El archivo aún no ofrece esta vista. Puedes consultar los documentos y los archivos técnicos sincronizados.'
      : 'No se pudo cargar esta sección.';
    more.textContent = 'Volver a intentar'; more.hidden = false;
  }
}

el('category').addEventListener('change',displayDocuments);
el('viewer').addEventListener('close',() => el('original').replaceChildren());

async function showArchive(cursor = null) {
  if (!archiveInfo) return;
  const current = ++selection, scope = el('archive-scope').value;
  const rows = el('archive-rows'), message = el('archive-status'), more = el('archive-more');
  selectedVehicle = null;
  el('vehicles').value = '';
  el('account-menu').open = false;
  el('files').hidden = true;
  el('open-archive').hidden = true;
  el('account-archive').hidden = false;
  if (!cursor) rows.replaceChildren();
  more.hidden = true;
  archiveCursor = cursor;
  message.textContent = 'Cargando registros.';
  try {
    const data = await request('archive',{scope,...(cursor ? {cursor} : {})});
    if (selection !== current) return;
    rows.append(...data.items.map(item => archiveRecord(item,vehicleNames)));
    message.textContent = rows.childElementCount ? '' :
      scope === 'unassigned' ? 'Todos los registros tienen un vehículo identificado.' : 'Todavía no hay registros archivados.';
    archiveCursor = data.nextCursor;
    more.hidden = !archiveCursor;
    more.textContent = 'Cargar más';
  } catch (error) {
    if (selection !== current || onAccessError(error)) return;
    message.textContent = 'No se pudo consultar el archivo de la cuenta.';
    more.textContent = 'Volver a intentar';
    more.hidden = false;
  }
}
el('open-archive').addEventListener('click',() => showArchive());
el('archive-scope').addEventListener('change',() => showArchive());
el('archive-more').addEventListener('click',() => showArchive(archiveCursor));

async function start() {
  el('retry').hidden = true;
  status.textContent = 'Cargando el garaje…';
  const result = new URLSearchParams(location.search).get('access');
  if (result) history.replaceState(null, '', '/');
  try {
    const { vehicles,archive } = await request('vehicles');
    archiveInfo = archive;
    vehicleNames = new Map(vehicles.map(vehicle => [vehicle.id,vehicle.name]));
    el('open-archive').hidden = !archive;
    if (archive) {
      el('archive-scope').options[0].textContent = 'Todos los registros ('+archive.totalSources+')';
      el('archive-scope').options[1].textContent = 'Sin vehículo identificado ('+archive.unassignedCount+')';
    }
    garage.hidden = false;
    login.hidden = true;
    el('logout').hidden = false;
  el('account-menu').hidden = false;
    vehicleOptions = vehicles;
    const placeholder = new Option('Selecciona un vehículo', '');
    placeholder.disabled = true;
    el('vehicles').replaceChildren(placeholder, ...vehicles.map(vehicle => new Option(vehicle.name, vehicle.id)));
    el('vehicle-picker').hidden = !vehicles.length;
    status.textContent = vehicles.length || archive ? '' : 'Tu cuenta aún no tiene vehículos asignados.';
    if (vehicles.length) await choose(vehicles[0]);
    else if (archive) await showArchive();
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

const accountMenu = el('account-menu');
document.addEventListener('click', event => {
  if (accountMenu.open && !accountMenu.contains(event.target)) accountMenu.open = false;
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && accountMenu.open) {
    accountMenu.open = false;
    accountMenu.querySelector('summary').focus();
  }
});
el('vehicles').addEventListener('change', event => {
  const vehicle = vehicleOptions.find(item => item.id === event.target.value);
  if (vehicle) choose(vehicle);
});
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
