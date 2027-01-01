'use strict';
/* =========================================================
   MERCADOPAGO — preferencia de pago (Checkout Pro) + consulta de pago.
   Flujo: el backend crea una preferencia, el frontend redirige a
   init_point; MercadoPago notifica por webhook al confirmarse.
   Doc: https://www.mercadopago.com.mx/developers/es/docs/checkout-pro
   ========================================================= */
import crypto from 'node:crypto';
import { MercadoPagoConfig, Preference, Payment } from 'mercadopago';
import { config, providerConfigured } from '../../config.js';
import { callProvider, httpErr, toCents } from './http.js';

let _mp = null;
function mp(){
  if (!providerConfigured('mercadopago')) throw httpErr(503, 'MercadoPago no está configurado en el servidor.');
  if (!_mp) _mp = new MercadoPagoConfig({ accessToken: config.mercadopago.accessToken });
  return _mp;
}

/** Crea una preferencia de pago. Devuelve { id, url }. */
export async function createPreference(user, plan, amount, currency){
  const pref = new Preference(mp());
  const res = await pref.create({
    body: {
      items: [{
        id: `ciphercube-${plan}`,
        title: `CipherCube — plan ${plan}`,
        quantity: 1,
        unit_price: Number(amount),
        currency_id: currency.toUpperCase(),
      }],
      payer: { email: user.email },
      external_reference: `${user.id}|${plan}`,
      metadata: { user_id: user.id, plan },
      back_urls: {
        success: `${config.frontendUrl}/?pago=ok&proveedor=mercadopago`,
        failure: `${config.frontendUrl}/?pago=cancelado`,
        pending: `${config.frontendUrl}/?pago=pendiente`,
      },
      auto_return: 'approved',
      notification_url: `${config.publicBackendUrl}/api/payments/webhook/mercadopago`,
    },
  });
  return { id: res.id, url: res.init_point };
}

/** Consulta un pago por id y, si está aprobado, devuelve datos de concesión. */
export async function fetchPaymentGrant(paymentId){
  const payment = new Payment(mp());
  const p = await payment.get({ id: paymentId });
  if (p.status !== 'approved') return null;
  const ref = p.external_reference || (p.metadata ? `${p.metadata.user_id}|${p.metadata.plan}` : '');
  const [userId, plan] = String(ref).split('|');
  return {
    eventId: String(paymentId),
    userId, plan,
    providerRef: String(paymentId),
    amount: p.transaction_amount != null ? String(p.transaction_amount) : null,
    currency: p.currency_id || null,
  };
}

/* ---- Kit físico (REST directo: las pruebas lo apuntan a un proveedor simulado) ---- */
function api(method, path, body, idem){
  if (!providerConfigured('mercadopago')) throw httpErr(503, 'Mercado Pago no está configurado en el servidor.');
  return callProvider('Mercado Pago', config.mercadopago.apiBase + path, {
    method, body: body && JSON.stringify(body),
    headers: { Authorization: `Bearer ${config.mercadopago.accessToken}`, 'Content-Type': 'application/json', ...(idem && { 'X-Idempotency-Key': idem }) },
  });
}

export async function createKitPreference(order, backUrl){
  const https = u => u.startsWith('https://'); // Mercado Pago rechaza direcciones locales en estos dos campos
  const r = await api('POST', '/checkout/preferences', {
    // Un solo renglón con el total ya calculado: así descuento y envío no pueden descuadrarse.
    items: [{ id: order.sku, title: `CipherCube Mini × ${order.qty} (pedido ${order.code})`, quantity: 1, unit_price: order.total_cents / 100, currency_id: order.currency }],
    payer: { email: order.email },
    external_reference: `order:${order.id}`,
    statement_descriptor: 'CIPHERCUBE',
    back_urls: { success: backUrl, failure: backUrl, pending: backUrl },
    ...(https(backUrl) && { auto_return: 'approved' }),
    ...(https(config.publicBackendUrl) && { notification_url: `${config.publicBackendUrl}/api/payments/webhook/mercadopago` }),
  }, `${order.id}-${Date.now()}`);
  return { id: r.id, url: r.init_point };
}

/** Estado REAL de un pago del kit. null si ese pago no es de un pedido. */
export async function fetchKitPayment(paymentId){
  if (!/^\d+$/.test(String(paymentId))) return null;
  const p = await api('GET', `/v1/payments/${paymentId}`);
  const ref = String(p.external_reference || '');
  if (!ref.startsWith('order:')) return null;
  const state = { approved: 'approved', refunded: 'refunded', charged_back: 'refunded', rejected: 'rejected', cancelled: 'rejected' }[p.status] || 'pending';
  return { orderId: ref.slice(6), ref: String(p.id), state, cents: toCents(p.transaction_amount), currency: p.currency_id };
}

/** Firma x-signature del aviso: HMAC-SHA256 de "id:…;request-id:…;ts:…;". */
export function webhookIsGenuine(req){
  const secret = config.mercadopago.webhookSecret;
  if (!secret) return !config.isProd;
  const parts = Object.fromEntries(String(req.headers['x-signature'] || '').split(',').map(s => s.split('=').map(x => x.trim())));
  const id = req.query['data.id'], rid = req.headers['x-request-id'];
  const manifest = (id ? `id:${String(id).toLowerCase()};` : '') + (rid ? `request-id:${rid};` : '') + `ts:${parts.ts};`;
  const mine = crypto.createHmac('sha256', secret).update(manifest).digest();
  const theirs = Buffer.from(String(parts.v1 || ''), 'hex');
  return theirs.length === mine.length && crypto.timingSafeEqual(mine, theirs);
}
