/* Panel mínimo para operar: cobros, envíos, precio e inventario. Quien no es administrador
   no recibe datos: lo decide el servidor en cada petición. */
import { request, currentUser, money, day, h, wire, ESTADOS_PEDIDO } from './api.js';

const BASE = import.meta.env.BASE_URL, box = document.querySelector('.admin');
const NEXT = { pending: ['cancelled'], review: ['paid', 'refunded'], paid: ['preparing', 'shipped', 'refunded'], preparing: ['shipped', 'refunded'], shipped: ['delivered', 'refunded'], delivered: ['refunded'], cancelled: [], refunded: [] };
const LABEL = { cancelled: 'Cancelar', paid: 'Aprobar', refunded: 'Marcar reembolsado', preparing: 'Preparando', shipped: 'Marcar enviado', delivered: 'Marcar entregado' };
const field = (id, label, props) => h('div', { className: 'campo' }, h('label', { for: id }, label), h('input', { id, name: id, ...props }));
const note = () => h('p', { className: 'aviso', role: 'alert', hidden: true });
const filled = o => !['pending', 'cancelled', 'refunded'].includes(o.status);

export async function initAdmin() {
  try {
    if (!(await currentUser())) return location.replace(`${BASE}entrar/?volver=${BASE}admin/`);
    draw(await request('GET', '/api/admin/orders'));
  } catch (e) {
    if (e.status === 403) return location.replace(`${BASE}acceso-denegado/`);
    box.replaceChildren(h('h1', {}, 'No pudimos cargar el panel'), h('p', { className: 'entrada' }, e.message), h('a', { className: 'boton', href: location.href }, 'Intentar de nuevo'));
  }
}
const reload = async () => draw(await request('GET', '/api/admin/orders'));

function draw({ orders, product }) {
  const sold = orders.filter(filled), todo = orders.filter(o => ['paid', 'preparing'].includes(o.status)).length, rev = orders.filter(o => o.status === 'review').length;
  const fig = (v, t) => h('div', {}, h('strong', {}, String(v)), h('span', { className: 'suave' }, t));
  const form = h('form', {}, field('price', 'Precio (MXN)', { type: 'number', min: 1, step: '0.01', required: true, value: product.priceCents / 100 }), field('stock', 'Inventario', { type: 'number', min: 0, step: 1, required: true, value: product.stock }), h('button', { className: 'boton claro', type: 'submit' }, 'Guardar'), note());
  box.replaceChildren(h('h1', {}, 'Tienda'),
    h('div', { className: 'cifras' }, fig(money(sold.reduce((s, o) => s + o.totalCents, 0)), 'cobrado'), fig(sold.reduce((s, o) => s + o.qty, 0), 'kits vendidos'), fig(todo, 'por enviar'), fig(rev, 'por revisar')),
    h('section', {}, form), h('section', {}, h('h2', {}, 'Pedidos'), orders.length ? orders.map(row) : h('p', { className: 'suave' }, 'Todavía no hay pedidos.')));
  wire(form, async (f, n) => { await request('PATCH', '/api/admin/product', { priceCents: Math.round(f.price * 100), stock: Number(f.stock) }); n.className = 'aviso bien'; n.textContent = 'Guardado.'; n.hidden = false; });
}
function row(o) {
  const s = o.shipping, n = note(), ship = NEXT[o.status].includes('shipped'), inputs = ship && [field(`c-${o.id}`, 'Paquetería', { maxLength: 60 }), field(`g-${o.id}`, 'Número de guía', { maxLength: 80 })];
  const act = to => h('button', { className: 'boton claro chico', type: 'button', onclick: async () => {
    if (['refunded', 'cancelled'].includes(to) && !confirm(to === 'refunded' ? 'Esto solo cambia el estado. El dinero se devuelve desde Mercado Pago o PayPal. ¿Ya lo hiciste?' : '¿Cancelar este pedido?')) return;
    try { await request('PATCH', `/api/admin/orders/${o.id}`, { status: to, ...(to === 'shipped' && { carrier: inputs[0].querySelector('input').value || undefined, tracking: inputs[1].querySelector('input').value || undefined }) }); await reload(); }
    catch (e) { n.className = 'aviso mal'; n.textContent = e.message; n.hidden = false; }
  } }, LABEL[to]);
  return h('details', {}, h('summary', {}, h('strong', {}, o.code), h('span', {}, day(o.createdAt)), h('span', {}, `${o.qty} × kit, ${money(o.totalCents)}`), h('span', {}, ESTADOS_PEDIDO[o.status])),
    h('div', { className: 'dentro' }, o.note && h('p', { className: 'aviso mal' }, o.note),
      h('p', {}, `${s.name}, tel. ${s.phone}, ${o.email}`, h('br'), `${s.street} ${s.number}, ${s.neighborhood}, ${s.zip} ${s.city}, ${s.state}.`, s.notes ? ` ${s.notes}` : ''),
      h('p', { className: 'suave' }, `${o.provider === 'paypal' ? 'PayPal' : 'Mercado Pago'}${o.paymentRef ? `, operación ${o.paymentRef}` : ''}${o.coupon ? `, cupón ${o.coupon}` : ''}${o.tracking ? `. Guía ${o.carrier || ''} ${o.tracking}` : ''}`),
      h('form', { onsubmit: e => e.preventDefault() }, inputs || [], NEXT[o.status].map(act)), n));
}
