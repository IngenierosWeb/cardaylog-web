const numbers = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 });
const euro = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
export const metric = (value, unit) => Number.isFinite(value) ? numbers.format(value) + ' ' + unit : null;
export const amount = value => Number.isFinite(value) ? euro.format(value) : null;

export function duration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  if (minutes >= 60) return Math.floor(minutes / 60) + ' h ' + minutes % 60 + ' min';
  if (!minutes) return total + ' s';
  return minutes + ' min' + (total % 60 ? ' ' + total % 60 + ' s' : '');
}

export function readingDate(value) {
  if (typeof value !== 'string' || value.length === 0) return 'Fecha pendiente';
  const day = /^(\d{4})-(\d{2})-(\d{2})(?:T| |$)/.exec(value);
  if (day) return day[3] + '/' + day[2] + '/' + day[1];
  const month = /^(\d{4})-(\d{2})$/.exec(value);
  return month ? month[2] + '/' + month[1] : value;
}

export const eventNames = {
  maintenance: 'Mantenimiento', inspection: 'ITV', refuel: 'Repostaje',
  diagnostic: 'Diagnóstico', trip: 'Trayecto'
};

const formats = new Map([
  ['application/pdf','PDF'], ['image/jpeg','JPEG'], ['image/png','PNG'], ['image/webp','WebP']
]);
export const physicalDocument = doc => formats.has(doc.mimeType) && !/\.(?:md|txt|jsonl?|csv)$/i.test(doc.originalName || '');
export const documentFormat = doc => formats.get(doc.mimeType);
export function documentCategory(doc) {
  const category = String(doc.category || '').trim().replace(/[_-]+/g, ' ');
  return category ? category[0].toLocaleUpperCase('es') + category.slice(1) : 'Sin categoría';
}

// Each polyline stays within its recorded segment, including when GPS coverage drops.
export function projectRoute(segments, width = 560, height = 220) {
  const pieces = [];
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const segment of Array.isArray(segments) ? segments : []) {
    if (!Array.isArray(segment)) continue;
    let piece = [];
    for (const entry of segment) {
      if (!Array.isArray(entry) || !Number.isFinite(entry[0]) || !Number.isFinite(entry[1]) ||
          Math.abs(entry[0]) > 90 || Math.abs(entry[1]) > 180) {
        if (piece.length) pieces.push(piece);
        piece = [];
        continue;
      }
      const [lat, lon] = entry;
      minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
      minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
      piece.push([lat, lon]);
    }
    if (piece.length) pieces.push(piece);
  }
  if (!pieces.length) return [];
  const lonScale = Math.cos((minLat + maxLat) * Math.PI / 360);
  const scale = Math.min((width - 24) / Math.max(1e-8, (maxLon - minLon) * lonScale), (height - 24) / Math.max(1e-8, maxLat - minLat));
  const midLat = (maxLat + minLat) / 2, midLon = (maxLon + minLon) / 2;
  return pieces.map(line => line.map(([lat,lon]) => [
    width / 2 + (lon-midLon)*lonScale*scale, height / 2 - (lat-midLat)*scale
  ]));
}

export function tripField(field) {
  const raw = String(field.value ?? '').trim();
  const match = /^(\d+(?:[.,]\d+)?)(?:\s*(km|s))?$/.exec(raw);
  if (!match) return field;
  const number = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(number)) return field;
  if (field.label === 'Distancia registrada' && match[2] === 'km') return {label:'Distancia', value:metric(number,'km')};
  if (['Duración','Cobertura de combustible'].includes(field.label) && match[2] === 's') return {...field,value:duration(number)};
  if (field.label === 'Muestras' && !match[2]) return {...field,value:numbers.format(number)};
  return field;
}
