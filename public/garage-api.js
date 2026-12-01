export function endpoint(action, args = {}) {
  return '/api/portal?' + new URLSearchParams({ action, ...args });
}
export async function request(action, args) {
  const response = await fetch(endpoint(action, args), { cache: 'no-store' });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error(), { status: response.status, reason: body?.reason });
  }
  return response.json();
}

export const sections = {
  energy: {title:'Energía Victron', empty:'Aún no hay lecturas Victron archivadas para este vehículo.', key:'devices'},
  timeline: { title: 'Historial', empty: 'Aún no hay eventos registrados.', key: 'events' },
  trips: { title: 'Trayectos', empty: 'Aún no hay trayectos sincronizados.', key: 'trips' },
  documents: { title: 'Documentos', empty: 'Aún no hay documentos físicos en esta categoría.', key: 'documents' },
  files: { title: 'Archivos técnicos', empty: 'Aún no hay archivos técnicos sincronizados.', key: 'items' }
};

export async function vehiclePage(vehicle, section, cursor) {
  const query = { vehicle, ...(cursor ? {cursor} : {}) };
  const result = section === 'files' ? await request('history', {...query, kind: 'files'}) : await request(section, query);
  const rows = result[sections[section].key];
  if (!Array.isArray(rows)) throw new Error('Invalid collection');
  return { rows, nextCursor: result.nextCursor || null, legacy:result.legacy === true };
}
