'use strict';
/* =========================================================
   ADMIN ROUTES — API del panel de administración (/api/admin/*).
   Protegidas por requireAuth + requireAdmin: solo cuentas con is_admin=1.
   Solo mutan la tienda (pedidos, precio e inventario), y cada cambio queda en auditoría.
   ========================================================= */
import { Router } from 'express';
import { asyncHandler } from '../middleware/error.js';
import { requireAuth } from '../middleware/auth.js';
import { requireAdmin } from '../middleware/admin.js';
import * as admin from '../services/admin.service.js';
import { adminListOrders, adminUpdateOrder, getProduct, setProduct } from '../services/order.service.js';
import { parse, adminOrderSchema, adminProductSchema } from '../utils/validate.js';
import { logEvent } from '../services/audit.service.js';

const router = Router();

// Todo el panel exige sesión válida Y rol admin verificado en BD.
router.use(requireAuth, requireAdmin);

router.get('/overview', asyncHandler(async (req, res) => res.json(await admin.overview())));
router.get('/users', asyncHandler(async (req, res) => res.json(await admin.listUsers())));
router.get('/purchases', asyncHandler(async (req, res) => res.json(await admin.listPurchases())));
router.get('/attempts', asyncHandler(async (req, res) => res.json(await admin.listAttempts())));
router.get('/logs', asyncHandler(async (req, res) => res.json(await admin.listLogs())));
router.get('/stats', asyncHandler(async (req, res) => res.json(await admin.stats())));
router.get('/settings', asyncHandler(async (req, res) => res.json(await admin.settings())));

/* ---- Tienda ---- */
router.get('/orders', asyncHandler(async (req, res) => res.json({ orders: await adminListOrders(), product: await getProduct() })));
router.patch('/orders/:id', asyncHandler(async (req, res) => {
  const order = await adminUpdateOrder(req.params.id, parse(adminOrderSchema, req.body));
  await logEvent('admin_access', `Pedido ${order.code} → ${order.status}`, { severity: 'info', userId: req.admin.id, userEmail: req.admin.email, ip: req.ip });
  res.json({ order });
}));
router.patch('/product', asyncHandler(async (req, res) => {
  const data = parse(adminProductSchema, req.body);
  await setProduct(data);
  await logEvent('admin_access', `Kit: precio ${data.priceCents / 100} MXN, inventario ${data.stock}`, { severity: 'info', userId: req.admin.id, userEmail: req.admin.email, ip: req.ip });
  res.json({ product: await getProduct() });
}));

export default router;
