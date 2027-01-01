'use strict';
/* =========================================================
   ORDER SERVICE — precio, pedido y cobro del kit físico.

   Reglas que no se negocian:
   · El total lo calcula el servidor; lo que mande el navegador solo sirve para avisarle
     de que el precio cambió.
   · Un pedido pasa a pagado ÚNICAMENTE con el estado que devuelve la API del proveedor.
   · Importe o moneda distintos, o sin inventario: el dinero llegó, así que no se pierde
     ni se da por bueno; queda en "review" para que lo resuelva una persona.
   ========================================================= */
import crypto, { randomUUID } from 'node:crypto';
import { query, tx, FOR_UPDATE } from '../db/pool.js';
import { config, providerConfigured } from '../config.js';
import { KIT_SKU } from '../db/seedStore.js';
import { httpErr } from './payments/http.js';
import * as paypal from './payments/paypal.js';
import * as mercadopago from './payments/mercadopago.js';
import { logEvent } from './audit.service.js';
import { sendOrderPaid, sendOrderShipped } from './email.service.js';

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const PROVIDERS = ['mercadopago', 'paypal'];

export async function getProduct(){
  const { rows } = await query(`SELECT sku, name, price_cents, stock FROM products WHERE sku=?`, [KIT_SKU]);
  const p = rows[0];
  if (!p) throw httpErr(503, 'La tienda aún no está configurada.');
  return { sku: p.sku, name: p.name, priceCents: p.price_cents, stock: p.stock };
}
export async function setProduct({ priceCents, stock }){
  await query(`UPDATE products SET price_cents=?, stock=?, updated_at=CURRENT_TIMESTAMP WHERE sku=?`, [priceCents, stock, KIT_SKU]);
}

/** Lo que la web necesita para pintar la tienda. El inventario exacto no se publica. */
export async function storefront(){
  const p = await getProduct(), providers = PROVIDERS.filter(providerConfigured);
  return {
    name: p.name, priceCents: p.priceCents, currency: 'MXN', shippingCents: config.store.shippingCents,
    maxQty: Math.min(config.store.maxQty, p.stock), available: config.store.open && p.stock > 0 && providers.length > 0,
    soldOut: config.store.open && p.stock <= 0, providers,
  };
}

export async function quote({ qty, coupon }){
  const p = await getProduct();
  if (qty > config.store.maxQty) throw httpErr(400, `Puedes pedir hasta ${config.store.maxQty} kits por compra.`);
  let percent = 0, couponError = null;
  if (coupon){
    const { rows } = await query(`SELECT percent, max_uses, used FROM coupons WHERE code=? AND active=1`, [coupon]);
    if (!rows[0]) couponError = 'Ese código no es válido.';
    else if (rows[0].max_uses != null && rows[0].used >= rows[0].max_uses) couponError = 'Ese código ya se agotó.';
    else percent = rows[0].percent;
  }
  const subtotal = p.priceCents * qty, discount = Math.round(subtotal * percent / 100), shipping = config.store.shippingCents;
  return {
    qty, unitCents: p.priceCents, subtotalCents: subtotal, discountCents: discount, percent, shippingCents: shipping,
    totalCents: subtotal - discount + shipping, currency: 'MXN', coupon: percent ? coupon : null, couponError,
  };
}

const findOrder = async id => (await query(`SELECT * FROM orders WHERE id=?`, [id])).rows[0] || null;

/** Abre la operación en el proveedor y guarda su número en el pedido. */
async function openPayment(order, key, provider){
  if (!providerConfigured(provider)) throw httpErr(503, 'Ese método de pago no está disponible.');
  const back = `${config.webUrl}/pedido/?id=${order.id}&k=${key}`;
  const session = provider === 'paypal'
    ? await paypal.createKitOrder(order, back, `${back}&cancelado=1`)
    : await mercadopago.createKitPreference(order, back);
  await query(`UPDATE orders SET provider=?, provider_order=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`, [provider, session.id, order.id]);
  return session.url;
}

export async function createOrder(data, userId){
  const store = await storefront();
  if (!store.available) throw httpErr(409, store.soldOut ? 'El kit está agotado por ahora.' : 'La tienda todavía no está abierta.');
  const q = await quote(data);
  if (q.couponError) throw httpErr(400, q.couponError);
  if (data.qty > store.maxQty) throw httpErr(409, `Solo quedan ${store.maxQty} kits disponibles.`);
  if (q.totalCents !== data.expectedTotalCents) throw Object.assign(httpErr(409, 'El precio cambió. Revisa el nuevo total antes de pagar.'), { code: 'PRICE_CHANGED', quote: q });

  const key = crypto.randomBytes(24).toString('base64url'); // quien compra sin cuenta consulta su pedido con esto
  const id = randomUUID(), code = 'CC-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const { rows } = await query(
    `INSERT INTO orders (id, code, key_hash, user_id, email, sku, qty, unit_cents, discount_cents, shipping_cents, total_cents, currency, coupon, shipping, provider)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    [id, code, sha256(key), userId || null, data.email, KIT_SKU, q.qty, q.unitCents, q.discountCents, q.shippingCents, q.totalCents, q.currency, q.coupon, JSON.stringify(data.shipping), data.provider]
  );
  const url = await openPayment(rows[0], key, data.provider);
  await logEvent('checkout_started', `Pedido ${code} iniciado (${data.provider})`, { userId, userEmail: data.email });
  return { id, key, url };
}

/** Pedido visible para su dueño: por la llave del enlace o por su cuenta. */
export async function orderFor(id, { key, userId }){
  const o = await findOrder(id);
  const byKey = o && key && sha256(String(key)) === o.key_hash, byUser = o && userId && o.user_id === userId;
  if (!byKey && !byUser) throw httpErr(404, 'No encontramos ese pedido.');
  return o;
}

export async function retryPayment(order, key, provider){
  if (order.status !== 'pending') throw httpErr(409, 'Este pedido ya no está pendiente de pago.');
  if (order.provider === 'paypal' && order.provider_order) order = await confirm(order); // ¿ya lo había aprobado?
  if (order.status !== 'pending') throw httpErr(409, 'Tu pago ya se recibió.');
  return openPayment(order, key, provider);
}

/** Al volver del proveedor: le pregunta el estado real, sin esperar a su aviso. */
export async function confirm(order, paymentId){
  if (order.status !== 'pending') return order;
  let state = null;
  if (order.provider === 'paypal' && order.provider_order) state = await paypal.settleKitOrder(order.provider_order);
  else if (order.provider === 'mercadopago' && paymentId) state = await mercadopago.fetchKitPayment(paymentId);
  if (!state || state.orderId !== order.id) return order;
  await settle(order.provider, state);
  return { ...(await findOrder(order.id)), lastPayment: state.state };
}

/** Aplica al pedido el estado que dio el proveedor. Repetirlo no cambia nada. */
export async function settle(provider, { orderId, ref, state, cents, currency }){
  const result = await tx(async q => {
    const o = (await q(`SELECT * FROM orders WHERE id=?${FOR_UPDATE}`, [orderId || ''])).rows[0];
    if (!o) return null;
    if (state === 'refunded'){
      if (o.payment_ref !== ref || o.status === 'refunded') return null;
      await q(`UPDATE orders SET status='refunded', updated_at=CURRENT_TIMESTAMP WHERE id=?`, [o.id]);
      return { event: 'refunded', order: o };
    }
    if (state !== 'approved' || o.payment_ref === ref) return null;
    if (o.payment_ref){ // segundo cobro del mismo pedido: hay que devolver uno
      if (String(o.note || '').includes(ref)) return null;
      await q(`UPDATE orders SET note=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`, [`${o.note ? o.note + ' · ' : ''}Cobro duplicado ${provider} ${ref}: reembolsar`, o.id]);
      return { event: 'duplicate', order: o };
    }
    let status = 'paid', note = null;
    if (cents !== o.total_cents || currency !== o.currency){ status = 'review'; note = `Importe recibido ${cents / 100} ${currency}; se esperaba ${o.total_cents / 100} ${o.currency}`; }
    else {
      const taken = await q(`UPDATE products SET stock=stock-?, updated_at=CURRENT_TIMESTAMP WHERE sku=? AND stock>=?`, [o.qty, o.sku, o.qty]);
      if (taken.rowCount !== 1){ status = 'review'; note = 'Pagado sin inventario suficiente'; }
    }
    if (o.coupon) await q(`UPDATE coupons SET used=used+1 WHERE code=?`, [o.coupon]);
    const { rows } = await q(
      `UPDATE orders SET status=?, note=?, provider=?, payment_ref=?, paid_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=? RETURNING *`,
      [status, note, provider, ref, o.id]);
    return { event: status, order: rows[0] };
  });
  if (!result) return;
  const { event, order } = result;
  await logEvent(event === 'paid' ? 'payment_succeeded' : 'payment_failed', `Pedido ${order.code}: ${event}`, { severity: event === 'paid' ? 'info' : 'warn', userEmail: order.email });
  if (event === 'paid') await sendOrderPaid(order).catch(e => console.error('[pedido] correo:', e.message));
}

const iso = t => (t == null ? null : t instanceof Date ? t.toISOString() : String(t).includes('T') ? t : String(t).replace(' ', 'T') + 'Z');
export function orderView(o){
  return {
    id: o.id, code: o.code, status: o.status, qty: o.qty, unitCents: o.unit_cents, discountCents: o.discount_cents, shippingCents: o.shipping_cents,
    totalCents: o.total_cents, currency: o.currency, provider: o.provider, email: o.email, shipping: JSON.parse(o.shipping),
    carrier: o.carrier, tracking: o.tracking, createdAt: iso(o.created_at), paidAt: iso(o.paid_at), lastPayment: o.lastPayment || null,
  };
}

/** Pedidos de la cuenta. Los hechos sin cuenta aparecen solo si el correo está verificado. */
export async function ordersOf(user){
  const { rows } = await query(
    `SELECT * FROM orders WHERE (user_id=? OR (user_id IS NULL AND email=? AND ?=1)) AND status<>'cancelled' ORDER BY created_at DESC LIMIT 100`,
    [user.id, user.email_normalized, user.email_verified ? 1 : 0]);
  return rows.map(orderView);
}

/* ---- Panel ---- */
export async function adminListOrders(){
  const { rows } = await query(`SELECT * FROM orders ORDER BY created_at DESC LIMIT 500`);
  return rows.map(o => ({ ...orderView(o), note: o.note, paymentRef: o.payment_ref, coupon: o.coupon }));
}

const NEXT = { pending: ['cancelled'], review: ['paid', 'refunded'], paid: ['preparing', 'shipped', 'refunded'], preparing: ['shipped', 'refunded'], shipped: ['delivered', 'refunded'], delivered: ['refunded'] };
export async function adminUpdateOrder(id, { status, carrier, tracking }){
  const order = await tx(async q => {
    const o = (await q(`SELECT * FROM orders WHERE id=?${FOR_UPDATE}`, [id])).rows[0];
    if (!o) throw httpErr(404, 'No encontramos ese pedido.');
    if (!(NEXT[o.status] || []).includes(status)) throw httpErr(409, `Un pedido en "${o.status}" no puede pasar a "${status}".`);
    if (status === 'shipped' && !tracking) throw httpErr(400, 'Escribe el número de guía.');
    return (await q(`UPDATE orders SET status=?, carrier=COALESCE(?, carrier), tracking=COALESCE(?, tracking), updated_at=CURRENT_TIMESTAMP WHERE id=? RETURNING *`,
      [status, carrier || null, tracking || null, id])).rows[0];
  });
  if (status === 'shipped') await sendOrderShipped(order).catch(e => console.error('[pedido] correo:', e.message));
  return { ...orderView(order), note: order.note, paymentRef: order.payment_ref, coupon: order.coupon };
}
