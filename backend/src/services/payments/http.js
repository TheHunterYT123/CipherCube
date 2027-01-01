'use strict';
/* Llamadas a los proveedores de pago: con tiempo límite y sin filtrar sus errores al cliente. */
export function httpErr(status, msg){ const e = new Error(msg); e.status = status; return e; }
export const toCents = v => (v == null ? null : Math.round(Number(v) * 100));

export async function callProvider(name, url, opts){
  let res;
  try{ res = await fetch(url, { ...opts, signal: AbortSignal.timeout(15000) }); }
  catch(e){ console.error(`[${name}] sin respuesta:`, e.message); throw publicErr(name); }
  const data = await res.json().catch(() => null);
  if (!res.ok){
    console.error(`[${name}] ${res.status} en ${new URL(url).pathname}:`, data?.message || data?.name || '');
    throw Object.assign(publicErr(name), { providerStatus: res.status });
  }
  return data;
}
const publicErr = name => Object.assign(new Error(`${name} no está respondiendo. No se hizo ningún cargo; inténtalo de nuevo.`), { status: 503, expose: true });
