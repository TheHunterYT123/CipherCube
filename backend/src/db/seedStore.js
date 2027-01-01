'use strict';
/* =========================================================
   SEED STORE — crea el kit y los cupones si aún no existen. Nunca pisa el precio ni el
   inventario que ya se hayan cambiado desde el panel.
   ========================================================= */
import { query } from './pool.js';
import { config } from '../config.js';

export const KIT_SKU = 'kit-mini';

export async function seedStore(){
  await query(
    `INSERT INTO products (sku, name, price_cents, stock) VALUES (?, ?, ?, ?) ON CONFLICT (sku) DO NOTHING`,
    [KIT_SKU, 'Kit CipherCube Mini', config.store.kitPriceCents, config.store.kitStock]
  );
  for (const entry of config.store.coupons){
    const [code, percent, max] = entry.split(':');
    await query(
      `INSERT INTO coupons (code, percent, max_uses) VALUES (?, ?, ?) ON CONFLICT (code) DO NOTHING`,
      [code.toUpperCase(), parseInt(percent, 10), max ? parseInt(max, 10) : null]
    );
  }
}
