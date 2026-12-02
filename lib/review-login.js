import { createHash, timingSafeEqual } from 'node:crypto';
import { JWT } from 'google-auth-library';
import { cookie, now, seal, sessionCookie } from './security.js';

const demoEmail = 'cardaylog-review-demo@natural-name-516322-p8.iam.gserviceaccount.com';

export async function reviewLogin(req, res, config) {
  const digest = process.env.REVIEW_PASSWORD_SHA256 || '';
  if (!/^[a-f0-9]{64}$/.test(digest) || !process.env.REVIEW_IDENTITY_KEY) return res.status(404).end();
  if (req.method !== 'POST') return res.status(405).end();
  if (req.headers.origin !== config.origin) return res.status(403).end();
  if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return res.status(415).end();
  const supplied = typeof req.body === 'string' ? new URLSearchParams(req.body).get('password') : req.body?.password;
  if (typeof supplied !== 'string' || supplied.length > 128 ||
      !timingSafeEqual(createHash('sha256').update(supplied).digest(), Buffer.from(digest, 'hex'))) {
    res.setHeader('Location', '/02-review.html?retry=1');
    return res.status(303).end();
  }
  try {
    const client = new JWT({email:demoEmail, key:process.env.REVIEW_IDENTITY_KEY});
    const token = await client.fetchIdToken(config.clientId);
    const exp = now() + 3300;
    res.setHeader('Set-Cookie', cookie(sessionCookie, seal({token, exp}, config.key, sessionCookie), 3300));
    res.setHeader('Location', '/');
    return res.status(303).end();
  } catch {
    return res.status(503).send('Demo sign-in is temporarily unavailable.');
  }
}
