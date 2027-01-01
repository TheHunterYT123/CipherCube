'use strict';
/* =========================================================
   EMAIL SERVICE — correos transaccionales: cuenta y pedidos.
   Usa SMTP si está configurado. En desarrollo, sin SMTP, imprime el enlace en consola.
   ========================================================= */
import nodemailer from 'nodemailer';
import { config, smtpConfigured } from '../config.js';

let _transport = null;
function transport(){
  _transport ||= nodemailer.createTransport({
    host: config.smtp.host, port: config.smtp.port, secure: config.smtp.secure,
    auth: { user: config.smtp.user, pass: config.smtp.pass },
  });
  return _transport;
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (cents, cur) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: cur }).format(cents / 100);

/** lines: párrafos en texto plano. action: { label, url }. */
async function send(to, subject, lines, action){
  if (!smtpConfigured()){
    if (config.isProd) console.error(`[email] SMTP no configurado: no se envió "${subject}".`);
    else console.log(`\n[email] (DEV) ${to} · ${subject}\n  ${action ? action.url : lines.join(' ')}\n`);
    return { sent: false, link: action?.url };
  }
  await transport().sendMail({
    from: config.smtp.from, to, subject,
    text: [...lines, action && `${action.label}:\n${action.url}`].filter(Boolean).join('\n\n'),
    html: `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;color:#0a0a0a;line-height:1.55">
      <p style="font-weight:700;font-size:18px">CipherCube</p>
      ${lines.map(l => `<p>${esc(l).replace(/\n/g, '<br>')}</p>`).join('')}
      ${action ? `<p><a href="${esc(action.url)}" style="display:inline-block;padding:12px 20px;background:#0a0a0a;color:#fff;border-radius:12px;text-decoration:none">${esc(action.label)}</a></p><p style="color:#6e6e73;font-size:13px">O copia este enlace:<br>${esc(action.url)}</p>` : ''}
    </div>`,
  });
  return { sent: true, link: action?.url };
}

/** web=true: el registro vino de la web comercial, así que el enlace vuelve ahí y no a la app. */
export function sendVerificationEmail(user, rawToken, web = false){
  const t = encodeURIComponent(rawToken);
  return send(user.email, 'Verifica tu cuenta de CipherCube',
    ['Confirma tu correo para terminar de activar tu cuenta.', 'Si no creaste esta cuenta, ignora este mensaje.'],
    { label: 'Verificar mi correo', url: web ? `${config.webUrl}/verificar/?t=${t}` : `${config.frontendUrl}/?verify=${t}` });
}

export function sendResetEmail(user, rawToken){
  return send(user.email, 'Recupera tu contraseña de CipherCube',
    ['Recibimos una solicitud para cambiar la contraseña de tu cuenta. El enlace sirve una vez y caduca en una hora.', 'Si no fuiste tú, ignora este mensaje: tu contraseña no cambia.', 'Esta contraseña es la de tu cuenta. No es la frase de tus cubos: esa no la tenemos y no se puede recuperar.'],
    { label: 'Elegir contraseña nueva', url: `${config.webUrl}/restablecer/?t=${encodeURIComponent(rawToken)}` });
}

export function sendOrderPaid(order){
  return send(order.email, `Pedido ${order.code} confirmado`,
    ['Recibimos tu pago. Gracias por tu compra.', `${order.qty} × Kit CipherCube Mini\nTotal: ${money(order.total_cents, order.currency)}`, 'Te escribiremos cuando salga el envío.']);
}
export function sendOrderShipped(order){
  return send(order.email, `Tu pedido ${order.code} va en camino`,
    [`Paquetería: ${order.carrier || 'por confirmar'}\nGuía: ${order.tracking || 'por confirmar'}`]);
}
