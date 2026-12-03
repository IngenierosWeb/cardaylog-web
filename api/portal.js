import { randomBytes } from 'node:crypto';
import { OAuth2Client, CodeChallengeMethod } from 'google-auth-library';
import { energyDevice, timelineEvent, tripView } from '../lib/read-model.js';
import { legacyView } from '../lib/legacy-journal.js';
import { allowedDownload, cookie, flowCookie, now, readCookie, seal, sessionCookie, settings, unseal, validId } from '../lib/security.js';
import { reviewLogin } from '../lib/review-login.js';
import { accountLabel, devicePairing } from '../lib/device-pairing.js';

function redirect(res, destination) {
  res.setHeader('Location', destination);
  res.status(303).end();
}

function error(res, status, reason) {
  return res.status(status).json({ error: status, reason });
}

function contentError(res, status) {
  const message = {
    401: 'Tu sesión ha caducado.',
    403: 'Tu cuenta no tiene acceso a este documento.',
    404: 'El documento ya no está disponible.'
  }[status] || 'No se pudo abrir el documento. Vuelve al garaje para reintentar.';
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(status).end('<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Documento · CarDayLog</title><link rel="stylesheet" href="/site.css"><main class="frame"><h1>CarDayLog</h1><p>' + message + '</p><a class="action" href="/">Volver al garaje</a></main></html>');
}

async function backend(config, token, path) {
  return fetch(new URL(path, config.api), {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(10000)
  });
}

async function login(req, res, config, action) {
  const client = new OAuth2Client(config.clientId, config.secret, config.origin + '/auth/callback');
  if (action === 'google') {
    const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
    const state = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');
    const pairing = req.query.intent === 'pair';
    const flow = seal({ state, nonce, codeVerifier, pairing, deletion: req.query.intent === 'delete-account', exp: now() + 600 }, config.key, flowCookie);
    res.setHeader('Set-Cookie', cookie(flowCookie, flow, 600));
    return redirect(res, client.generateAuthUrl({
      scope: ['openid', 'email'], state, nonce, code_challenge: codeChallenge,
      code_challenge_method: CodeChallengeMethod.S256, prompt: 'select_account'
    }));
  }
  const flow = unseal(readCookie(req, flowCookie), config.key, flowCookie);
  const returnPage = flow?.deletion === true ? '/01-eliminar-cuenta.html' : flow?.pairing === true ? '/vincular.html' : '/';
  res.setHeader('Set-Cookie', [cookie(flowCookie), cookie(sessionCookie)]);
  if (!flow || flow.state !== req.query.state) return redirect(res, returnPage + '?access=expired');
  if (req.query.error === 'access_denied') return redirect(res, returnPage + '?access=cancelled');
  if (typeof req.query.code !== 'string') return redirect(res, returnPage + '?access=retry');
  let tokens, ticket;
  try {
    ({ tokens } = await client.getToken({ code: req.query.code, codeVerifier: flow.codeVerifier }));
    ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: config.clientId });
  } catch {
    console.warn('Google token exchange or verification failed');
    return redirect(res, returnPage + '?access=retry');
  }
  const claims = ticket.getPayload();
  if (!claims?.sub || claims.nonce !== flow.nonce || claims.exp <= now()) return redirect(res, returnPage + '?access=retry');
  const exp = Math.min(claims.exp, now() + 3600);
  const value = seal({ token: tokens.id_token, exp }, config.key, sessionCookie);
  const session = cookie(sessionCookie, value, exp - now());
  if (Buffer.byteLength(session) > 4096) throw new Error('Session too large');
  res.setHeader('Set-Cookie', [cookie(flowCookie), session]);
  return redirect(res, returnPage + '?access=connected');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  let config;
  try { config = settings(); } catch { return error(res, 503); }
  if (req.headers.host !== new URL(config.origin).host) return error(res, 403);
  const { action, vehicle, document, disposition } = req.query;
  if (action === 'review') return reviewLogin(req, res, config);
  if (action === 'deletion-account' || action === 'request-deletion') {
    const submit = action === 'request-deletion';
    if (req.method !== (submit ? 'POST' : 'GET')) return error(res, 405);
    if (submit && req.headers.origin !== config.origin) return error(res, 403);
    const session = unseal(readCookie(req, sessionCookie), config.key, sessionCookie);
    const email = session && accountLabel(session.token);
    if (!email) return error(res, 401);
    if (!submit) return res.json({ email });
    if (req.headers['content-type']?.split(';')[0] !== 'application/json' ||
        req.body?.confirm !== true || req.body?.account !== email) return error(res, 400);
    try {
      const result = await fetch(new URL('v1/web/account/deletion-request', config.api), {
        method: 'POST', headers: { Authorization: 'Bearer ' + session.token, 'X-CarDayLog-Confirm': 'delete-account' },
        redirect: 'error', signal: AbortSignal.timeout(15000)
      });
      if (result.status !== 202) return error(res, [401,403,404,503].includes(result.status) ? result.status : 502);
      const { reference, requestedAt } = await result.json();
      if (!/^[a-f0-9]{24}$/.test(reference) || !Number.isSafeInteger(requestedAt)) return error(res, 502);
      return res.status(202).json({ reference, requestedAt });
    } catch { return error(res, 503); }
  }
  if (action === 'logout') {
    if (req.method !== 'POST' || req.headers.origin !== config.origin) return error(res, 403);
    res.setHeader('Set-Cookie', [cookie(sessionCookie), cookie(flowCookie)]);
    return res.status(204).end();
  }
  if (['pair-review', 'pair-confirm', 'pair-devices', 'pair-revoke'].includes(action)) return devicePairing(req, res, config, action);
  if (req.method !== 'GET') return error(res, 405);
  try {
    if (action === 'google' || action === 'callback') return await login(req, res, config, action);
    const download = ['content','history-content','archive-content'].includes(action);
    const fail = (status, reason) => download ? contentError(res, status) : error(res, status, reason);
    const session = unseal(readCookie(req, sessionCookie), config.key, sessionCookie);
    if (!session) return fail(401);
    let path = 'v1/web/vehicles';
    if (action === 'archive') {
      if (!['all','unassigned'].includes(req.query.scope)) return fail(400);
      const params = new URLSearchParams({scope:req.query.scope});
      if (req.query.cursor !== undefined) {
        if (typeof req.query.cursor !== 'string' || !/^\d{1,20}$/.test(req.query.cursor)) return fail(400);
        params.set('cursor',req.query.cursor);
      }
      path = 'v1/web/archive?' + params;
    } else if (action === 'archive-content') {
      if (!validId(document)) return fail(400);
      path = 'v1/web/archive/' + document + '/link';
    } else if (action === 'documents' || action === 'content') {
      if (!validId(vehicle)) return error(res, 400);
      path += '/' + vehicle + '/documents';
      if (action === 'content') {
        if (!validId(document) || !['inline', 'attachment'].includes(disposition)) return error(res, 400);
        path += '/' + document + '/link?disposition=' + disposition;
      }
    } else if (action === 'energy') {
      if (!validId(vehicle)) return error(res,400);
      path += '/' + vehicle + '/energy';
    } else if (['timeline','trips','trip'].includes(action)) {
      if (!validId(vehicle)) return error(res,400);
      path += '/' + vehicle + '/' + (action === 'timeline' ? 'timeline' : 'trips');
      if (action === 'trip') {
        if (!validId(req.query.trip)) return error(res,400);
        path += '/' + req.query.trip;
      } else if (req.query.cursor !== undefined) {
        const cursor = req.query.cursor;
        if (typeof cursor !== 'string' || !cursor.length || cursor.length > 1024) return error(res,400);
        path += '?' + new URLSearchParams({cursor});
      }
    } else if (['history', 'history-content', 'history-detail'].includes(action)) {
      if (!validId(vehicle)) return error(res, 400);
      path += '/' + vehicle + '/history';
      if (action === 'history') {
        const { kind, cursor } = req.query;
        if (!['trips', 'results', 'files'].includes(kind)) return error(res, 400);
        const params = new URLSearchParams({ kind });
        if (cursor !== undefined) {
          if (typeof cursor !== 'string' || !/^\d{1,20}$/.test(cursor)) return error(res, 400);
          params.set('cursor', cursor);
        }
        path += '?' + params;
      } else {
        if (!validId(document)) return error(res, 400);
        path += '/' + document;
        if (download) {
          if (disposition !== 'attachment') return error(res, 400);
          path += '/link?disposition=attachment';
        }
      }
    } else if (action !== 'vehicles') return error(res, 404);
    let upstream;
    try {
      upstream = await backend(config, session.token, path);
    } catch {
      return fail(502, 'archive_unavailable');
    }
    if (!upstream.ok) {
      if (upstream.status === 404 && ['timeline','trips','trip'].includes(action)) {
        const read = suffix => backend(config,session.token,'v1/web/vehicles/'+vehicle+suffix);
        try { return res.json(await legacyView({action,trip:req.query.trip,cursor:req.query.cursor,read,api:config.api})); }
        catch (cause) {
          if (cause.status === 403) return fail(403,'access_denied');
          if (cause.status === 400 || cause.status === 404) return fail(cause.status);
          return fail(502,'archive_unavailable');
        }
      }
      console.warn('Archive request rejected', action, upstream.status);
      if (upstream.status === 403) return fail(403, 'access_denied');
      if (upstream.status === 404 && action !== 'vehicles') return fail(404);
      if (upstream.status === 429) return fail(429, 'archive_unavailable');
      return fail(502, 'archive_unavailable');
    }
    const data = await upstream.json();
    if (download) return redirect(res, allowedDownload(data.url, config.api));
    if (action === 'timeline' && Array.isArray(data.events)) return res.json({events:data.events.map(timelineEvent),nextCursor:data.nextCursor});
    if (action === 'trips' && Array.isArray(data.trips)) return res.json({trips:data.trips.map(trip => tripView(trip,false)),nextCursor:data.nextCursor});
    if (action === 'trip' && data.trip) return res.json({trip:tripView(data.trip,true)});
    const historyFields = ({ id, title, date, originalName, mimeType, sizeBytes, summary }) =>
      ({ id, title, date, originalName, mimeType, sizeBytes, summary });
    if (action === 'history' && Array.isArray(data.items)) {
      return res.json({ items: data.items.map(historyFields), nextCursor: data.nextCursor });
    }
    if (action === 'history-detail' && data.item) {
      return res.json({ item: historyFields(data.item), preview: typeof data.preview === 'string' ? data.preview : null, truncated: data.truncated === true });
    }
    if (action === 'archive' && Array.isArray(data.items)) {
      return res.json({items:data.items.map(({id,name,category,vehicleId,updatedAt,sizeBytes,status,canDownload}) =>
        ({id,name,category,vehicleId,updatedAt,sizeBytes,status,canDownload:canDownload === true})),nextCursor:data.nextCursor});
    }
    if (action === 'vehicles' && Array.isArray(data.vehicles)) {
      const vehicles = data.vehicles.map(({ id, name, hasEnergy }) => ({ id, name, ...(hasEnergy === true ? {hasEnergy:true} : {}) }));
      const archive = data.archive;
      if (Number.isSafeInteger(archive?.totalSources) && Number.isSafeInteger(archive?.unassignedCount)) {
        return res.json({vehicles,archive:{totalSources:archive.totalSources,unassignedCount:archive.unassignedCount}});
      }
      return res.json({vehicles});
    }
    if (action === 'energy' && Array.isArray(data.devices)) return res.json({devices:data.devices.map(energyDevice)});
    if (action === 'documents' && Array.isArray(data.documents)) {
      return res.json({ documents: data.documents.map(({ id, title, category, date, originalName, mimeType, sizeBytes, relatedEvents }) =>
        ({ id, title, category, date, originalName, mimeType, sizeBytes, relatedEvents:
          (Array.isArray(relatedEvents) ? relatedEvents : []).map(({title,date,type}) => ({title,date,type})) })) });
    }
    return error(res, 502);
  } catch {
    if (action === 'callback') return redirect(res, '/?access=retry');
    if (['content','history-content','archive-content'].includes(action)) return contentError(res, 502);
    return error(res, 502);
  }
}
