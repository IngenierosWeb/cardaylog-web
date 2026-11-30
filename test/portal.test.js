import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import handler from '../api/portal.js';
import { allowedDownload, cookie, flowCookie, now, seal, sessionCookie, unseal } from '../lib/security.js';

const key = randomBytes(32);
const origin = 'https://portal.example';
const api = new URL('https://archive.example/jumper-api/');
Object.assign(process.env, { PORTAL_ORIGIN: origin, CAR_DAY_LOG_API_ORIGIN: api.href, GOOGLE_CLIENT_ID: 'test', GOOGLE_CLIENT_SECRET: 'test-secret', SESSION_KEY: key.toString('base64') });

async function invoke(query, { signedIn = true, headers = {}, method = 'GET' } = {}) {
  const token = seal({ token: 'synthetic-id-token', exp: now() + 600 }, key, sessionCookie);
  const req = { headers: { host: 'portal.example', cookie: signedIn ? cookie(sessionCookie, token, 600).split(';')[0] : '', ...headers }, query, method };
  const res = { code: 200, headers: {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; }, setHeader(k, v) { this.headers[k] = v; }, end() {} };
  await handler(req, res);
  return res;
}

test('sellado ligado al tipo de cookie y a su caducidad', () => {
  const data = { exp: now() + 600, token: 'test' };
  const value = seal(data, key, sessionCookie);
  assert.deepEqual(unseal(value, key, sessionCookie), data);
  assert.equal(unseal(value, key, flowCookie), null);
  assert.equal(unseal(seal({ exp: now() - 1 }, key, sessionCookie), key, sessionCookie), null);
});

test('origen, autenticación y cierre de sesión', async () => {
  assert.equal((await invoke({ action: 'vehicles' }, { signedIn: false })).code, 401);
  assert.equal((await invoke({ action: 'vehicles' }, { headers: { host: 'preview.example' } })).code, 403);
  assert.equal((await invoke({ action: 'logout' }, { method: 'POST', headers: { origin: 'https://external.example' } })).code, 403);
  const result = await invoke({ action: 'logout' }, { method: 'POST', headers: { origin } });
  assert.equal(result.code, 204);
  assert.ok(result.headers['Set-Cookie'].every(item => item.includes('Max-Age=0')));
});

test('OAuth con Google usa callback fijo, PKCE, nonce y state; callback inválido se cierra', async () => {
  const start = await invoke({ action: 'google' });
  const url = new URL(start.headers.Location);
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.searchParams.get('redirect_uri'), origin + '/auth/callback');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(url.searchParams.get('nonce') && url.searchParams.get('state'));
  assert.match(start.headers['Set-Cookie'], /HttpOnly; SameSite=Lax; Secure/);
  const bad = await invoke({ action: 'callback', code: 'unused', state: 'mismatch' });
  assert.equal(bad.headers.Location, '/?access=retry');
});

test('el listado utiliza token de usuario y conserva el prefijo del archivo', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, api.href + 'v1/web/vehicles');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-id-token');
    return Response.json({ vehicles: [{ id: 'demo', name: 'Vehículo de prueba', privateColumn: 'omit' }] });
  });
  const response = await invoke({ action: 'vehicles' });
  assert.deepEqual(response.body, { vehicles: [{ id: 'demo', name: 'Vehículo de prueba' }] });
  assert.match(response.headers['Cache-Control'], /no-store/);
});

test('rechaza identificadores inválidos y propaga denegaciones del archivo', async t => {
  assert.equal((await invoke({ action: 'documents', vehicle: '../private' })).code, 400);
  t.mock.method(globalThis, 'fetch', async () => Response.json({}, { status: 403 }));
  const response = await invoke({ action: 'documents', vehicle: 'demo' });
  assert.equal(response.code, 403);
  assert.match(response.headers['Set-Cookie'], /Max-Age=0/);
});

test('redirige al ticket del backend y rechaza destinos externos', async t => {
  const url = api.href + 'v1/web/download/short-lived';
  t.mock.method(globalThis, 'fetch', async (input) => {
    assert.equal(input.href, api.href + 'v1/web/vehicles/demo/documents/doc/link?disposition=attachment');
    return Response.json({ url });
  });
  const response = await invoke({ action: 'content', vehicle: 'demo', document: 'doc', disposition: 'attachment' });
  assert.equal(response.code, 303);
  assert.equal(response.headers.Location, url);
  assert.throws(() => allowedDownload('https://external.example/receipt', api));
  assert.throws(() => allowedDownload(api.href + 'admin', api));
});
