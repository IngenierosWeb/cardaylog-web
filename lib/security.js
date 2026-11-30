import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export const sessionCookie = '__Host-cardaylog-session';
export const flowCookie = '__Host-cardaylog-flow';
export const now = () => Math.floor(Date.now() / 1000);

export function seal(data, key, purpose) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(purpose));
  const payload = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
  return [iv, cipher.getAuthTag(), payload].map(value => value.toString('base64url')).join('.');
}

export function unseal(value, key, purpose) {
  try {
    const [iv, tag, payload] = value.split('.').map(part => Buffer.from(part, 'base64url'));
    if (iv.length !== 12 || tag.length !== 16) return null;
    const cipher = createDecipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(purpose));
    cipher.setAuthTag(tag);
    const data = JSON.parse(Buffer.concat([cipher.update(payload), cipher.final()]));
    return Number.isSafeInteger(data.exp) && data.exp > now() ? data : null;
  } catch {
    return null;
  }
}

export function cookie(name, value = '', age = 0) {
  return name + '=' + value + '; Path=/; Max-Age=' + age + '; HttpOnly; SameSite=Lax; Secure';
}

export function readCookie(req, name) {
  return (req.headers.cookie || '').split(';').map(s => s.trim())
    .find(s => s.startsWith(name + '='))?.slice(name.length + 1);
}

export function settings(env = process.env) {
  const origin = new URL(env.PORTAL_ORIGIN);
  const api = new URL(env.CAR_DAY_LOG_API_ORIGIN);
  const key = Buffer.from(env.SESSION_KEY || '', 'base64');
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/' ||
      api.protocol !== 'https:' || api.username || api.password || api.search || api.hash ||
      key.length !== 32 || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw new Error('Invalid configuration');
  }
  if (!api.pathname.endsWith('/')) api.pathname += '/';
  return { origin: origin.origin, api, key, clientId: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET };
}

export function validId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(id);
}

export function allowedDownload(value, api) {
  const url = new URL(value);
  const prefix = new URL('v1/web/download/', api);
  if (url.origin !== prefix.origin || !url.pathname.startsWith(prefix.pathname) ||
      url.username || url.password || url.hash || !url.pathname.slice(prefix.pathname.length) ||
      url.pathname.slice(prefix.pathname.length).includes('/')) throw new Error('Invalid ticket URL');
  return url.href;
}
