/* Carrito en este navegador: solo cantidad y cupón. Los precios siempre vienen del servidor. */
const KEY = 'cc-carrito', listeners = new Set();
export function getCart() {
  try { const c = JSON.parse(localStorage.getItem(KEY)); return { qty: Math.max(0, Math.min(99, c.qty | 0)), coupon: String(c.coupon || '').slice(0, 40) }; }
  catch { return { qty: 0, coupon: '' }; }
}
export function setCart(next) {
  const c = { ...getCart(), ...next };
  try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* modo privado */ }
  listeners.forEach(f => f(c.qty));
  return c;
}
export const clearCart = () => setCart({ qty: 0, coupon: '' });
export function onCart(fn) { listeners.add(fn); fn(getCart().qty); }
addEventListener('storage', e => { if (e.key === KEY) listeners.forEach(f => f(getCart().qty)); });
