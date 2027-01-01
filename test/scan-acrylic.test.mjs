// Regresión del ACRÍLICO (reporte del usuario, 2026-12-30): el patrón impreso se lee
// en papel, pero con una placa transparente encima 32/32 bloques salían mal con la
// geometría PERFECTA y 0 % de reflejo reventado.
//
// Causa: la placa refleja el cuarto. Suma un velo de luz desigual (con la silueta del
// teléfono como zona sin velo), así que un mismo color vale distinto según la zona y
// ninguna calibración global sirve. Ver js/fieldcolor.js.
//
// Fixtures: diagnósticos REALES de la app v30 del MISMO cubo (contenido cifrado):
//   acrilico-v30.png     placa de acrílico sobre el papel (30-dic-2026)
//   cubo-fisico-v30.png  cubo físico (5-jul-2026). Sus huecos 1 y 3 no son esas caras:
//                        el 1 es la cara 5 repetida (el control de duplicados falló).
// La verdad (SHA-256 del payload) se obtuvo combinando ambos: 360 configuraciones de
// lectura, cada bloque validado por Reed-Solomon, sin una sola discrepancia.
//
// Ejecutar: node test/scan-acrylic.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
globalThis.window = globalThis;
globalThis.document = { createElement(){ return {}; }, head:{ appendChild(){} } };
const C = await import('../js/crypto.js');
const Q = await import('../js/cube3d.js');
const { decodePng, diagnosticFaces } = await import('./pnglite.mjs');
const sim = await import('./acrylic-sim.mjs');

let passed = 0, failed = 0;
let skipped = 0;
function test(name, fn){
  if (name.startsWith('REAL') && !fixtureOk){ console.log(`SKIP ${name} (falta el fixture real)`); skipped++; return; }
  try{ fn(); console.log(`OK   ${name}`); passed++; }
  catch(e){ console.error(`FAIL ${name}\n     ${e.message}`); failed++; }
}
// Las dos imágenes REALES no se suben al repositorio (muestran los colores del cubo
// de tu prueba). Sin ellas las pruebas marcadas REAL se saltan; el resto corre igual.
const fixtureOk = ['acrilico-v30.png', 'cubo-fisico-v30.png'].every(n => existsSync(new URL(`./fixtures/${n}`, import.meta.url)));
const load = n => diagnosticFaces(decodePng(readFileSync(new URL(`./fixtures/${n}`, import.meta.url))));
const sha = b => createHash('sha256').update(b).digest('hex');
const TRUTH = '7160854009edc52af6a280dfb9383ec0d55b34bbfc30fe66ee6b8a4ac688e362';
const acr = fixtureOk ? load('acrilico-v30.png') : null, jul = fixtureOk ? load('cubo-fisico-v30.png') : null;

test('REAL: el diagnóstico con acrílico pasa de 32/32 malos a ≤4 y señala solo las caras 2 y 3', () => {
  const r = Q.diagnoseCanonicalFaces(acr, C.TIERS);
  assert.equal(r.tier, 'mini');
  assert.ok(r.failedBlocks <= 4, `bloques malos: ${r.failedBlocks}`);
  // Contra la verdad: bloque 9 y 10, cara 2 (26 errores en 86 celdas); bloque 16, repartido
  // entre la 3 (3 errores en 22 celdas) y la 4 (3 en 86): la sucia es la franja de la 3.
  assert.deepEqual(r.perFaceFailed.map(n => n > 0), [false, true, true, false, false, false]);
});
test('REAL: sumando otra toma de esas dos caras, el cubo RECONSTRUYE idéntico a la verdad', () => {
  const r = Q.decodeCanonicalFaces(acr, C.TIERS, { phases: ['identity'], extras: { 1: [jul[1]], 3: [jul[3]] } });
  assert.equal(sha(r.payload), TRUTH);
});
test('REAL: también con todas las etiquetas de cara revueltas', () => {
  const ord = [3, 0, 5, 1, 2, 4], by = {}, extras = {};
  ord.forEach((f, slot) => { by[slot] = acr[f]; if (f === 1 || f === 3) extras[slot] = [jul[f]]; });
  assert.equal(sha(Q.decodeCanonicalFaces(by, C.TIERS, { extras }).payload), TRUTH);
});
test('REAL: comprobación por cara al capturar (con UNA toma se leen todas menos la 2, que pide otra)', () => {
  // Hasta v34 tampoco la 4: negro y azul con reflejo se leían como verde.
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(f => Q.checkCapturedFace([acr[f]], f, C.TIERS).ok), [true, false, true, true, true, true]);
  for (const f of [1, 3]) assert.equal(Q.checkCapturedFace([acr[f], jul[f]], f, C.TIERS).ok, true, `cara ${f + 1} con dos tomas`);
});
test('REAL: la misma cara se reconoce aunque cambie el velo; caras distintas, nunca', () => {
  for (const f of [1, 3, 4, 5]) assert.equal(Q.canonsLookSame(acr[f], jul[f]), true, `cara ${f + 1}`);
  assert.equal(Q.canonsLookSame(jul[0], jul[4]), true, 'el duplicado de julio no se detecta');
  for (let a = 0; a < 6; a++) for (let b = a + 1; b < 6; b++) assert.equal(Q.canonsLookSame(acr[a], acr[b]), false, `${a + 1} vs ${b + 1}`);
});

test('errores + borrones: corrige 2e+f ≤ paridad-2 y no valida basura', () => {
  const rnd = sim.makeRng(7), byte = () => (rnd() * 256) | 0;
  const pick = n => { const s = new Set(); while (s.size < n) s.add((rnd() * 40) | 0); return [...s]; };
  for (const parity of [8, 16]) for (let t = 0; t < 120; t++){
    const data = Uint8Array.from({ length: 40 - parity }, byte), f = 1 + (t % (parity - 2)), e = Math.floor((parity - 2 - f) / 2);
    const pos = pick(f + e), bad = C.rsEncodeBlock(data, parity); for (const p of pos) bad[p] ^= 1 + ((rnd() * 255) | 0);
    const r = C.rsDecodeBlockErrorsErasures(bad, 40 - parity, parity, pos.slice(0, f));
    assert.ok(r.success && r.data.every((v, i) => v === data[i]), `paridad ${parity} f=${f} e=${e}`);
  }
  let fake = 0; for (let t = 0; t < 1500; t++) if (C.rsDecodeBlockErrorsErasures(Uint8Array.from({ length: 40 }, byte), 32, 8, pick(1 + t % 6)).success) fake++;
  assert.ok(fake <= 1, `falsos positivos: ${fake}/1500`);
});

/* ---- Cadena completa con fotos sintéticas ---- */
function cubeOf(tier, parity = 8){
  const grid = C.TIERS[tier].grid, rnd = sim.makeRng(grid * 31 + parity);
  const payload = Uint8Array.from({ length: C.effectiveCapacityForGrid(grid, parity).usable }, () => (rnd() * 256) | 0);
  return { grid, payload, idx: C.payloadToColorIndices(C.rsEncodePayloadToRaw(payload, grid, parity)) };
}
function scan(cube, o, takes, swap = [0, 1, 2, 3, 4, 5]){
  const by = {}, extras = {};
  for (let f = 0; f < 6; f++) for (let t = 0; t < takes; t++){
    const r = sim.capture(Q, sim.photo(Q.faceSliceFromColorIndices(cube.idx, cube.grid, f), cube.grid, f, { ...o, seed: f + 1, take: t }, C));
    if (r.stage !== 'ok') continue;
    const s = swap[f]; if (by[s]) (extras[s] ??= []).push(r.canon); else by[s] = r.canon;
  }
  assert.equal(Object.keys(by).length, 6, `caras vistas: ${Object.keys(by).length}/6`);
  return Q.decodeCanonicalFaces(by, C.TIERS, { extras });
}
const reads = (cube, r) => assert.ok(r.payload.length === cube.payload.length && r.payload.every((v, i) => v === cube.payload[i]), 'payload distinto');
const mini = cubeOf('mini');
const REPORT = { exposure: 0.55, veil: 0.06, shade: 0.5 };
test('papel sin acrílico: una toma', () => reads(mini, scan(mini, {}, 1)));
test('papel con luz pobre: una toma (antes no detectaba)', () => reads(mini, scan(mini, { exposure: 0.12, noise: 3 }, 1)));
test('acrílico como en el reporte: hasta 3 tomas', () => reads(mini, scan(mini, REPORT, 3)));
test('cubo negro de borde grueso (14 %) con acrílico: una toma (antes no detectaba)', () => reads(mini, scan(mini, { veil: 0.05, bezel: 0.14 }, 1)));
test('Pro normal con las caras mal etiquetadas (antes no se recuperaba)', () => { const p = cubeOf('pro'); reads(p, scan(p, {}, 1, [1, 0, 2, 4, 3, 5])); });

test('parte Shamir: bien en papel; con velo, correcta o RECHAZADA, nunca corrupta', () => {
  const secret = new TextEncoder().encode('SHM1frase maestra de prueba');
  const s = C.splitSecret(secret, 5, 3)[1], idx = C.payloadToColorIndices(C.shareToPayload(s.index, s.bytes));
  const read = (o, takes) => { const by = {}, ex = {}; for (let f = 0; f < 6; f++) for (let t = 0; t < takes; t++){ const c = sim.capture(Q, sim.photo(Q.faceSliceFromColorIndices(idx, 12, f), 12, f, { ...o, seed: f + 3, take: t }, C)).canon; if (by[f]) (ex[f] ??= []).push(c); else by[f] = c; } return C.payloadToShare(Q.shareFacesToPayload(by, ex)); };
  const same = q => q.index === s.index && q.bytes.length === s.bytes.length && q.bytes.every((v, i) => v === s.bytes[i]);
  assert.ok(same(read({}, 1)), 'papel');
  for (const [o, t] of [[{ veil: 0.05 }, 1], [REPORT, 1], [REPORT, 3]]){
    let q = null; try{ q = read(o, t); } catch(e){ assert.ok(Array.isArray(e.badFaces), e.message); }
    assert.ok(q === null || same(q), `corrupta en silencio (${JSON.stringify(o)}, ${t} tomas)`);
  }
});

console.log(`\n${passed} pasaron, ${failed} fallaron, ${skipped} saltadas`);
if (failed) process.exit(1);
