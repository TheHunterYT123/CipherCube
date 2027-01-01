'use strict';
/* =========================================================
   STORE ROUTES — tienda del kit físico (/api/store/*).
   Se puede comprar sin cuenta; con sesión, el pedido queda en el historial.
   ========================================================= */
import { Router } from 'express';
import { asyncHandler } from '../middleware/error.js';
import { requireAuth } from '../middleware/auth.js';
import { orderLimiter } from '../middleware/rateLimit.js';
import { parse, quoteSchema, orderSchema } from '../utils/validate.js';
import { findById } from '../services/user.service.js';
import { storefront, quote, createOrder, orderFor, orderView, ordersOf, confirm, retryPayment } from '../services/order.service.js';

const router = Router();

/** Sesión opcional: si el token está vencido responde 401 para que el cliente lo renueve. */
function maybeUser(req, res, next){
  return req.headers.authorization ? requireAuth(req, res, next) : next();
}
const access = req => ({ key: req.headers['x-order-key'], userId: req.user?.id });

router.get('/', asyncHandler(async (req, res) => res.json(await storefront())));
router.post('/quote', asyncHandler(async (req, res) => res.json(await quote(parse(quoteSchema, req.body)))));

router.get('/orders', requireAuth, asyncHandler(async (req, res) => {
  const user = await findById(req.user.id);
  if (!user) return res.status(404).json({ error: 'Cuenta no encontrada.' });
  res.json({ orders: await ordersOf(user) });
}));
router.post('/orders', maybeUser, orderLimiter, asyncHandler(async (req, res) => {
  res.status(201).json(await createOrder(parse(orderSchema, req.body), req.user?.id));
}));
router.get('/orders/:id', maybeUser, asyncHandler(async (req, res) => res.json({ order: orderView(await orderFor(req.params.id, access(req))) })));
router.post('/orders/:id/confirm', maybeUser, asyncHandler(async (req, res) => {
  const order = await orderFor(req.params.id, access(req));
  res.json({ order: orderView(await confirm(order, req.body?.paymentId)) });
}));
router.post('/orders/:id/pay', orderLimiter, asyncHandler(async (req, res) => {
  const order = await orderFor(req.params.id, { key: req.headers['x-order-key'] });
  const provider = req.body?.provider === 'paypal' ? 'paypal' : 'mercadopago';
  res.json({ url: await retryPayment(order, req.headers['x-order-key'], provider) });
}));

export default router;
