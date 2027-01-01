import { auth, request, currentUser, forgetSession, safeReturn, money, day, h, wire, ESTADOS_PEDIDO } from './api.js';

const $ = s => document.querySelector(s), BASE = import.meta.env.BASE_URL;
const go = path => location.replace(path);
const param = n => new URLSearchParams(location.search).get(n) || '';
const good = (note, text) => { note.className = 'aviso bien'; note.textContent = text; note.hidden = false; };
function keepReturn() { if (location.search.includes('volver=')) document.querySelectorAll('[data-conserva]').forEach(a => { a.href += location.search; }); }

export function initEntrar() {
  keepReturn(); currentUser().then(u => { if (u) go(safeReturn(`${BASE}cuenta/`)); }).catch(() => {});
  const first = $('[data-form=entrar]'), second = $('[data-form=codigo]'); let challenge = null;
  wire(first, async f => {
    const r = await auth.login(f.email, f.password);
    if (!r.twoFactorRequired) return go(safeReturn(`${BASE}cuenta/`));
    challenge = r.challengeToken; first.hidden = true; second.hidden = false; second.code.focus();
  });
  wire(second, async f => { await auth.second(challenge, f.code); go(safeReturn(`${BASE}cuenta/`)); });
}
export function initRegistro() {
  keepReturn();
  wire($('.acceso'), async f => { await auth.register(f.email, f.password, f.name.trim()); go(safeReturn(`${BASE}cuenta/`)); });
}
export function initRecuperar() {
  wire($('.acceso'), async (f, note) => { await auth.forgot(f.email); good(note, 'Si hay una cuenta con ese correo, el enlace va en camino. Caduca en una hora. Revisa también el correo no deseado.'); });
}
export function initRestablecer() {
  const form = $('.acceso'), token = param('t'), note = form.querySelector('.aviso');
  history.replaceState(null, '', location.pathname); // que el enlace no quede en el historial
  if (!token) { note.className = 'aviso mal'; note.textContent = 'Falta el enlace completo. Ábrelo desde tu correo.'; note.hidden = false; form.querySelector('[type=submit]').hidden = true; return; }
  wire(form, async (f, n) => { await auth.reset(token, f.password); forgetSession(); form.reset(); n.className = 'aviso bien'; n.replaceChildren('Contraseña guardada. ', h('a', { href: `${BASE}entrar/` }, 'Inicia sesión')); n.hidden = false; });
}
export async function initVerificar() {
  const out = $('.resultado'), token = param('t'); history.replaceState(null, '', location.pathname);
  try { if (!token) throw new Error('Falta el enlace completo. Ábrelo desde tu correo.'); await auth.verify(token); out.className = 'aviso bien'; out.textContent = 'Listo, tu correo quedó verificado.'; }
  catch (e) { out.className = 'aviso mal'; out.textContent = e.message; }
}

export async function initCuenta() {
  let u; const box = $('.cuenta');
  try { u = await currentUser(); } catch (e) { box.replaceChildren(h('h1', {}, 'No pudimos abrir tu cuenta'), h('p', { className: 'entrada' }, e.message), h('a', { className: 'boton', href: location.href }, 'Intentar de nuevo')); return; }
  if (!u) return go(`${BASE}entrar/?volver=${BASE}cuenta/`);
  const paint = () => { $('[data-nombre]').textContent = u.displayName ? `Hola, ${u.displayName}` : 'Mi cuenta'; $('[data-correo]').textContent = u.email; };
  paint(); $('.cuenta .cargando').remove(); $('.cuenta .vista').hidden = false;
  $('.verifica').hidden = u.emailVerified; $('.panel-admin').hidden = !u.isAdmin;
  $('[data-salir]').addEventListener('click', async () => { await auth.logout().catch(() => {}); go(BASE); });
  $('[data-reenviar]').addEventListener('click', async e => { const p = e.target.parentElement; try { await request('POST', '/api/auth/resend-verification', {}); p.textContent = 'Te enviamos otro enlace.'; } catch (x) { p.textContent = x.message; } });

  const list = $('.pedidos');
  request('GET', '/api/store/orders').then(({ orders }) => {
    if (!orders.length) { list.append(h('p', { className: 'suave' }, 'Aún no tienes pedidos. ', h('a', { href: `${BASE}kit/` }, 'Ver el kit'))); return; }
    orders.forEach(o => list.append(h('a', { className: 'pedido-fila', href: `${BASE}pedido/?id=${o.id}` }, h('strong', {}, o.code), h('span', {}, day(o.createdAt)), h('span', {}, `${o.qty} × kit, ${money(o.totalCents)}`), h('span', {}, ESTADOS_PEDIDO[o.status]))));
  }).catch(e => list.append(h('p', { className: 'aviso mal' }, e.message)));

  const name = $('[data-form=nombre]'); name.elements.name.value = u.displayName || '';
  wire(name, async (f, n) => { u = (await request('PATCH', '/api/profile', { displayName: f.name.trim() })).user; paint(); good(n, 'Guardado.'); });
  wire($('[data-form=clave]'), async f => {
    await request('POST', '/api/profile/change-password', { currentPassword: f.actual, newPassword: f.nueva });
    forgetSession(); go(`${BASE}entrar/`); // el servidor cerró todas las sesiones
  });
  twoFactor($('.dos'));
}

async function twoFactor(box) {
  const note = () => h('p', { className: 'aviso', role: 'alert', hidden: true });
  const draw = async () => {
    try {
      const s = await request('GET', '/api/profile/2fa');
      if (!s.enabled) {
        const b = h('button', { className: 'boton claro', type: 'button' }, 'Activar'), n = note();
        b.addEventListener('click', async () => { b.disabled = true; try { setup(await request('POST', '/api/profile/2fa/setup', {})); } catch (e) { n.className = 'aviso mal'; n.textContent = e.message; n.hidden = false; b.disabled = false; } });
        box.replaceChildren(h('p', { className: 'suave' }, 'Además de tu contraseña, pide un código de tu teléfono al entrar.'), b, n);
      } else {
        const form = h('form', { className: 'fila' }, h('div', { className: 'campo' }, h('label', { for: 'p2' }, 'Contraseña, para desactivarla'), h('input', { id: 'p2', name: 'password', type: 'password', required: true, autocomplete: 'current-password' })), h('button', { className: 'boton claro', type: 'submit' }, 'Desactivar'), note());
        box.replaceChildren(h('p', {}, `Activada. Te quedan ${s.recoveryCodesLeft} códigos de recuperación.`), form);
        wire(form, async f => { await request('POST', '/api/profile/2fa/disable', { password: f.password }); draw(); });
      }
    } catch (e) { box.replaceChildren(h('p', { className: 'aviso mal' }, e.message)); }
  };
  const setup = s => {
    const form = h('form', { className: 'fila' }, h('div', { className: 'campo' }, h('label', { for: 'c2' }, 'Código de 6 dígitos'), h('input', { id: 'c2', name: 'code', inputMode: 'numeric', required: true, maxLength: 6, autocomplete: 'one-time-code' })), h('button', { className: 'boton', type: 'submit' }, 'Confirmar'), note());
    box.replaceChildren(h('p', {}, 'Escanea este código con tu aplicación autenticadora.'), h('img', { src: s.qrDataUrl, width: 184, height: 184, alt: 'Código QR' }), h('p', { className: 'suave' }, `¿No puedes escanearlo? Escribe esta clave: ${s.secret}`), form);
    wire(form, async f => {
      const r = await request('POST', '/api/profile/2fa/enable', { code: f.code });
      box.replaceChildren(h('p', { className: 'aviso bien' }, 'Activada. Guarda estos códigos: cada uno sirve una vez si pierdes tu teléfono. No se volverán a mostrar.'), h('ul', { className: 'codigos' }, r.recoveryCodes.map(c => h('li', {}, c))), h('button', { className: 'boton claro', type: 'button', onclick: draw }, 'Ya los guardé'));
    });
  };
  draw();
}
