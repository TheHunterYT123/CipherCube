'use strict';
/* =========================================================
   PASSWORD RESET — enlaces de un solo uso para recuperar la contraseña.
   En la BD solo queda el hash del token. Caduca en 1 hora.
   ========================================================= */
import crypto, { randomUUID } from 'node:crypto';
import { query, tx } from '../db/pool.js';

const TTL_MS = 3600_000;
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

export async function createResetToken(userId){
  await query(`DELETE FROM password_reset_tokens WHERE user_id=?`, [userId]); // solo vale el último
  const raw = crypto.randomBytes(32).toString('hex');
  await query(`INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`,
    [randomUUID(), userId, sha256(raw), new Date(Date.now() + TTL_MS).toISOString()]);
  return raw;
}

/** Gasta el token, cambia la contraseña y cierra todas las sesiones. Devuelve el userId o null. */
export async function resetPassword(raw, newHash){
  return tx(async q => {
    const { rows } = await q(`SELECT id, user_id, expires_at FROM password_reset_tokens WHERE token_hash=? AND used_at IS NULL`, [sha256(raw)]);
    const tok = rows[0];
    if (!tok || new Date(tok.expires_at).getTime() < Date.now()) return null;
    const used = await q(`UPDATE password_reset_tokens SET used_at=CURRENT_TIMESTAMP WHERE id=? AND used_at IS NULL`, [tok.id]);
    if (used.rowCount !== 1) return null;
    await q(`UPDATE users SET password_hash=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`, [newHash, tok.user_id]);
    await q(`UPDATE refresh_sessions SET revoked_at=CURRENT_TIMESTAMP WHERE user_id=? AND revoked_at IS NULL`, [tok.user_id]);
    return tok.user_id;
  });
}
