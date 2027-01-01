'use strict';
/* =========================================================
   WEBHOOKS — notificaciones servidor-a-servidor de los proveedores.
   Se montan ANTES de express.json() porque Stripe necesita el cuerpo crudo
   para verificar la firma. La concesión de plan ocurre aquí (fuente de verdad).
   ========================================================= */
import { Router } from 'express';
import express from 'express';
import { asyncHandler } from '../middleware/error.js';
import * as stripe from '../services/payments/stripe.js';
import * as mercadopago from '../services/payments/mercadopago.js';
import * as paypal from '../services/payments/paypal.js';
import { applyGrant } from '../services/payments/grant.js';
import { settle } from '../services/order.service.js';

const router = Router();

// ---- Stripe (requiere cuerpo crudo para la firma) ----
router.post('/stripe', express.raw({ type: 'application/json' }), asyncHandler(async (req, res) => {
  const signature = req.headers['stripe-signature'];
  let event;
  try{
    event = stripe.constructEvent(req.body, signature);
  } catch(err){
    return res.status(400).json({ error: `Firma de webhook inválida: ${err.message}` });
  }
  const grant = stripe.extractGrant(event);
  if (grant) await applyGrant('stripe', grant);
  res.json({ received: true });
}));

// ---- MercadoPago (notificación por payment id) ----
router.post('/mercadopago', express.json(), asyncHandler(async (req, res) => {
  if (!mercadopago.webhookIsGenuine(req)) return res.status(401).json({ error: 'Firma inválida.' });
  // MP avisa con ?type=payment&data.id=... o en el cuerpo { type, data:{id} }.
  const type = req.query.type || req.query.topic || req.body?.type;
  const paymentId = req.query['data.id'] || req.body?.data?.id || req.query.id;
  if (type === 'payment' && paymentId){
    const kit = await mercadopago.fetchKitPayment(paymentId);
    if (kit) await settle('mercadopago', kit);
    else {
      const grant = await mercadopago.fetchPaymentGrant(paymentId);
      if (grant) await applyGrant('mercadopago', grant);
    }
  }
  // Si algo falla arriba se responde 5xx A PROPÓSITO: MP reintenta y el pago no se pierde.
  res.sendStatus(200);
}));

// ---- PayPal (red de seguridad: cobra aunque el cliente cierre la página tras aprobar) ----
router.post('/paypal', express.json(), asyncHandler(async (req, res) => {
  if (!(await paypal.webhookIsGenuine(req.headers, req.body))) return res.status(401).json({ error: 'Firma inválida.' });
  const r = req.body?.resource || {};
  const id = req.body?.event_type === 'CHECKOUT.ORDER.APPROVED' ? r.id : r.supplementary_data?.related_ids?.order_id;
  // Del aviso solo se usa el número de orden; importe y estado se le preguntan a PayPal.
  if (id){
    const state = await paypal.settleKitOrder(id);
    if (!String(state.orderId).includes('|')) await settle('paypal', state);
    else { const grant = await paypal.captureOrder(id); if (grant) await applyGrant('paypal', grant); }
  }
  res.sendStatus(200);
}));

export default router;
