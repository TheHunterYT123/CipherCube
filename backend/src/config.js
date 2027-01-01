'use strict';
/* =========================================================
   CONFIG — carga y valida variables de entorno.
   Falla rápido en producción si falta algo crítico.
   ========================================================= */
import dotenv from 'dotenv';
dotenv.config();

const isProd = process.env.NODE_ENV === 'production';

function req(name, fallback){
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === ''){
    if (isProd) throw new Error(`Falta la variable de entorno obligatoria: ${name}`);
    return fallback;
  }
  return v;
}

/** Secreto de firma: en producción debe definirse a mano, ser largo y no ser el de ejemplo. */
function secret(name, devValue){
  const v = process.env[name];
  if (!isProd) return v || devValue;
  if (!v || v.length < 32 || /cambia_esto|change_me/.test(v)) throw new Error(`${name} debe ser un valor propio, aleatorio y de al menos 32 caracteres.`);
  return v;
}

function list(name, fallback){
  return (process.env[name] ?? fallback).split(',').map(s => s.trim()).filter(Boolean);
}

export const config = {
  isProd,
  port: parseInt(req('PORT', '4000'), 10),
  // Web comercial (tienda y cuenta). La app sigue siendo FRONTEND_URL.
  webUrl: req('WEB_URL', isProd ? undefined : 'http://localhost:4321'),
  corsOrigins: [...new Set([...list('CORS_ORIGINS', 'http://localhost:8643'), process.env.WEB_URL || (isProd ? '' : 'http://localhost:4321')].filter(Boolean))],
  frontendUrl: req('FRONTEND_URL', isProd ? undefined : 'http://localhost:8643'),
  publicBackendUrl: req('PUBLIC_BACKEND_URL', isProd ? undefined : 'http://localhost:4000'),

  // Correos que pasan a administrador al VERIFICAR su correo (en minúsculas).
  // El acceso al panel se valida SIEMPRE contra users.is_admin en la BD.
  adminEmails: list('ADMIN_EMAILS', '').map(s => s.toLowerCase()),

  db: {
    connectionString: process.env.DATABASE_URL || undefined,
    host: process.env.PGHOST,
    port: process.env.PGPORT ? parseInt(process.env.PGPORT, 10) : undefined,
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    database: process.env.PGDATABASE,
    ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false,
  },

  jwt: {
    accessSecret: secret('JWT_ACCESS_SECRET', 'dev_access_secret_change_me'),
    refreshSecret: secret('JWT_REFRESH_SECRET', 'dev_refresh_secret_change_me'),
    accessTtl: parseInt(req('ACCESS_TOKEN_TTL', '900'), 10),          // segundos
    refreshTtlDays: parseInt(req('REFRESH_TOKEN_TTL_DAYS', '30'), 10),
  },

  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY || '',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
    prices: { plus: process.env.STRIPE_PRICE_PLUS || '', boveda: process.env.STRIPE_PRICE_BOVEDA || '' },
  },
  paypal: {
    clientId: process.env.PAYPAL_CLIENT_ID || '',
    clientSecret: process.env.PAYPAL_CLIENT_SECRET || '',
    env: process.env.PAYPAL_ENV || 'sandbox',
    webhookId: process.env.PAYPAL_WEBHOOK_ID || '',
    apiBase: process.env.PAYPAL_API_BASE || (process.env.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com'),
  },
  mercadopago: {
    accessToken: process.env.MERCADOPAGO_ACCESS_TOKEN || '',
    webhookSecret: process.env.MERCADOPAGO_WEBHOOK_SECRET || '',
    apiBase: process.env.MERCADOPAGO_API_BASE || 'https://api.mercadopago.com',
  },

  prices: {
    usd: { plus: process.env.PRICE_PLUS_USD || '4.99', boveda: process.env.PRICE_BOVEDA_USD || '9.99' },
    mxn: { plus: process.env.PRICE_PLUS_MXN || '99', boveda: process.env.PRICE_BOVEDA_MXN || '199' },
  },

  /* Tienda. El kit se crea en la base de datos la primera vez con estos valores; después
     mandan los del panel. Dinero SIEMPRE en centavos enteros. */
  store: {
    open: process.env.STORE_OPEN === 'true',
    kitPriceCents: Math.round(parseFloat(process.env.KIT_PRICE_MXN || '1500') * 100),
    kitStock: parseInt(process.env.KIT_STOCK || '0', 10),
    shippingCents: Math.round(parseFloat(process.env.SHIPPING_MXN || '0') * 100),
    maxQty: parseInt(process.env.KIT_MAX_QTY || '5', 10),
    // Cupones iniciales: CODIGO:porcentaje[:usos máximos], separados por comas.
    coupons: list('COUPONS', ''),
  },

  // Correo saliente (verificación de cuenta). Si no hay SMTP, en desarrollo el
  // enlace se imprime en consola; en producción el envío fallará (queda en log).
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT, 10) : 587,
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'CipherCube <no-reply@ciphercube.app>',
  },
  // Si es true, el login exige correo verificado.
  requireEmailVerification: process.env.REQUIRE_EMAIL_VERIFICATION === 'true',
};

/** ¿Hay un servidor SMTP configurado para enviar correos de verdad? */
export function smtpConfigured(){
  return !!(config.smtp.host && config.smtp.user && config.smtp.pass);
}

const real = v => !!v && !/xxx/.test(v); // los valores de ejemplo no cuentan

/** ¿Está configurado un proveedor de pago concreto? Sirve para no exponer
 * métodos de pago a medio configurar en el frontend. */
export function providerConfigured(name){
  if (name === 'stripe') return real(config.stripe.secretKey);
  if (name === 'paypal') return real(config.paypal.clientId) && real(config.paypal.clientSecret);
  if (name === 'mercadopago') return real(config.mercadopago.accessToken);
  return false;
}
