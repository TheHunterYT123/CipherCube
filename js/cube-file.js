'use strict';
/* =========================================================
   CUBE-FILE — el cubo como archivo: los mismos bytes que se imprimen en las seis
   caras (cifrados y con Reed-Solomon). Sin la frase no sirve de nada.
   ========================================================= */
import { TIERS, capacityBytesForGrid, rsDecodeRawToPayload, RS_PARITY, RS_PARITY_HIGH } from './crypto.js';

export function serializeCube(rawBytes, tier){
  return JSON.stringify({ app: 'CipherCube', version: 1, capacidad: tier, datos: btoa(String.fromCharCode(...rawBytes)) });
}

/** Texto del archivo → payload cifrado listo para descifrar. */
export function parseCubeFile(text){
  let file = null;
  try{ file = JSON.parse(text); } catch(_){ /* se trata abajo */ }
  const tier = file?.app === 'CipherCube' && TIERS[file.capacidad];
  if (!tier || typeof file.datos !== 'string') throw new Error('Ese no es un archivo de cubo CipherCube.');
  let raw;
  try{ raw = Uint8Array.from(atob(file.datos), c => c.charCodeAt(0)); }
  catch(_){ throw new Error('El archivo está dañado.'); }
  if (raw.length !== capacityBytesForGrid(tier.grid)) throw new Error('El archivo está incompleto o dañado.');
  // La paridad alta va primero: un bloque suyo también pasaría la normal (ver cube3d.js).
  const parities = file.capacidad === 'pro' ? [RS_PARITY_HIGH, RS_PARITY] : [RS_PARITY];
  let last;
  for (const parity of parities){
    try{ return rsDecodeRawToPayload(raw, tier.grid, parity).payload; } catch(e){ last = e; }
  }
  throw last;
}

export function downloadCubeFile(rawBytes, tier){
  const url = URL.createObjectURL(new Blob([serializeCube(rawBytes, tier)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `cubo-${new Date().toISOString().slice(0, 10)}.ciphercube` });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
