'use strict';
/* =========================================================
   VALIDATE — esquemas de entrada con zod + helper de validación.
   ========================================================= */
import { z } from 'zod';

export const registerSchema = z.object({
  email: z.string({ required_error: 'Escribe tu correo' }).trim().toLowerCase().email('Correo inválido').max(254),
  password: z.string({ required_error: 'Escribe una contraseña' }).min(8, 'La contraseña debe tener al menos 8 caracteres').max(200),
  displayName: z.string().trim().min(1).max(80).optional(),
});

export const loginSchema = z.object({
  email: z.string({ required_error: 'Escribe tu correo' }).trim().toLowerCase().email('Correo inválido').max(254),
  password: z.string({ required_error: 'Escribe tu contraseña' }).min(1, 'Escribe tu contraseña').max(200),
});

export const updateProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(8, 'La nueva contraseña debe tener al menos 8 caracteres').max(200),
});

export const checkoutSchema = z.object({
  plan: z.enum(['plus', 'boveda']),
  provider: z.enum(['stripe', 'paypal', 'mercadopago']),
  currency: z.enum(['usd', 'mxn']).optional().default('usd'),
});

export const forgotSchema = z.object({
  email: z.string({ required_error: 'Escribe tu correo' }).trim().toLowerCase().email('Correo inválido').max(254),
});
export const resetSchema = z.object({
  token: z.string().min(10, 'El enlace no es válido').max(200),
  password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres').max(200),
});

export const STATES = ['Aguascalientes', 'Baja California', 'Baja California Sur', 'Campeche', 'Chiapas', 'Chihuahua', 'Ciudad de México', 'Coahuila', 'Colima', 'Durango', 'Estado de México', 'Guanajuato', 'Guerrero', 'Hidalgo', 'Jalisco', 'Michoacán', 'Morelos', 'Nayarit', 'Nuevo León', 'Oaxaca', 'Puebla', 'Querétaro', 'Quintana Roo', 'San Luis Potosí', 'Sinaloa', 'Sonora', 'Tabasco', 'Tamaulipas', 'Tlaxcala', 'Veracruz', 'Yucatán', 'Zacatecas'];
const text = (label, max = 120) => z.string({ required_error: `Falta: ${label}` }).trim().min(1, `Falta: ${label}`).max(max, `${label}: demasiado largo`);
export const quoteSchema = z.object({
  qty: z.number().int().min(1).max(99),
  coupon: z.string().trim().toUpperCase().max(40).optional(),
});
export const orderSchema = quoteSchema.extend({
  email: z.string({ required_error: 'Escribe tu correo' }).trim().toLowerCase().email('Correo inválido').max(254),
  provider: z.enum(['mercadopago', 'paypal'], { errorMap: () => ({ message: 'Elige un método de pago' }) }),
  expectedTotalCents: z.number().int(),
  acceptTerms: z.literal(true, { errorMap: () => ({ message: 'Acepta los términos para continuar' }) }),
  shipping: z.object({
    name: text('nombre'), street: text('calle'), number: text('número', 30), neighborhood: text('colonia'), city: text('ciudad o municipio'),
    phone: z.string({ required_error: 'Falta: teléfono' }).transform(s => s.replace(/\D/g, '').replace(/^52(?=\d{10}$)/, '')).pipe(z.string().regex(/^\d{10}$/, 'El teléfono debe tener 10 dígitos')),
    zip: z.string({ required_error: 'Falta: código postal' }).trim().regex(/^\d{5}$/, 'El código postal tiene 5 dígitos'),
    state: z.enum(STATES, { errorMap: () => ({ message: 'Elige un estado' }) }),
    notes: z.string().trim().max(200).optional(),
  }),
});
export const adminOrderSchema = z.object({
  status: z.enum(['paid', 'preparing', 'shipped', 'delivered', 'cancelled', 'refunded']),
  carrier: z.string().trim().max(60).optional(),
  tracking: z.string().trim().max(80).optional(),
});
export const adminProductSchema = z.object({
  priceCents: z.number().int().min(100).max(100_000_00),
  stock: z.number().int().min(0).max(100_000),
});

/** Valida `data` contra un esquema; lanza un error 400 legible si falla. */
export function parse(schema, data){
  const result = schema.safeParse(data);
  if (!result.success){
    const msg = result.error.issues.map(i => i.message).join('. ');
    const err = new Error(msg || 'Datos inválidos');
    err.status = 400;
    throw err;
  }
  return result.data;
}
