/* Kit, carrito, pago y pedido. Regla: "pagado" solo lo dice el servidor. */
import { request, currentUser, money, day, h, wire, ESTADOS_PEDIDO } from './api.js';
import { getCart, setCart, clearCart } from './carrito.js';

const $ = s => document.querySelector(s), BASE = import.meta.env.BASE_URL;
const store = () => request('GET', '/api/store');
const quote = c => request('POST', '/api/store/quote', { qty: c.qty, ...(c.coupon && { coupon: c.coupon }) });

/** Por qué no se puede comprar ahora, o null si se puede. */
function blocked(s) {
  if (s.soldOut) return 'El kit está agotado por ahora.';
  if (!s.providers.length) return 'Los pagos en línea todavía no están activos. Puedes preparar tu carrito; aún no se puede pagar.';
  if (!s.available) return 'La tienda abre pronto. Todavía no recibimos pedidos.';
  return null;
}
function say(el, text, kind = '') { el.hidden = !text; el.className = `aviso estado ${kind}`; el.replaceChildren(...[].concat(text || '')); }
function totals(box, q) {
  const row = (a, b, cls = '') => h('div', { className: cls }, h('span', {}, a), h('span', {}, b));
  box.replaceChildren(...[
    row(`${q.qty} × ${money(q.unitCents)}`, money(q.subtotalCents ?? q.unitCents * q.qty)),
    q.discountCents ? row(`Descuento${q.coupon ? ` ${q.coupon}` : ''}`, `−${money(q.discountCents)}`) : null,
    row('Envío', q.shippingCents ? money(q.shippingCents) : 'Incluido'),
    row('Total', `${money(q.totalCents)} MXN`, 'total'),
  ].filter(Boolean));
}
function stepper(root, get, set, max = () => 99) {
  const [less, more] = root.querySelectorAll('button'), out = root.querySelector('output');
  const draw = () => { out.textContent = get(); less.disabled = get() <= 1; more.disabled = get() >= max(); };
  root.addEventListener('click', e => { const d = +e.target.dataset?.d; if (d) { set(Math.min(max(), Math.max(1, get() + d))); draw(); } });
  draw(); return draw;
}

export function initKit() {
  const big = $('.grande img');
  document.querySelectorAll('[data-foto]').forEach(b => b.addEventListener('click', () => {
    big.src = b.dataset.foto; big.alt = b.getAttribute('aria-label');
    document.querySelectorAll('[data-foto]').forEach(o => o.setAttribute('aria-pressed', String(o === b)));
  }));
  let qty = 1, max = 5;
  const draw = stepper($('.cantidad'), () => qty, n => { qty = n; }, () => max), note = $('.estado');
  store().then(s => {
    $('[data-precio]').textContent = money(s.priceCents);
    $('[data-envio]').textContent = s.shippingCents ? `Envío: ${money(s.shippingCents)}.` : 'Envío incluido en México.';
    if (s.maxQty > 0) max = s.maxQty; qty = Math.min(qty, max); draw(); say(note, blocked(s));
  }).catch(e => say(note, e.closed ? 'La compra en línea abre pronto.' : 'No pudimos consultar la tienda. El precio se confirma antes de pagar.'));
  $('.agregar').addEventListener('submit', e => {
    e.preventDefault(); const c = setCart({ qty: Math.min(max, getCart().qty + qty) });
    say(note, [`Listo: tienes ${c.qty} ${c.qty === 1 ? 'kit' : 'kits'} en el carrito. `, h('a', { href: `${BASE}carrito/` }, 'Ver carrito')], 'bien');
  });
}

export function initCarrito() {
  let max = 5, run = 0; const note = $('.estado'), pay = $('[data-pagar]'), form = $('.cupon'), err = form.querySelector('.aviso');
  form.coupon.value = getCart().coupon;
  async function refresh() {
    const c = getCart(), mine = ++run;
    $('.vacio').hidden = c.qty > 0; $('.lleno').hidden = c.qty === 0; if (!c.qty) return;
    try {
      const q = await quote(c); if (mine !== run) return;
      if (q.couponError) { err.textContent = q.couponError; err.className = 'aviso mal'; err.hidden = false; setCart({ coupon: '' }); }
      $('[data-unidad]').textContent = `${money(q.unitCents)} cada uno`; totals($('.totales'), q);
    } catch (e) { if (mine === run) { $('.totales').replaceChildren(); say(note, e.message, 'mal'); pay.hidden = true; } }
  }
  const draw = stepper($('.cantidad'), () => getCart().qty || 1, n => { setCart({ qty: n }); refresh(); }, () => max);
  $('[data-quitar]').addEventListener('click', () => { clearCart(); form.coupon.value = ''; refresh(); });
  form.addEventListener('submit', e => { e.preventDefault(); err.hidden = true; setCart({ coupon: form.coupon.value.trim().toUpperCase() }); refresh(); });
  refresh();
  store().then(s => { if (s.maxQty > 0) { max = s.maxQty; if (getCart().qty > max) { setCart({ qty: max }); refresh(); } draw(); } const b = blocked(s); say(note, b); pay.hidden = !!b && s.soldOut; }).catch(() => {});
}

export async function initPago() {
  const c = getCart(); if (!c.qty) { location.replace(`${BASE}carrito/`); return; }
  const form = $('.pago'), note = $('.estado'), btn = form.querySelector('[type=submit]'); let q = null;
  currentUser().then(u => { if (u) { $('.sesion').hidden = true; form.email.value ||= u.email; form.elements.name.value ||= u.displayName || ''; } }).catch(() => {});
  const load = async () => { q = await quote(getCart()); if (q.couponError) { setCart({ coupon: '' }); q = await quote(getCart()); } totals($('.totales'), q); };
  btn.disabled = true;
  try {
    const s = await store(); await load(); const b = blocked(s);
    form.querySelectorAll('[name=provider]').forEach(r => { r.disabled = !s.providers.includes(r.value); });
    const only = s.providers.length === 1 && form.querySelector(`[value=${s.providers[0]}]`); if (only) only.checked = true;
    if (b) say(note, b); else btn.disabled = false;
  } catch (e) { say(note, e.message, 'mal'); return; }
  wire(form, async f => {
    const shipping = Object.fromEntries(['name', 'phone', 'street', 'number', 'neighborhood', 'zip', 'city', 'state', 'notes'].map(k => [k, f[k] || undefined]));
    try {
      const o = await request('POST', '/api/store/orders', { qty: q.qty, coupon: q.coupon || undefined, email: f.email, provider: f.provider, expectedTotalCents: q.totalCents, acceptTerms: f.terms === 'on', shipping });
      location.href = o.url; await new Promise(() => {}); // el botón sigue ocupado hasta salir de la página
    } catch (e) { if (e.code === 'PRICE_CHANGED') { q = e.data.quote || q; await load(); } throw e; }
  });
  addEventListener('pageshow', e => { if (e.persisted) location.reload(); }); // volver atrás desde el proveedor
}

export async function initPedido() {
  const box = $('.pedido'), p = new URLSearchParams(location.search), id = p.get('id') || '', key = p.get('k') || '';
  const head = key ? { 'X-Order-Key': key } : {}, url = `/api/store/orders/${encodeURIComponent(id)}`, paymentId = p.get('payment_id') || p.get('collection_id');
  const fail = (t, d) => box.replaceChildren(h('div', { className: 'vista' }, h('h1', {}, t), h('p', { className: 'entrada' }, d), h('div', { className: 'acciones' }, h('a', { className: 'boton', href: location.href }, 'Intentar de nuevo'), h('a', { className: 'boton claro', href: `${BASE}cuenta/` }, 'Mi cuenta'))));
  if (!id) return fail('No encontramos ese pedido', 'Abre el enlace completo o búscalo en tu cuenta.');

  const TEXT = {
    paid: ['Pago confirmado. Gracias.', 'Te enviaremos la guía por correo en cuanto salga el paquete.'],
    review: ['Recibimos tu pago', 'Estamos revisando un detalle de tu pedido y te escribiremos. No hagas otro pago.'],
    preparing: ['Estamos preparando tu kit', 'Te enviaremos la guía por correo en cuanto salga el paquete.'],
    shipped: ['Tu pedido va en camino', ''], delivered: ['Pedido entregado', 'Esperamos que disfrutes tu cubo.'],
    refunded: ['Pedido reembolsado', 'El tiempo en que se refleja depende de tu banco.'], cancelled: ['Pedido cancelado', 'No se hizo ningún cargo.'],
  };
  function draw(o, waiting) {
    const open = o.status === 'pending', s = o.shipping;
    const [title, text] = !open ? TEXT[o.status] : p.has('cancelado') ? ['No se completó el pago', 'No se hizo ningún cargo. Tu pedido sigue aquí por si quieres intentarlo otra vez.']
      : o.lastPayment === 'rejected' ? ['El pago fue rechazado', 'No se hizo ningún cargo. Prueba con otro método.']
      : waiting ? ['Confirmando tu pago…', 'Le estamos preguntando al proveedor. Puede tardar unos segundos.']
      : ['Tu pago está pendiente', 'Aún no recibimos la confirmación. Si pagaste en efectivo o por transferencia, puede tardar; te avisaremos por correo.'];
    const pay = prov => h('button', { className: 'boton claro', type: 'button', onclick: async e => {
      e.target.disabled = true;
      try { location.href = (await request('POST', `${url}/pay`, { provider: prov }, head)).url; } catch (x) { err.textContent = x.message; err.hidden = false; e.target.disabled = false; }
    } }, prov === 'paypal' ? 'Pagar con PayPal' : 'Pagar con Mercado Pago');
    const err = h('p', { className: 'aviso mal', role: 'alert', hidden: true }), tot = h('div', { className: 'totales' }); totals(tot, o);
    box.replaceChildren(h('div', { className: 'vista' },
      h('h1', {}, title), text && h('p', { className: 'entrada' }, text),
      o.tracking && h('p', { className: 'aviso bien' }, `${o.carrier || 'Paquetería'}. Guía: ${o.tracking}`),
      h('div', { className: 'panel detalle' }, h('p', {}, h('strong', {}, `Pedido ${o.code}`), ` · ${ESTADOS_PEDIDO[o.status]} · ${day(o.createdAt)}`), tot,
        h('p', { className: 'suave' }, `Envío a ${s.name}: ${s.street} ${s.number}, ${s.neighborhood}, ${s.zip} ${s.city}, ${s.state}.`)),
      open && !waiting && key && h('div', { className: 'acciones' }, pay('mercadopago'), pay('paypal')), err));
  }
  try {
    let { order } = await request('POST', `${url}/confirm`, paymentId ? { paymentId } : {}, head);
    if (order.status !== 'pending') clearCart();
    const wait = order.status === 'pending' && !p.has('cancelado') && order.lastPayment !== 'rejected' && (paymentId || p.has('PayerID'));
    draw(order, wait);
    for (let i = 0; wait && i < 8 && order.status === 'pending'; i++) {
      await new Promise(r => setTimeout(r, 2500)); ({ order } = await request('POST', `${url}/confirm`, paymentId ? { paymentId } : {}, head));
    }
    if (wait) { if (order.status !== 'pending') clearCart(); draw(order, false); }
  } catch (e) {
    if (e.status === 404 || e.status === 401) fail('No encontramos ese pedido', 'Abre el enlace completo desde el que pagaste o búscalo en tu cuenta.');
    else fail('No pudimos consultar tu pedido', `${e.message} Si ya pagaste, tu pago no se pierde: quedó registrado con el proveedor.`);
  }
}
