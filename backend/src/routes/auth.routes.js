'use strict';
/* =========================================================
   AUTH ROUTES — registro, login, refresh, logout, sesión actual.
   Estrategia de tokens: access (JWT corto, en Authorization) +
   refresh (token opaco, devuelto al cliente y revocable en BD).
   ========================================================= */
import { Router } from 'express';
import { asyncHandler } from '../middleware/error.js';
import { requireAuth } from '../middleware/auth.js';
import { authLimiter } from '../middleware/rateLimit.js';
import { parse, registerSchema, loginSchema, forgotSchema, resetSchema } from '../utils/validate.js';
import { createUser, findByEmail, findById, publicView, recordLogin, markEmailVerified } from '../services/user.service.js';
import { logEvent } from '../services/audit.service.js';
import { createVerificationToken, consumeVerificationToken } from '../services/emailVerification.service.js';
import { sendVerificationEmail, sendResetEmail } from '../services/email.service.js';
import { createResetToken, resetPassword } from '../services/passwordReset.service.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import {
  signAccessToken, issueRefreshToken, consumeRefreshToken,
  revokeRefreshToken, effectivePlan,
  signTwoFactorChallenge, verifyTwoFactorChallenge,
} from '../services/token.service.js';
import { verifyToken as verifyTotp, consumeRecoveryCode } from '../services/totp.service.js';
import { config } from '../config.js';

const router = Router();

function sessionMeta(req){
  return { userAgent: (req.headers['user-agent'] || '').slice(0, 300), ip: req.ip };
}

/* La web comercial se identifica con esta cabecera. Para ella el refresh token viaja en una
   cookie httpOnly (el JavaScript de la página no puede leerlo) y nunca en el cuerpo. Como un
   sitio ajeno no puede enviar la cabecera sin permiso de CORS, también protege de CSRF. */
const isWeb = req => req.headers['x-cc-client'] === 'web';
const COOKIE = 'cc_refresh';
const cookieOpts = { httpOnly: true, secure: config.isProd, sameSite: 'lax', path: '/api/auth' };
const refreshFrom = req => (isWeb(req) ? req.cookies?.[COOKIE] : req.body?.refreshToken);

let _dummyHash = null; // iguala el tiempo de respuesta cuando el correo no existe
const dummyHash = async () => (_dummyHash ||= await hashPassword('no-existe'));

async function issueSession(req, user, res){
  const accessToken = signAccessToken(user);
  const { raw: refreshToken } = await issueRefreshToken(user.id, sessionMeta(req));
  const web = isWeb(req);
  if (web) res.cookie(COOKIE, refreshToken, { ...cookieOpts, maxAge: config.jwt.refreshTtlDays * 86400_000 });
  return {
    accessToken, ...(!web && { refreshToken }),
    accessTokenExpiresIn: config.jwt.accessTtl,
    user: { ...publicView(user), plan: effectivePlan(user) },
  };
}

// ---- Registro ----
router.post('/register', authLimiter, asyncHandler(async (req, res) => {
  const data = parse(registerSchema, req.body);
  const user = await createUser(data);
  await recordLogin(user.id);
  await logEvent('register', `Nuevo registro: ${user.email}`, { userId: user.id, userEmail: user.email, ip: req.ip });
  // Envía el correo de verificación (no bloquea el registro si el envío falla).
  try{
    const token = await createVerificationToken(user.id);
    await sendVerificationEmail(user, token, isWeb(req));
  } catch(e){ console.error('[register] No se pudo enviar verificación:', e.message); }
  const session = await issueSession(req, user, res);
  res.status(201).json(session);
}));

// ---- Login ----
router.post('/login', authLimiter, asyncHandler(async (req, res) => {
  const data = parse(loginSchema, req.body);
  const user = await findByEmail(data.email);
  // Mensaje genérico para no revelar si el correo existe.
  const invalid = async () => {
    await logEvent('login_failed', `Login fallido para ${data.email}`, { userEmail: data.email, ip: req.ip });
    return res.status(401).json({ error: 'Correo o contraseña incorrectos.' });
  };
  if (!user){ await verifyPassword(data.password, await dummyHash()); return invalid(); }
  const ok = await verifyPassword(data.password, user.password_hash);
  if (!ok) return invalid();
  // Si se exige verificación de correo, bloquea hasta que esté verificado.
  if (config.requireEmailVerification && !user.email_verified){
    return res.status(403).json({ error: 'Verifica tu correo antes de iniciar sesión. Revisa tu bandeja de entrada.', emailUnverified: true });
  }
  // Si la cuenta tiene 2FA, no emitimos sesión todavía: pedimos el código.
  if (user.totp_enabled){
    const challengeToken = signTwoFactorChallenge(user);
    return res.json({ twoFactorRequired: true, challengeToken });
  }
  await recordLogin(user.id);
  await logEvent('login', `Inicio de sesión: ${user.email}`, { userId: user.id, userEmail: user.email, ip: req.ip });
  const session = await issueSession(req, user, res);
  res.json(session);
}));

// ---- Segundo factor: completa el login tras la contraseña ----
router.post('/2fa', authLimiter, asyncHandler(async (req, res) => {
  const { challengeToken, code, recoveryCode } = req.body || {};
  if (!challengeToken) return res.status(401).json({ error: 'Falta el desafío de verificación.' });
  let payload;
  try{ payload = verifyTwoFactorChallenge(challengeToken); }
  catch(_){ return res.status(401).json({ error: 'El desafío expiró. Inicia sesión de nuevo.' }); }
  const user = await findById(payload.sub);
  if (!user || !user.totp_enabled) return res.status(401).json({ error: 'Sesión inválida.' });

  let ok = false;
  if (code) ok = verifyTotp(user.totp_secret, code);
  if (!ok && recoveryCode) ok = await consumeRecoveryCode(user.id, recoveryCode);
  if (!ok){
    await logEvent('login_failed', `2FA inválido para ${user.email}`, { userId: user.id, userEmail: user.email, ip: req.ip });
    return res.status(401).json({ error: 'Código de verificación incorrecto.' });
  }
  await recordLogin(user.id);
  await logEvent('login', `Inicio de sesión (2FA): ${user.email}`, { userId: user.id, userEmail: user.email, ip: req.ip });
  const session = await issueSession(req, user, res);
  res.json(session);
}));

// ---- Refrescar access token ----
router.post('/refresh', asyncHandler(async (req, res) => {
  const refreshToken = refreshFrom(req);
  if (!refreshToken) return res.status(401).json({ error: 'Falta el refresh token.' });
  const session = await consumeRefreshToken(refreshToken);
  if (!session) return res.status(401).json({ error: 'Sesión inválida o expirada. Inicia sesión de nuevo.' });
  const user = await findById(session.userId);
  if (!user) return res.status(401).json({ error: 'Cuenta no encontrada.' });
  res.json({
    accessToken: signAccessToken(user),
    accessTokenExpiresIn: config.jwt.accessTtl,
    user: { ...publicView(user), plan: effectivePlan(user) },
  });
}));

// ---- Logout (revoca el refresh token) ----
router.post('/logout', asyncHandler(async (req, res) => {
  const refreshToken = refreshFrom(req);
  if (refreshToken) await revokeRefreshToken(refreshToken);
  if (isWeb(req)) res.clearCookie(COOKIE, cookieOpts);
  res.json({ ok: true });
}));

// ---- Verificar correo (con el token del enlace) ----
router.post('/verify-email', asyncHandler(async (req, res) => {
  const token = req.body?.token;
  if (!token) return res.status(400).json({ error: 'Falta el token de verificación.' });
  const userId = await consumeVerificationToken(token);
  if (!userId) return res.status(400).json({ error: 'El enlace de verificación es inválido o ha caducado.' });
  await markEmailVerified(userId);
  const user = await findById(userId);
  await logEvent('register', `Correo verificado: ${user?.email}`, { userId, userEmail: user?.email, ip: req.ip });
  res.json({ ok: true });
}));

// ---- Reenviar el correo de verificación (requiere sesión) ----
router.post('/resend-verification', requireAuth, authLimiter, asyncHandler(async (req, res) => {
  const user = await findById(req.user.id);
  if (!user) return res.status(404).json({ error: 'Cuenta no encontrada.' });
  if (user.email_verified) return res.json({ ok: true, alreadyVerified: true });
  const token = await createVerificationToken(user.id);
  await sendVerificationEmail(user, token, isWeb(req));
  res.json({ ok: true });
}));

// ---- Recuperar contraseña: responde igual exista o no la cuenta ----
router.post('/forgot-password', authLimiter, asyncHandler(async (req, res) => {
  const { email } = parse(forgotSchema, req.body);
  res.json({ ok: true }); // antes de buscar: ni el tiempo de respuesta delata si existe
  try{
    const user = await findByEmail(email);
    if (!user) return;
    await sendResetEmail(user, await createResetToken(user.id));
    await logEvent('password_changed', `Recuperación solicitada: ${user.email}`, { userId: user.id, userEmail: user.email, ip: req.ip });
  } catch(e){ console.error('[forgot] No se pudo enviar:', e.message); }
}));

router.post('/reset-password', authLimiter, asyncHandler(async (req, res) => {
  const { token, password } = parse(resetSchema, req.body);
  const userId = await resetPassword(token, await hashPassword(password));
  if (!userId) return res.status(400).json({ error: 'El enlace ya se usó o caducó. Pide uno nuevo.' });
  await markEmailVerified(userId); // abrir el enlace prueba que el correo es suyo
  await logEvent('password_changed', 'Contraseña restablecida por correo', { severity: 'warn', userId, ip: req.ip });
  res.json({ ok: true });
}));

// ---- Sesión actual ----
router.get('/me', requireAuth, asyncHandler(async (req, res) => {
  const user = await findById(req.user.id);
  if (!user) return res.status(404).json({ error: 'Cuenta no encontrada.' });
  res.json({ user: { ...publicView(user), plan: effectivePlan(user) } });
}));

export default router;
