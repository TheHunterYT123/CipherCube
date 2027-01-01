// DOS ZONAS de encuadre (cubo terminado, 31-dic-2026): la guía puesta sobre el borde
// negro grueso del cuerpo impreso en 3D, no solo sobre el marco impreso del sticker.
// Proporciones medidas en la foto del cubo real: sticker ≈ 0.66 de la cara exterior;
// puntos tipo dado (1 a 6) en una esquina del cuerpo.
//
// Ejecutar: node test/scan-body-frame.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { decodePng, diagnosticFaces } from './pnglite.mjs';
globalThis.window = globalThis;
globalThis.document = { createElement(){ return {}; }, head:{ appendChild(){} } };
const C = await import('../js/crypto.js');
const Q = await import('../js/cube3d.js');
const { photo, guide, SAMPLE, makeRng } = await import('./acrylic-sim.mjs');

let passed = 0, failed = 0;
function test(name, fn){
  try{ const note = fn(); console.log(`OK   ${name}${note ? ` — ${note}` : ''}`); passed++; }
  catch(e){ console.error(`FAIL ${name}\n     ${e.message}`); failed++; }
}
const BEZEL = 0.17;
function cube(tier, seed){
  const grid = C.TIERS[tier].grid, rnd = makeRng(seed), payload = new Uint8Array((({ numBlocks, k }) => numBlocks * k)(C.effectiveCapacityForGrid(grid, C.RS_PARITY)));
  for (let i = 0; i < payload.length; i++) payload[i] = (rnd() * 256) | 0;
  const idx = C.payloadToColorIndices(C.rsEncodePayloadToRaw(payload, grid), 6 * grid * grid);
  return { grid, payload, face: f => Q.faceSliceFromColorIndices(idx, grid, f) };
}
/** Pinta `n` puntos blancos en la esquina `corner` del cuerpo, como los del cubo real. */
function dots(data, n, corner, fill){
  const gs = (guide[1][0] - guide[0][0]) * fill, o = (SAMPLE - gs) / 2, R = gs * 0.011;
  for (const [u, v] of [[.87, .905], [.835, .87], [.905, .94], [.905, .87], [.835, .94], [.87, .87]].slice(0, n)){
    const x = corner & 1 ? 1 - u : u, y = corner & 2 ? 1 - v : v, cx = o + x * gs, cy = o + y * gs;
    for (let j = Math.floor(cy - R); j <= cy + R; j++) for (let i = Math.floor(cx - R); i <= cx + R; i++)
      if ((i - cx) ** 2 + (j - cy) ** 2 <= R * R && i >= 0 && j >= 0 && i < SAMPLE && j < SAMPLE) data.fill(235, (j * SAMPLE + i) * 4, (j * SAMPLE + i) * 4 + 3);
  }
  return data;
}
function scan(data){
  const det = Q.detectFromCenter(data, SAMPLE, SAMPLE, guide);
  return det.ok ? Q.straightenTile(data, SAMPLE, SAMPLE, det, guide) : { id: { ok: false } };
}

for (const tier of Object.keys(C.TIERS)) test(`guía en el borde exterior: las 6 caras reconstruyen el cubo (${tier})`, () => {
  const c = cube(tier, 41), canons = {};
  for (let f = 0; f < 6; f++){
    const r = scan(dots(photo(c.face(f), c.grid, f, { bezel: BEZEL, seed: f + 3 }, C), f + 1, 0, 1));
    assert.ok(r.id.ok, `cara ${f + 1} no reconocida`);
    assert.equal(r.id.faceIndex, f, 'identidad equivocada');
    canons[f] = r.canon;
  }
  assert.deepEqual(Buffer.from(Q.decodeCanonicalFaces(canons, C.TIERS).payload).subarray(0, c.payload.length), Buffer.from(c.payload));
});

test('los puntos 1-6, en cualquier esquina, no cambian la cara leída', () => {
  const c = cube('mini', 7);
  for (let n = 1; n <= 6; n++) for (let corner = 0; corner < 4; corner++){
    const f = (n + corner) % 6, r = scan(dots(photo(c.face(f), c.grid, f, { bezel: BEZEL, seed: n }, C), n, corner, 1));
    assert.ok(r.id.ok && r.id.faceIndex === f, `${n} puntos, esquina ${corner}`);
  }
});

test('pulso, giro, inclinación, acrílico y mesa clara u oscura: lee al menos 9 de cada 10', () => {
  const c = cube('mini', 19); let ok = 0, n = 0, wrong = 0;
  for (const fill of [0.9, 1, 1.12]) for (const rot of [-8, 0, 8, 90]) for (const table of [0.02, 0.7]) for (const veil of [0, 0.05]){
    const f = n % 6, r = scan(photo(c.face(f), c.grid, f, { bezel: BEZEL, fill, rot, table, veil, tilt: 8, dx: 0.03, dy: -0.03, seed: n + 1 }, C));
    n++; if (r.id.ok){ if (r.id.faceIndex === f && Q.checkCapturedFace([r.canon], f, C.TIERS).ok) ok++; if (r.id.faceIndex !== f) wrong++; }
  }
  assert.equal(wrong, 0, `identidades equivocadas: ${wrong}`);
  assert.ok(ok >= n * 0.9, `${ok}/${n}`);
  return `${ok}/${n}`;
});

test('zona original (papel y marco del sticker): lee todo lo que leía detectTile, sin más errores', () => {
  const c = cube('mini', 5); let n = 0, before = 0, now = 0, errBefore = 0, errNow = 0;
  const errors = (canon, f) => Q.sampleFaceCells(canon, c.grid).filter((v, i) => v !== c.face(f)[i]).length;
  for (const bezel of [0, 0.03]) for (const fill of [0.9, 1, 1.1]) for (const rot of [0, 5]) for (const table of [0.05, 0.9]){
    const f = n++ % 6, img = photo(c.face(f), c.grid, f, { bezel, fill, rot, table, seed: n }, C);
    const old = Q.detectTile(img, SAMPLE, SAMPLE, guide), a = old.ok ? Q.straightenTile(img, SAMPLE, SAMPLE, old, guide) : { id: { ok: false } }, b = scan(img);
    assert.ok(b.id.ok && b.id.faceIndex === f, `caso ${n}`); now++;
    if (a.id.ok && a.id.faceIndex === f){ before++; errBefore += errors(a.canon, f); errNow += errors(b.canon, f); }
  }
  assert.ok(errNow <= errBefore * 1.03 + 5, `errores de celda ${errBefore} → ${errNow}`);
  return `${before} → ${now} de ${n}`;
});

test('rápido: detectar, enderezar y demostrar una cara cabe de sobra en un segundo', () => {
  const c = cube('mini', 23), ms = [];
  for (let t = 0; t < 8; t++){
    const f = t % 6, img = photo(c.face(f), c.grid, f, { bezel: BEZEL, veil: 0.05, rot: t - 4, seed: t + 1 }, C), t0 = performance.now(), r = scan(img);
    assert.ok(Q.checkCapturedFace([r.canon], f, C.TIERS).ok, `cara ${f + 1} con una sola toma`);
    ms.push(performance.now() - t0);
  }
  ms.sort((x, y) => x - y);
  assert.ok(ms[4] < 100, `mediana ${ms[4].toFixed(0)} ms`); // un teléfono va varias veces más lento que esto
  return `mediana ${ms[4].toFixed(0)} ms`;
});

test('la sombra del canto del acrílico dentro de la banda blanca no se toma por el marco', () => {
  const c = cube('mini', 31), side = (guide[1][0] - guide[0][0]) * (1 - 2 * BEZEL), o = (SAMPLE - side) / 2;
  for (let f = 0; f < 6; f++){
    const img = photo(c.face(f), c.grid, f, { bezel: BEZEL, seed: f + 60 }, C);
    for (let y = 0; y < SAMPLE; y++) for (let x = 0; x < SAMPLE; x++){ // franja en sombra, arriba y a la izquierda
      const u = (x - o) / side, v = (y - o) / side;
      if (u > 0 && v > 0 && u < 1 && v < 1 && (u < 0.115 || v < 0.22)) for (let h = 0; h < 3; h++) img[(y * SAMPLE + x) * 4 + h] *= 0.72; // como la cara 1 del cubo real
    }
    const r = scan(img);
    assert.ok(r.id.ok && r.id.faceIndex === f, `cara ${f + 1}`);
    assert.ok(Q.checkCapturedFace([r.canon], f, C.TIERS).ok, `cara ${f + 1} no se lee`);
  }
});

// Diagnóstico REAL del cubo terminado (31-dic-2026). No se sube al repositorio.
const real = new URL('./fixtures/cubo-final-v34.png', import.meta.url);
if (!existsSync(real)) console.log('SKIP REAL: cubo terminado (falta el fixture real)');
else test('REAL: cubo terminado: 5 de 6 caras se demuestran con una sola toma y se señala la que falta', () => {
  const d = diagnosticFaces(decodePng(readFileSync(real)));
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(f => Q.checkCapturedFace([d[f]], f, C.TIERS).ok), [true, true, true, true, false, true]);
  assert.deepEqual(Q.diagnoseCanonicalFaces(d, C.TIERS).perFaceFailed, [0, 0, 0, 0, 1, 0]);
});

test('sin cubo (ruido y manchas) la búsqueda no inventa caras', () => {
  const rnd = makeRng(3);
  for (let t = 0; t < 40; t++){
    const d = new Uint8ClampedArray(SAMPLE * SAMPLE * 4), q = 8 + t * 3, m = Array.from({ length: 10000 }, () => rnd() * 255);
    for (let y = 0; y < SAMPLE; y++) for (let x = 0; x < SAMPLE; x++) d.fill(m[(((y / q) | 0) * 97 + ((x / q) | 0)) % 10000], (y * SAMPLE + x) * 4, (y * SAMPLE + x) * 4 + 3);
    assert.equal(Q.detectFromCenter(d, SAMPLE, SAMPLE, guide).ok, false);
  }
});

console.log(`\n${passed} OK, ${failed} fallidas`);
if (failed) process.exit(1);
