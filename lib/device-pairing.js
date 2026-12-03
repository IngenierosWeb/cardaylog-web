import { readCookie, sessionCookie, unseal } from './security.js';

// Google verified the token before it was sealed into the server-side session.
// Only the confirmed address is useful on the confirmation screen.
export function accountLabel(idToken) {
  try {
    const claims = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8'));
    return claims.email_verified === true && typeof claims.email === 'string' ? claims.email : null;
  } catch {
    return null;
  }
}

export async function devicePairing(req, res, config, action) {
  const reject = status => res.status(status).json({ error: status });
  const list = action === 'pair-devices';
  if (req.method !== (list ? 'GET' : 'POST')) return reject(405);
  if (!list && req.headers.origin !== config.origin) return reject(403);
  if (!list && req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return reject(415);
  const session = unseal(readCookie(req, sessionCookie), config.key, sessionCookie);
  if (!session) return reject(401);
  const operation = { 'pair-devices': '', 'pair-review': '/review', 'pair-confirm': '/confirm', 'pair-revoke': '/revoke' }[action];
  const code = req.body?.userCode;
  const producer = req.body?.producerId;
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  if (operation === '/revoke') {
    if (typeof producer !== 'string' || !uuid.test(producer)) return reject(400);
  } else if (!list && (typeof code !== 'string' || !/^[A-Z0-9]{8}$/.test(code))) return reject(400);
  try {
    const response = await fetch(new URL('v1/web/device-pairings' + operation, config.api), {
      method: req.method,
      headers: { Authorization: 'Bearer ' + session.token, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: list ? undefined : JSON.stringify(operation === '/revoke' ? { producerId: producer } : { userCode: code }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return reject([400,401,403,404,409,410,429].includes(response.status) ? response.status : 502);
    const result = await response.json();
    if (list) {
      if (!Array.isArray(result.devices)) return reject(502);
      return res.json({ devices: result.devices.filter(d => uuid.test(d?.producerId) && Number.isSafeInteger(d?.linkedAt))
        .map(({ producerId, linkedAt }) => ({ producerId, linkedAt })) });
    }
    if (operation === '/revoke') return result.status === 'revoked' ? res.json({ status: 'revoked' }) : reject(502);
    if (operation === '/confirm') {
      if (result.status !== 'linked') return reject(502);
      return res.json({ status: 'linked' });
    }
    if (result.userCode !== code || !Number.isSafeInteger(result.expiresIn) || result.expiresIn <= 0) return reject(502);
    return res.json({ userCode: code, expiresIn: result.expiresIn, account: accountLabel(session.token) });
  } catch {
    return reject(502);
  }
}
