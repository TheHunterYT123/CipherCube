'use strict';
/* =========================================================
   PAYPAL — Orders v2 por REST (el SDK que usábamos está descontinuado).
   Flujo: se crea la orden, el cliente aprueba en PayPal y el servidor captura.
   Doc: https://developer.paypal.com/docs/api/orders/v2/
   ========================================================= */
import { config, providerConfigured } from '../../config.js';
import { callProvider, httpErr, toCents } from './http.js';

let _token = null;
async function accessToken(){
  if (!providerConfigured('paypal')) throw httpErr(503, 'PayPal no está configurado en el servidor.');
  if (_token && _token.until > Date.now()) return _token.value;
  const basic = Buffer.from(`${config.paypal.clientId}:${config.paypal.clientSecret}`).toString('base64');
  const r = await callProvider('PayPal', `${config.paypal.apiBase}/v1/oauth2/token`, {
    method: 'POST', headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials',
  });
  _token = { value: r.access_token, until: Date.now() + (r.expires_in - 60) * 1000 };
  return _token.value;
}
async function api(method, path, body, requestId){
  return callProvider('PayPal', config.paypal.apiBase + path, {
    method,
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json', Prefer: 'return=representation', ...(requestId && { 'PayPal-Request-Id': requestId }) },
    body: body && JSON.stringify(body),
  });
}

async function create({ description, customId, value, currency, returnUrl, cancelUrl, requestId, shipping = 'GET_FROM_FILE' }){
  const r = await api('POST', '/v2/checkout/orders', {
    intent: 'CAPTURE',
    purchase_units: [{ description, custom_id: customId, amount: { currency_code: currency, value } }],
    payment_source: { paypal: { experience_context: { brand_name: 'CipherCube', locale: 'es-MX', user_action: 'PAY_NOW', shipping_preference: shipping, return_url: returnUrl, cancel_url: cancelUrl } } },
  }, requestId);
  const link = (r.links || []).find(l => l.rel === 'payer-action' || l.rel === 'approve');
  if (!link) throw httpErr(502, 'PayPal no devolvió la página de pago.');
  return { id: r.id, url: link.href };
}

/* ---- Kit físico ---- */
export function createKitOrder(order, returnUrl, cancelUrl){
  return create({
    description: `CipherCube: pedido ${order.code}`, customId: order.id,
    value: (order.total_cents / 100).toFixed(2), currency: order.currency,
    returnUrl, cancelUrl, requestId: `${order.id}-${Date.now()}`, shipping: 'NO_SHIPPING', // la dirección ya la tenemos
  });
}

/** Estado REAL de la orden según PayPal; si está aprobada, la cobra. Se puede repetir. */
export async function settleKitOrder(paypalOrderId){
  const path = `/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}`;
  let r = await api('GET', path);
  if (r.status === 'APPROVED'){
    try{ r = await api('POST', `${path}/capture`, {}, `cap-${paypalOrderId}`); }
    catch(e){ if (e.providerStatus !== 422) throw e; r = await api('GET', path); } // otro aviso la cobró antes
  }
  const unit = r.purchase_units?.[0], cap = unit?.payments?.captures?.[0];
  const state = { COMPLETED: 'approved', PENDING: 'pending', REFUNDED: 'refunded', DECLINED: 'rejected', FAILED: 'rejected' }[cap?.status] || 'pending';
  return { orderId: cap?.custom_id || unit?.custom_id, ref: cap?.id || null, state, cents: toCents(cap?.amount?.value), currency: cap?.amount?.currency_code };
}

/** Comprueba con PayPal que el aviso es suyo (si hay PAYPAL_WEBHOOK_ID). */
export async function webhookIsGenuine(headers, event){
  if (!config.paypal.webhookId) return !config.isProd;
  const h = n => headers[`paypal-${n}`];
  const r = await api('POST', '/v1/notifications/verify-webhook-signature', {
    auth_algo: h('auth-algo'), cert_url: h('cert-url'), transmission_id: h('transmission-id'),
    transmission_sig: h('transmission-sig'), transmission_time: h('transmission-time'),
    webhook_id: config.paypal.webhookId, webhook_event: event,
  });
  return r.verification_status === 'SUCCESS';
}

/* ---- Planes de la app ---- */
export function createOrder(user, plan, amount, currency){
  return create({
    description: `CipherCube: plan ${plan}`, customId: `${user.id}|${plan}`, value: Number(amount).toFixed(2), currency: currency.toUpperCase(),
    returnUrl: `${config.frontendUrl}/?pago=ok&proveedor=paypal`, cancelUrl: `${config.frontendUrl}/?pago=cancelado`, shipping: 'NO_SHIPPING',
  });
}
/** Captura una orden aprobada. Devuelve datos de concesión si quedó cobrada. */
export async function captureOrder(orderId){
  const r = await settleKitOrder(orderId);
  const [userId, plan] = String(r.orderId || '').split('|');
  if (r.state !== 'approved' || !plan) return null;
  return { eventId: orderId, userId, plan, providerRef: orderId, amount: (r.cents / 100).toFixed(2), currency: r.currency };
}
