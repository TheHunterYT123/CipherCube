// Servidor real + proveedores de pago simulados. Corre igual sobre SQLite y PostgreSQL:
//   npm test            (las dos)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { authenticator } from 'otplib';

const ROOT = path.resolve(import.meta.dirname, '..');
const wait = ms => new Promise(r => setTimeout(r, ms));
const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));

for (const db of ['sqlite', 'pg']) suite(db);

function suite(db){
  const t = (name, fn) => test(`[${db}] ${name}`, fn);
  let base, child, log = '', stop = [], pay = {}, pp = {}, mpCount = 1000, ppDown = false;

  const fake = http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/checkout/preferences') { const j = JSON.parse(b), id = 'pref-' + crypto.randomUUID(); pay[id] = j; return send(201, { id, init_point: 'https://mp.test/' + id }); }
    if (u.pathname.startsWith('/v1/payments/')) { const p = pay[u.pathname.split('/').pop()]; return p ? send(200, p) : send(404, {}); }
    if (ppDown) return send(500, { message: 'caído' });
    if (u.pathname === '/v1/oauth2/token') return send(200, { access_token: 't', expires_in: 3600 });
    if (u.pathname === '/v2/checkout/orders') { const id = 'PP' + crypto.randomBytes(6).toString('hex'); pp[id] = { id, status: 'CREATED', purchase_units: JSON.parse(b).purchase_units }; return send(201, { ...pp[id], links: [{ rel: 'payer-action', href: 'https://pp.test/' + id }] }); }
    const m = u.pathname.match(/^\/v2\/checkout\/orders\/(\w+)(\/capture)?$/), o = m && pp[m[1]];
    if (!o) return send(404, {});
    if (m[2]) { if (o.status !== 'APPROVED') return send(422, {}); o.status = 'COMPLETED'; const un = o.purchase_units[0]; un.payments = { captures: [{ id: 'CAP' + o.id, status: 'COMPLETED', amount: un.amount, custom_id: un.custom_id }] }; }
    send(200, o);
  });

  const call = async (method, p, { body, token, web = true, headers = {}, cookie } = {}) => {
    const r = await fetch(base + p, { method, body: body && JSON.stringify(body), headers: { 'content-type': 'application/json', ...(web && { 'x-cc-client': 'web' }), ...(token && { authorization: 'Bearer ' + token }), ...(cookie && { cookie }), ...headers } });
    return { status: r.status, data: await r.json().catch(() => null), cookie: r.headers.get('set-cookie') };
  };
  const linkFrom = re => { const all = [...log.matchAll(new RegExp(re, 'g'))]; return all.at(-1)?.[1]; };
  const SHIP = { name: 'Ana Ruiz', phone: '55 1234 5678', street: 'Reforma', number: '10', neighborhood: 'Centro', zip: '06000', city: 'Cuauhtémoc', state: 'Ciudad de México' };
  const order = (o = {}) => ({ qty: 1, email: 'ana@ejemplo.com', provider: 'mercadopago', expectedTotalCents: 150000, acceptTerms: true, shipping: SHIP, ...o });
  const mpPaid = (id, over = {}) => { const n = ++mpCount; pay[n] = { id: n, status: 'approved', external_reference: 'order:' + id, transaction_amount: 1500, currency_id: 'MXN', ...over }; return n; };
  const hook = (n, secret = 'firma-mp') => { const ts = '1', rid = 'r1', v1 = crypto.createHmac('sha256', secret).update(`id:${n};request-id:${rid};ts:${ts};`).digest('hex'); return call('POST', `/api/payments/webhook/mercadopago?type=payment&data.id=${n}`, { body: { type: 'payment', data: { id: n } }, headers: { 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': rid } }); };
  const view = (o, h = {}) => call('GET', `/api/store/orders/${o.id}`, { headers: { 'x-order-key': o.key, ...h } });
  const signup = async email => (await call('POST', '/api/auth/register', { body: { email, password: 'contrasena-1' } }));

  before(async () => {
    const fport = await listen(fake); stop.push(() => fake.close());
    const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: '', PGHOST: '', WEB_URL: 'http://web.test', CORS_ORIGINS: 'http://app.test', FRONTEND_URL: 'http://app.test', ADMIN_EMAILS: 'jefa@ejemplo.com', RATE_LIMIT_FACTOR: '1000',
      STORE_OPEN: 'true', KIT_PRICE_MXN: '1500', KIT_STOCK: '6', SHIPPING_MXN: '0', COUPONS: 'PRUEBA10:10,UNAVEZ:20:1', SMTP_HOST: '',
      MERCADOPAGO_ACCESS_TOKEN: 'mp-prueba', MERCADOPAGO_WEBHOOK_SECRET: 'firma-mp', MERCADOPAGO_API_BASE: `http://127.0.0.1:${fport}`,
      PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'sec', PAYPAL_WEBHOOK_ID: '', PAYPAL_API_BASE: `http://127.0.0.1:${fport}`, STRIPE_SECRET_KEY: '' };
    if (db === 'pg') {
      const { PGlite } = await import('@electric-sql/pglite'), { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');
      const lite = await PGlite.create(), port = 15432 + Math.floor(Math.random() * 2000);
      const srv = new PGLiteSocketServer({ db: lite, port, host: '127.0.0.1', maxConnections: 20 }); await srv.start();
      stop.push(async () => { await srv.stop(); await lite.close(); });
      env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`; env.DB_DRIVER = 'pg';
    } else { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-')), 't.db'); env.SQLITE_PATH = f; env.DB_DRIVER = 'sqlite'; }
    const probe = http.createServer(); env.PORT = String(await listen(probe)); await new Promise(r => probe.close(r));
    base = `http://127.0.0.1:${env.PORT}`;
    for (let i = 0; i < 2; i++) { // dos veces: migrar debe poder repetirse
      await new Promise((ok, no) => { const m = spawn(process.execPath, ['src/db/migrate.js'], { cwd: ROOT, env }); let o = ''; m.stdout.on('data', d => o += d); m.stderr.on('data', d => o += d); m.on('exit', c => (c ? no(new Error(o)) : ok())); });
    }
    child = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env });
    child.stdout.on('data', d => log += d); child.stderr.on('data', d => log += d);
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/health')).ok) return; } catch { /* arrancando */ } await wait(100); }
    throw new Error('el servidor no arrancó: ' + log);
  });
  after(async () => { child?.kill(); await wait(200); for (const s of stop.reverse()) await s(); });

  /* ---- Cuentas ---- */
  t('la web recibe la sesión en cookie httpOnly, nunca en el cuerpo; la app sigue como antes', async () => {
    const r = await signup('web@ejemplo.com');
    assert.equal(r.status, 201); assert.equal(r.data.refreshToken, undefined);
    assert.match(r.cookie, /cc_refresh=.+HttpOnly/); assert.match(r.cookie, /SameSite=Lax/);
    const cookie = r.cookie.split(';')[0];
    assert.equal((await call('POST', '/api/auth/refresh', { cookie })).status, 200);
    assert.equal((await call('POST', '/api/auth/refresh', { cookie, web: false })).status, 401, 'sin la cabecera no vale (CSRF)');
    await call('POST', '/api/auth/logout', { cookie });
    assert.equal((await call('POST', '/api/auth/refresh', { cookie })).status, 401);
    const app = await call('POST', '/api/auth/login', { web: false, body: { email: 'web@ejemplo.com', password: 'contrasena-1' } });
    assert.ok(app.data.refreshToken); assert.equal(app.cookie, null);
  });
  t('registrarse con el correo del administrador no da permisos; verificarlo sí', async () => {
    const r = await signup('jefa@ejemplo.com');
    assert.equal((await call('GET', '/api/admin/orders', { token: r.data.accessToken })).status, 403);
    const tok = linkFrom('http://web\\.test/verificar/\\?t=(\\w+)'); assert.ok(tok);
    assert.equal((await call('POST', '/api/auth/verify-email', { body: { token: tok } })).status, 200);
    assert.equal((await call('GET', '/api/admin/orders', { token: r.data.accessToken })).status, 200);
  });
  t('recuperar contraseña: no revela cuentas, un solo uso y cierra sesiones', async () => {
    const r = await signup('olvido@ejemplo.com'), cookie = r.cookie.split(';')[0];
    const no = await call('POST', '/api/auth/forgot-password', { body: { email: 'nadie@ejemplo.com' } });
    const si = await call('POST', '/api/auth/forgot-password', { body: { email: 'olvido@ejemplo.com' } });
    assert.deepEqual([no.status, no.data], [si.status, si.data]); await wait(300);
    const token = linkFrom('http://web\\.test/restablecer/\\?t=(\\w+)');
    assert.equal((await call('POST', '/api/auth/reset-password', { body: { token, password: 'corta' } })).status, 400);
    assert.equal((await call('POST', '/api/auth/reset-password', { body: { token, password: 'contrasena-2' } })).status, 200);
    assert.equal((await call('POST', '/api/auth/reset-password', { body: { token, password: 'contrasena-3' } })).status, 400);
    assert.equal((await call('POST', '/api/auth/refresh', { cookie })).status, 401);
    assert.equal((await call('POST', '/api/auth/login', { body: { email: 'olvido@ejemplo.com', password: 'contrasena-2' } })).status, 200);
  });
  t('2FA: el desafío no sirve como sesión y no se puede apagar sin contraseña', async () => {
    const tk = (await signup('dos@ejemplo.com')).data.accessToken;
    const s = await call('POST', '/api/profile/2fa/setup', { token: tk });
    assert.equal((await call('POST', '/api/profile/2fa/enable', { token: tk, body: { code: authenticator.generate(s.data.secret) } })).status, 200);
    const l = await call('POST', '/api/auth/login', { body: { email: 'dos@ejemplo.com', password: 'contrasena-1' } });
    assert.equal(l.data.twoFactorRequired, true); assert.equal(l.cookie, null);
    assert.equal((await call('GET', '/api/auth/me', { token: l.data.challengeToken })).status, 401);
    assert.equal((await call('POST', '/api/profile/2fa/setup', { token: tk })).status, 400);
    assert.equal((await call('POST', '/api/auth/2fa', { body: { challengeToken: l.data.challengeToken, code: authenticator.generate(s.data.secret) } })).status, 200);
  });

  /* ---- Tienda ---- */
  t('el total lo pone el servidor: precio alterado, cupón falso y datos inválidos se rechazan', async () => {
    const q = (await call('POST', '/api/store/quote', { body: { qty: 2, coupon: 'prueba10' } })).data;
    assert.deepEqual([q.subtotalCents, q.discountCents, q.totalCents], [300000, 30000, 270000]);
    assert.match((await call('POST', '/api/store/quote', { body: { qty: 1, coupon: 'NADA' } })).data.couponError, /no es válido/);
    const bad = await call('POST', '/api/store/orders', { body: order({ expectedTotalCents: 100 }) });
    assert.deepEqual([bad.status, bad.data.code], [409, 'PRICE_CHANGED']);
    for (const b of [order({ qty: 0 }), order({ qty: 1.5 }), order({ acceptTerms: false }), order({ shipping: { ...SHIP, zip: '1' } }), order({ coupon: 'NADA' })]) assert.equal((await call('POST', '/api/store/orders', { body: b })).status, 400);
  });
  t('Mercado Pago: volver a la página no paga nada; el aviso firmado sí, y una sola vez', async () => {
    const o = (await call('POST', '/api/store/orders', { body: order() })).data;
    assert.match(o.url, /^https:\/\/mp\.test/);
    assert.equal((await call('POST', `/api/store/orders/${o.id}/confirm`, { headers: { 'x-order-key': o.key }, body: {} })).data.order.status, 'pending');
    const n = mpPaid(o.id);
    assert.equal((await hook(n, 'otra-clave')).status, 401); assert.equal((await view(o)).data.order.status, 'pending');
    const before = (await call('GET', '/api/store')).data.maxQty;
    await Promise.all([hook(n), hook(n), hook(n)]);
    assert.equal((await view(o)).data.order.status, 'paid');
    assert.equal((log.match(new RegExp(`Pedido ${(await view(o)).data.order.code} confirmado`, 'g')) || []).length, 1);
    assert.ok(before >= 5);
  });
  t('rechazado y pendiente no se dan por pagados; importe distinto va a revisión', async () => {
    const o = (await call('POST', '/api/store/orders', { body: order() })).data;
    await hook(mpPaid(o.id, { status: 'rejected' })); await hook(mpPaid(o.id, { status: 'in_process' }));
    assert.equal((await view(o)).data.order.status, 'pending');
    await hook(mpPaid(o.id, { transaction_amount: 1 }));
    assert.equal((await view(o)).data.order.status, 'review');
  });
  t('el pago de otro pedido no confirma el mío', async () => {
    const a = (await call('POST', '/api/store/orders', { body: order() })).data, b = (await call('POST', '/api/store/orders', { body: order() })).data;
    const r = await call('POST', `/api/store/orders/${b.id}/confirm`, { headers: { 'x-order-key': b.key }, body: { paymentId: mpPaid(a.id) } });
    assert.equal(r.data.order.status, 'pending');
  });
  t('PayPal: cobra al aprobar, también por aviso si el cliente cierra la página, y devuelve', async () => {
    const mk = async () => (await call('POST', '/api/store/orders', { body: order({ provider: 'paypal', coupon: 'PRUEBA10', expectedTotalCents: 135000 }) })).data;
    const o = await mk(), id = o.url.split('/').pop();
    assert.equal(pp[id].purchase_units[0].amount.value, '1350.00');
    assert.equal((await call('POST', `/api/store/orders/${o.id}/confirm`, { headers: { 'x-order-key': o.key } })).data.order.status, 'pending');
    pp[id].status = 'APPROVED';
    assert.equal((await call('POST', `/api/store/orders/${o.id}/confirm`, { headers: { 'x-order-key': o.key } })).data.order.status, 'paid');
    const o2 = await mk(), id2 = o2.url.split('/').pop(); pp[id2].status = 'APPROVED';
    assert.equal((await call('POST', '/api/payments/webhook/paypal', { body: { event_type: 'CHECKOUT.ORDER.APPROVED', resource: { id: id2 } } })).status, 200);
    assert.equal((await view(o2)).data.order.status, 'paid');
    pp[id2].purchase_units[0].payments.captures[0].status = 'REFUNDED';
    await call('POST', '/api/payments/webhook/paypal', { body: { event_type: 'PAYMENT.CAPTURE.REFUNDED', resource: { supplementary_data: { related_ids: { order_id: id2 } } } } });
    assert.equal((await view(o2)).data.order.status, 'refunded');
  });
  t('proveedor caído: error claro y el aviso pide reintento', async () => {
    ppDown = true;
    const r = await call('POST', '/api/store/orders', { body: order({ provider: 'paypal' }) });
    assert.equal(r.status, 503); assert.match(r.data.error, /No se hizo ningún cargo/);
    assert.ok((await call('POST', '/api/payments/webhook/paypal', { body: { event_type: 'CHECKOUT.ORDER.APPROVED', resource: { id: 'PPx' } } })).status >= 500);
    ppDown = false;
  });
  t('un pedido ajeno no se puede ver; el historial une los comprados sin cuenta solo con correo verificado', async () => {
    const o = (await call('POST', '/api/store/orders', { body: order({ email: 'hist@ejemplo.com' }) })).data;
    assert.equal((await call('GET', `/api/store/orders/${o.id}`)).status, 404);
    assert.equal((await view({ id: o.id, key: 'otra' })).status, 404);
    const tk = (await signup('hist@ejemplo.com')).data.accessToken;
    assert.equal((await call('GET', '/api/store/orders', { token: tk })).data.orders.length, 0);
    await call('POST', '/api/auth/verify-email', { body: { token: linkFrom('http://web\\.test/verificar/\\?t=(\\w+)') } });
    assert.equal((await call('GET', '/api/store/orders', { token: tk })).data.orders.length, 1);
  });
  t('panel: envía con guía, respeta el orden de estados y controla inventario', async () => {
    const tk = (await call('POST', '/api/auth/login', { body: { email: 'jefa@ejemplo.com', password: 'contrasena-1' } })).data.accessToken;
    const all = (await call('GET', '/api/admin/orders', { token: tk })).data;
    const paid = all.orders.find(o => o.status === 'paid'), pend = all.orders.find(o => o.status === 'pending');
    assert.equal(all.product.stock, 6 - all.orders.filter(o => ['paid', 'refunded'].includes(o.status)).length);
    const patch = (id, body) => call('PATCH', `/api/admin/orders/${id}`, { token: tk, body });
    assert.equal((await patch(pend.id, { status: 'shipped', tracking: 'x' })).status, 409);
    assert.equal((await patch(paid.id, { status: 'shipped' })).status, 400);
    assert.equal((await patch(paid.id, { status: 'shipped', carrier: 'DHL', tracking: '123' })).data.order.tracking, '123');
    await call('PATCH', '/api/admin/product', { token: tk, body: { priceCents: 150000, stock: 1 } });
    const two = [(await call('POST', '/api/store/orders', { body: order() })).data, (await call('POST', '/api/store/orders', { body: order() })).data];
    await Promise.all(two.map(o => hook(mpPaid(o.id))));
    assert.deepEqual((await Promise.all(two.map(async o => (await view(o)).data.order.status))).sort(), ['paid', 'review'], 'la última pieza solo se vende una vez');
    assert.equal((await call('POST', '/api/store/orders', { body: order() })).status, 409);
  });
}

test('en producción no arranca con secretos de ejemplo', () => {
  const r = spawnSync(process.execPath, ['-e', "import('./src/config.js')"], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production', WEB_URL: 'https://a', FRONTEND_URL: 'https://a', PUBLIC_BACKEND_URL: 'https://a', JWT_ACCESS_SECRET: 'cambia_esto_por_un_secreto_largo_y_aleatorio' } });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /JWT_ACCESS_SECRET/);
});
