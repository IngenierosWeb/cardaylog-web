import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import handler from '../api/portal.js';
import { amount, duration, metric, physicalDocument, projectRoute, readingDate } from '../public/vehicle-history.js';
import { allowedDownload, cookie, flowCookie, now, seal, sessionCookie, unseal } from '../lib/security.js';

const key = randomBytes(32);
const origin = 'https://portal.example';
const api = new URL('https://archive.example/jumper-api/');
Object.assign(process.env, { PORTAL_ORIGIN: origin, CAR_DAY_LOG_API_ORIGIN: api.href, GOOGLE_CLIENT_ID: 'test', GOOGLE_CLIENT_SECRET: 'test-secret', SESSION_KEY: key.toString('base64') });

async function invoke(query, { signedIn = true, headers = {}, method = 'GET', body, idToken = 'synthetic-id-token' } = {}) {
  const token = seal({ token: idToken, exp: now() + 600 }, key, sessionCookie);
  const req = { headers: { host: 'portal.example', cookie: signedIn ? cookie(sessionCookie, token, 600).split(';')[0] : '', ...headers }, query, method, body };
  const res = { code: 200, headers: {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; }, setHeader(k, v) { this.headers[k] = v; }, end(body) { this.body = body; } };
  await handler(req, res);
  return res;
}

test('la baja solo envía al archivo la identidad de la sesión confirmada', async t => {
  const email = 'demo@example.test';
  const idToken = 'test.' + Buffer.from(JSON.stringify({email, email_verified:true})).toString('base64url') + '.test';
  const options = { method:'POST', headers:{origin, 'content-type':'application/json'}, idToken, body:{account:email, confirm:true} };
  const query = {action:'request-deletion'};
  const reference = 'a'.repeat(24);
  const upstream = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.href, new URL('v1/web/account/deletion-request', api).href);
    assert.equal(init.headers.Authorization, 'Bearer ' + idToken);
    assert.equal(init.headers['X-CarDayLog-Confirm'], 'delete-account');
    return Response.json({reference, requestedAt:120}, {status:202});
  });
  assert.equal((await invoke(query, {...options, signedIn:false})).code, 401);
  assert.equal((await invoke(query, {...options, headers:{origin:'https://other.example'}})).code, 403);
  assert.equal((await invoke(query, {...options, body:{account:'other@example.test', confirm:true}})).code, 400);
  assert.equal((await invoke(query, {...options, body:{account:email, confirm:false}})).code, 400);
  assert.equal(upstream.mock.callCount(), 0);
  assert.deepEqual((await invoke({action:'deletion-account'}, {idToken})).body, {email});
  const receipt = await invoke(query, options);
  assert.equal(receipt.code, 202);
  assert.equal(receipt.body.reference, reference);
});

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

test('vinculación Android requiere POST, origen propio, sesión y un código humano válido', async t => {
  const headers = { origin, 'content-type': 'application/json' };
  const options = { method: 'POST', headers, body: { userCode: 'ABCDWXYZ' } };
  const review = { action: 'pair-review' };
  const call = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url.origin, api.origin);
    assert.equal(opts.headers.Authorization, 'Bearer synthetic-id-token');
    assert.deepEqual(JSON.parse(opts.body), options.body);
    assert.equal(opts.redirect, 'error');
    if (url.pathname.endsWith('/review')) return Response.json({ userCode: 'ABCDWXYZ', expiresIn: 123, unrelated: 'private' });
    assert.equal(url.href, api.href + 'v1/web/device-pairings/confirm');
    return Response.json({ status: 'linked', credential: 'never-forward' });
  });
  assert.equal((await invoke(review)).code, 405);
  assert.equal((await invoke(review, { ...options, signedIn: false })).code, 401);
  assert.equal((await invoke(review, { ...options, headers: { ...headers, origin: 'https://other.example' } })).code, 403);
  assert.equal((await invoke(review, { ...options, headers: { origin } })).code, 415);
  assert.equal((await invoke(review, { ...options, body: { userCode: '../foreign' } })).code, 400);
  assert.equal(call.mock.callCount(), 0);
  assert.deepEqual((await invoke(review, options)).body, { userCode: 'ABCDWXYZ', expiresIn: 123, account: null });
  assert.deepEqual((await invoke({ action: 'pair-confirm' }, options)).body, { status: 'linked' });
});

test('el retorno de OAuth solo admite el destino fijo de la vinculación', async t => {
  const start = await invoke({ action: 'google', intent: 'pair', returnTo: 'https://external.example' });
  const headers = { cookie: start.headers['Set-Cookie'].split(';')[0] };
  const flow = unseal(headers.cookie.slice(flowCookie.length + 1), key, flowCookie);
  t.mock.method(OAuth2Client.prototype, 'getToken', async () => ({ tokens: { id_token: 'signed-synthetic' } }));
  t.mock.method(OAuth2Client.prototype, 'verifyIdToken', async () => ({ getPayload: () => ({ sub: 'synthetic', nonce: flow.nonce, exp: now() + 300 }) }));
  const callback = await invoke({ action: 'callback', code: 'example', state:flow.state }, { headers });
  assert.equal(callback.headers.Location, '/vincular.html?access=connected');
  const cancel = await invoke({ action: 'callback', error: 'access_denied', state: flow.state }, { headers });
  assert.equal(cancel.headers.Location, '/vincular.html?access=cancelled');
});

test('gestión de móviles filtra la respuesta y exige confirmación autenticada en el origen', async t => {
  const producerId = '12345678-0000-4000-8000-123456789abc';
  const options = { method:'POST', headers:{origin, 'content-type':'application/json'}, body:{producerId} };
  t.mock.method(globalThis,'fetch',async (url, opts) => {
    assert.equal(opts.headers.Authorization, 'Bearer synthetic-id-token');
    if (opts.method === 'GET') return Response.json({devices:[{producerId, linkedAt:123, privateField:'hidden'}]});
    assert.equal(url.href,api.href+'v1/web/device-pairings/revoke');
    assert.deepEqual(JSON.parse(opts.body),{producerId});
    return Response.json({status:'revoked',other:'omit'});
  });
  assert.deepEqual((await invoke({action:'pair-devices'})).body,{devices:[{producerId, linkedAt:123}]});
  assert.equal((await invoke({action:'pair-revoke'}, {...options, body:{producerId:'../wrong'}})).code,400);
  assert.equal((await invoke({action:'pair-revoke'}, {...options, signedIn:false})).code,401);
  assert.deepEqual((await invoke({action:'pair-revoke'}, options)).body,{status:'revoked'});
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
  assert.equal(bad.headers.Location, '/?access=expired');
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
  assert.equal(response.body.reason, 'access_denied');
  assert.equal(response.headers['Set-Cookie'], undefined);
});

test('energía solo del vehículo autorizado y valores archivados con unidades', async t => {
  const sample = {at:'2026-03-24T11:00:00Z',value:0,internal:'private'};
  t.mock.method(globalThis,'fetch',async (url,options) => {
    assert.equal(options.headers.Authorization,'Bearer synthetic-id-token');
    if (url.pathname.endsWith('/vehicles')) return Response.json({vehicles:[{id:'van',name:'Vehículo',hasEnergy:true}]});
    assert.equal(url.href,api.href+'v1/web/vehicles/van/energy');
    return Response.json({devices:[{type:'smartshunt',name:'SmartShunt',latestAt:sample.at,mac:'private',
      metrics:[{label:'Corriente',value:0,unit:'A'},{value:null}],series:[{label:'Corriente',unit:'A',points:[sample]}],
      history:{readings:1,blocks:0}}]});
  });
  assert.equal((await invoke({action:'vehicles'})).body.vehicles[0].hasEnergy,true);
  assert.equal((await invoke({action:'energy',vehicle:'../other'})).code,400);
  const response = await invoke({action:'energy',vehicle:'van'});
  const [device] = response.body.devices;
  assert.deepEqual(device.metrics,[{label:'Corriente',value:0,unit:'A'}]);
  assert.deepEqual(device.series[0].points,[{at:sample.at,value:0}]);
  assert.equal('mac' in device,false);
});

test('solo el servidor concede inventario de cuenta y permite descargas aprobadas', async t => {
  const apiCalls = [];
  t.mock.method(globalThis,'fetch',async (url,options) => {
    assert.equal(options.headers.Authorization,'Bearer synthetic-id-token');
    apiCalls.push(url.pathname + url.search);
    if (url.pathname.endsWith('/vehicles')) return Response.json({vehicles:[],archive:{totalSources:3,unassignedCount:2}});
    if (url.pathname.endsWith('/link')) return Response.json({}, {status:403});
    return Response.json({items:[{id:'one',name:'Registro',vehicleId:null,canDownload:false,raw:'sensitive'}],nextCursor:'34'});
  });
  assert.equal((await invoke({action:'archive',scope:'unassigned'},{signedIn:false})).code,401);
  assert.equal((await invoke({action:'archive',scope:'owners'})).code,400);
  assert.equal((await invoke({action:'archive',scope:'all',cursor:'bad'})).code,400);
  assert.deepEqual((await invoke({action:'vehicles'})).body.archive,{totalSources:3,unassignedCount:2});
  const data = (await invoke({action:'archive',scope:'unassigned',cursor:'27'})).body;
  assert.equal(data.nextCursor,'34');
  assert.equal(data.items[0].canDownload,false);
  assert.equal('raw' in data.items[0],false);
  assert.equal((await invoke({action:'archive-content',document:'one'})).code,403);
  assert.deepEqual(apiCalls,['/jumper-api/v1/web/vehicles','/jumper-api/v1/web/archive?scope=unassigned&cursor=27','/jumper-api/v1/web/archive/one/link']);
});

test('el retorno crea sesión y permite reintentar el archivo sin repetir Google', async t => {
  const start = await invoke({ action: 'google' }, { signedIn: false });
  const auth = new URL(start.headers.Location).searchParams;
  const headers = { cookie: start.headers['Set-Cookie'].split(';')[0] };
  const flow = unseal(headers.cookie.slice(flowCookie.length + 1), key, flowCookie);
  const callback = { action: 'callback', code: 'synthetic', state: auth.get('state') };
  t.mock.method(OAuth2Client.prototype, 'getToken', async options => {
    assert.equal(options.codeVerifier, flow.codeVerifier);
    return { tokens: { id_token: 'synthetic-token' } };
  });
  t.mock.method(OAuth2Client.prototype, 'verifyIdToken', async options => {
    assert.deepEqual(options, { idToken: 'synthetic-token', audience: 'test' });
    return { getPayload: () => ({ sub: 'synthetic-sub', nonce: auth.get('nonce'), exp: now() + 300 }) };
  });
  let upstreamStatus = 401;
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer synthetic-token');
    return Response.json(upstreamStatus === 200 ? { vehicles: [] } : {}, { status: upstreamStatus });
  });
  const cancelled = await invoke({ action: 'callback', state: callback.state, error: 'access_denied' }, { headers });
  assert.equal(cancelled.headers.Location, '/?access=cancelled');
  const returned = await invoke(callback, { headers });
  assert.equal(returned.code, 303);
  assert.equal(returned.headers.Location, '/?access=connected');
  assert.equal(fetch.mock.callCount(), 0);
  const sessionHeaders = { cookie: returned.headers['Set-Cookie'][1].split(';')[0] };
  for (upstreamStatus of [401, 404, 503]) {
    const unavailable = await invoke({ action: 'vehicles' }, { headers: sessionHeaders });
    assert.equal(unavailable.code, 502);
    assert.equal(unavailable.body.reason, 'archive_unavailable');
    assert.equal(unavailable.headers['Set-Cookie'], undefined);
  }
  upstreamStatus = 403;
  const forbidden = await invoke({ action: 'vehicles' }, { headers: sessionHeaders });
  assert.equal(forbidden.code, 403);
  assert.equal(forbidden.body.reason, 'access_denied');
  upstreamStatus = 200;
  assert.deepEqual((await invoke({ action: 'vehicles' }, { headers: sessionHeaders })).body, { vehicles: [] });
});

test('al abrir un documento con sesión caducada hay una salida al garaje', async () => {
  const result = await invoke({ action: 'content', vehicle: 'car', document: 'paper', disposition: 'inline' }, { signedIn: false });
  assert.equal(result.code, 401);
  assert.match(result.headers['Content-Type'], /text\/html/);
  assert.match(result.body, /Volver al garaje/);
});

test('el historial pagina y solo expone campos autorizados por vehículo', async t => {
  const record = { id: 'trip1', title: 'Trayecto', summary: '10 km', internal: 'private' };
  const fetch = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(opts.headers.Authorization, 'Bearer synthetic-id-token');
    assert.equal(url.href, api.href + 'v1/web/vehicles/car/history?kind=trips&cursor=12');
    return Response.json({ items: [record], nextCursor: '24' });
  });
  for (const extra of [{ kind: 'other' }, { cursor: '../../private' }, { vehicle: '../another' }]) {
    assert.equal((await invoke({ action: 'history', vehicle: 'car', kind: 'trips', ...extra })).code, 400);
  }
  assert.equal(fetch.mock.callCount(), 0);
  const page = await invoke({ action: 'history', vehicle: 'car', kind: 'trips', cursor: '12' });
  assert.equal(page.body.items[0].summary, '10 km');
  assert.equal(page.body.items[0].internal, undefined);
  assert.equal(page.body.nextCursor, '24');
});

test('la cronología conserva importes nulos, fechas pendientes y adjuntos sin divulgar rutas del archivo', async t => {
  t.mock.method(globalThis,'fetch',async (url, opts) => {
    assert.equal(url.href,api.href + 'v1/web/vehicles/car/timeline?cursor=abc%2Fdef');
    assert.equal(opts.headers.Authorization,'Bearer synthetic-id-token');
    return Response.json({events:[{id:'one',type:'refuel',date:null,amountEur:null,attachments:[{id:'doc',title:'Ticket',path:'private'}]}],nextCursor:null});
  });
  const result = await invoke({action:'timeline',vehicle:'car',cursor:'abc/def'});
  const event = result.body.events[0];
  assert.equal(event.date,null);
  assert.equal(event.amountEur,null);
  assert.equal(event.attachments[0].path,undefined);
  assert.equal((await invoke({action:'trip',vehicle:'car',trip:'../foreign'})).code,400);
});

test('solo la ficha del trayecto entrega su traza; el resumen solo muestra magnitudes conocidas', async t => {
  t.mock.method(globalThis,'fetch',async url => {
    const trip = {id:'sample',distanceKm:0,estimatedLiters:null,routeSegments:[[[40,0],[40.1,0.2]]]};
    return Response.json(url.pathname.endsWith('/trips') ? {trips:[trip],nextCursor:null} : {trip});
  });
  const list = (await invoke({action:'trips',vehicle:'car'})).body.trips;
  assert.equal(list[0].routeSegments,undefined);
  const trip = (await invoke({action:'trip',vehicle:'car',trip:'sample'})).body.trip;
  assert.equal(trip.routeSegments[0].length,2);
  assert.equal(metric(trip.distanceKm,'km'),'0 km');
  assert.equal(metric(trip.estimatedLiters,'l'),null);
  assert.equal(duration(90),'1 min');
  assert.equal(amount(null),null);
});

test('dominio distingue originales, fechas parciales y segmentos GPS separados', () => {
  assert.equal(physicalDocument({mimeType:'image/jpeg',originalName:'source.md'}),false);
  assert.equal(physicalDocument({mimeType:'image/webp',originalName:'ticket.webp'}),true);
  assert.equal(readingDate(null),'Fecha pendiente');
  assert.equal(readingDate('2026-03'),'03/2026');
  assert.equal(projectRoute([[[40,0],null,[41,0]],[[42,1]]]).length,3);
  assert.deepEqual(projectRoute(null),[]);
});

test('un archivo v1 devuelve los hechos internos y solo enlaza evidencias inequívocas',async t=>{
  const file={id:'inspection',originalName:'07-datos-itv.json'};
  const routes=new Map([
    ['/timeline',[404,{}]], ['/history?kind=results',[200,{items:[file],nextCursor:null}]],
    ['/history/inspection',[200,{truncated:false,preview:JSON.stringify({inspections:[
      {date:'2022-10-24',km:100,result:'Favorable',photo:'photo.jpg'},
      {date:'2024-01-03',km:170,photo:'duplicate.jpg'}]})}]],
    ['/documents',[200,{documents:['photo.jpg','duplicate.jpg','duplicate.jpg'].map((originalName,i)=>({id:'doc'+i,originalName}))}]]
  ]);
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(opts.headers.Authorization,'Bearer synthetic-id-token');
    const route=url.href.slice((api.href+'v1/web/vehicles/car').length);
    const [status,data]=routes.get(route);
    return Response.json(data,{status});
  });
  let response=await invoke({action:'timeline',vehicle:'car'});
  assert.equal(response.body.legacy,true);
  assert.deepEqual(response.body.events.map(row=>row.odometerKm),[170,100]);
  assert.deepEqual(response.body.events.map(row=>row.attachments.length),[0,1]);
  routes.set('/history?kind=results',[403,{}]);
  response=await invoke({action:'timeline',vehicle:'car'});
  assert.equal(response.code,403);
  assert.equal(response.body.reason,'access_denied');
});

test('el índice antiguo truncado se obtiene por ticket acotado y sin reenviar la identidad',async t=>{
  const data=JSON.stringify({documentos:[{id:'bill',fecha:'2026-03-01',tipo_impreso:'Factura',total_centimos:2143,
    incluir_en_totales:true,kilometraje_impreso:145,kilometraje_utilizable:false}],privateField:'private'});
  const size=Buffer.byteLength(data);
  const prefix=api.href+'v1/web/vehicles/car';
  const ticket=api.href+'v1/web/download/ephemeral';
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if (url===ticket) {
      assert.equal(options.headers,undefined);
      return new Response(data,{headers:{'content-length':String(size)}});
    }
    assert.equal(options.headers.Authorization,'Bearer synthetic-id-token');
    const path=url.href.slice(prefix.length);
    if(path==='/timeline') return Response.json({},{status:404});
    if(path==='/documents') return Response.json({documents:[]});
    if(path==='/history?kind=results') return Response.json({items:[{id:'old',originalName:'01-historial-mantenimiento.json',sizeBytes:size}]});
    if(path==='/history/old') return Response.json({truncated:true,preview:'{'});
    assert.equal(path,'/history/old/link?disposition=attachment');
    return Response.json({url:ticket});
  });
  const response=await invoke({action:'timeline',vehicle:'car'});
  assert.equal(response.body.events[0].amountEur,21.43);
  assert.equal(response.body.events[0].odometerKm,null);
  assert.equal(JSON.stringify(response.body).includes('privateField'),false);
});

test('el repostaje histórico conserva el importe y su prueba física sin inventar fecha ni duplicar el hecho',async t=>{
  const fuel=JSON.stringify({type:'refuel',id:'fuel',recorded_at_utc:'2024-06-11',amount_cents:2537,
    full_tank:false,evidence:{photo:'station.jpg'},vehicle:{vin:'hidden'}});
  const docs=['a','b'].map(id=>({id,originalName:'02-repostaje.json',sizeBytes:Buffer.byteLength(fuel)}));
  docs.push({id:'photo',mimeType:'image/jpeg',originalName:'station.jpg',title:'Ticket'});
  const prefix=api.href+'v1/web/vehicles/car',ticket=api.href+'v1/web/download/authorized';
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url===ticket){assert.equal(options.headers,undefined);return new Response(fuel,{headers:{'content-length':String(Buffer.byteLength(fuel))}});}
    const path=url.href.slice(prefix.length);
    if(path==='/timeline')return Response.json({},{status:404});
    if(path==='/history?kind=results')return Response.json({items:[]});
    if(path==='/documents')return Response.json({documents:docs});
    assert.match(path,/^\/documents\/[ab]\/link\?disposition=attachment$/);
    return Response.json({url:ticket});
  });
  const response=await invoke({action:'timeline',vehicle:'car'});
  assert.equal(response.body.events.length,1);
  const event=response.body.events[0];
  assert.equal(event.date,null);
  assert.equal(event.amountEur,25.37);
  assert.equal(event.attachments[0].id,'photo');
  assert.equal(event.type,'refuel');
});

test('el detalle y la descarga de un resultado siguen ligados al vehículo y su sesión', async t => {
  const path = api.href + 'v1/web/vehicles/car/history/result1';
  const ticket = api.href + 'v1/web/download/short-lived';
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(opts.headers.Authorization, 'Bearer synthetic-id-token');
    if (url.href === path) return Response.json({ item: { id: 'result1' }, preview: 'RPM,tiempo', truncated: true });
    assert.equal(url.href, path + '/link?disposition=attachment');
    return Response.json({ url: ticket });
  });
  const args = { vehicle: 'car', document: 'result1' };
  assert.equal((await invoke({ ...args, action: 'history-detail' }, { signedIn: false })).code, 401);
  const detail = await invoke({ ...args, action: 'history-detail' });
  assert.equal(detail.body.preview, 'RPM,tiempo');
  assert.equal(detail.body.truncated, true);
  const download = await invoke({ ...args, action: 'history-content', disposition: 'attachment' });
  assert.equal(download.headers.Location, ticket);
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
