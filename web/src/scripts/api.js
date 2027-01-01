/* Cliente del servidor de CipherCube: es el mismo sistema de cuentas que usa la app.
   El token de acceso vive solo en memoria; el de renovación, en una cookie que este código
   no puede leer. */
import { API_URL } from '../config.js';

const HINT = 'cc-sesion'; // solo dice "quizá hay sesión", para no preguntar en cada visita
let access = null, user = null, refreshing = null;
const hint = on => { try { on ? localStorage.setItem(HINT, '1') : localStorage.removeItem(HINT); } catch { /* */ } };
const hinted = () => { try { return !!localStorage.getItem(HINT); } catch { return true; } };

async function raw(method, path, body, headers = {}) {
  if (!API_URL) throw Object.assign(new Error('Las cuentas y la compra en línea abren pronto.'), { status: 0, closed: true });
  let res;
  try {
    res = await fetch(API_URL + path, {
      method, credentials: 'include', body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'X-CC-Client': 'web', ...(body !== undefined && { 'Content-Type': 'application/json' }), ...(access && { Authorization: `Bearer ${access}` }), ...headers },
    });
  } catch { throw Object.assign(new Error('No pudimos conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.'), { status: 0 }); }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.error || 'Algo salió mal. Inténtalo de nuevo.'), { status: res.status, code: data?.code, data });
  return data;
}
function start(s) { access = s.accessToken; user = s.user; hint(true); return user; }

function renew() {
  refreshing ||= raw('POST', '/api/auth/refresh', {}).then(start)
    .catch(e => { if (e.status === 401) { access = user = null; hint(false); return null; } throw e; })
    .finally(() => { refreshing = null; });
  return refreshing;
}
export async function request(method, path, body, headers) {
  if (!access && hinted()) await renew();
  try { return await raw(method, path, body, headers); }
  catch (e) { if (e.status !== 401 || !access) throw e; access = null; if (!(await renew())) throw e; return raw(method, path, body, headers); }
}
/** Usuario con sesión, o null. */
export async function currentUser() { return user || (hinted() ? renew() : null); }

export const auth = {
  async login(email, password) { const r = await raw('POST', '/api/auth/login', { email, password }); return r.twoFactorRequired ? r : { user: start(r) }; },
  async second(challengeToken, code) {
    const c = code.trim(), body = /^\d{6}$/.test(c.replace(/\s/g, '')) ? { code: c } : { recoveryCode: c };
    return start(await raw('POST', '/api/auth/2fa', { challengeToken, ...body }));
  },
  async register(email, password, displayName) { return start(await raw('POST', '/api/auth/register', { email, password, displayName: displayName || undefined })); },
  async logout() { try { await raw('POST', '/api/auth/logout', {}); } finally { access = user = null; hint(false); } },
  forgot: email => raw('POST', '/api/auth/forgot-password', { email }),
  reset: (token, password) => raw('POST', '/api/auth/reset-password', { token, password }),
  verify: token => raw('POST', '/api/auth/verify-email', { token }),
};
export const forgetSession = () => { access = user = null; hint(false); };
/** Solo rutas de este sitio: un ?volver= externo serviría para engañar a la gente. */
export function safeReturn(fallback) {
  const v = new URLSearchParams(location.search).get('volver') || '';
  return /^\/(?![/\\])/.test(v) ? v : fallback;
}
export const money = (cents, cur = 'MXN') => new Intl.NumberFormat('es-MX', { style: 'currency', currency: cur, minimumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
export const day = iso => new Intl.DateTimeFormat('es-MX', { dateStyle: 'long' }).format(new Date(iso));
/** Nodo con texto plano: nada que venga del servidor se inserta como HTML. */
export function h(tag, props = {}, ...kids) {
  const el = Object.assign(document.createElement(tag), props);
  for (const k of ['aria-label', 'for', 'role']) if (k in props) el.setAttribute(k, props[k]);
  el.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false)); return el;
}
/** Conecta un formulario: bloquea el botón mientras trabaja y muestra el error en su aviso. */
export function wire(form, run) {
  const btn = form.querySelector('[type=submit]'), note = form.querySelector('.aviso');
  form.addEventListener('submit', async e => {
    e.preventDefault(); note.hidden = true; note.className = 'aviso mal';
    btn.disabled = true; btn.setAttribute('aria-busy', 'true');
    try { await run(Object.fromEntries(new FormData(form)), note); }
    catch (err) { note.textContent = err.message; note.hidden = false; note.focus?.(); }
    finally { btn.disabled = false; btn.removeAttribute('aria-busy'); }
  });
}
export const ESTADOS_PEDIDO = { pending: 'Pago pendiente', paid: 'Pagado', review: 'Pago en revisión', preparing: 'En preparación', shipped: 'Enviado', delivered: 'Entregado', cancelled: 'Cancelado', refunded: 'Reembolsado' };
