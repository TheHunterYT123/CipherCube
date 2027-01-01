// Cualquier ORIENTACIÓN del cubo y cierre de la lectura SIN ciclos (reporte del usuario,
// 31-dic-2026, escáner v35). El reflejo del acrílico está quieto respecto al teléfono, así
// que al girar el cubo cae sobre otra parte de la cara. Dos fallos salían de ahí:
//  1) la identidad se releía con un negro de referencia tomado solo de tres lados: según
//     el giro rechazaba la cara o la confundía con otra;
//  2) los bloques repartidos entre dos caras (primera y última filas) no se comprueban al
//     capturar; al final fallaban, se borraba la cara y se aceptaba otra con el mismo defecto.
//
// Ejecutar: node test/scan-orientation.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
globalThis.window = globalThis;
globalThis.document = { createElement(){ return {}; }, head:{ appendChild(){} } };
const C = await import('../js/crypto.js');
const Q = await import('../js/cube3d.js');
const { photo, guide, SAMPLE, makeRng } = await import('./acrylic-sim.mjs');
const { decodePng, diagnosticFaces } = await import('./pnglite.mjs');

let passed = 0, failed = 0;
function test(name, fn){
  try{ const note = fn(); console.log(`OK   ${name}${note ? ` — ${note}` : ''}`); passed++; }
  catch(e){ console.error(`FAIL ${name}\n     ${e.message}`); failed++; }
}
const GRID = C.TIERS.mini.grid, BEZEL = 0.17;
function cube(seed){
  const rnd = makeRng(seed), payload = Uint8Array.from({ length: C.effectiveCapacityForGrid(GRID).usable }, () => rnd() * 256);
  const idx = C.payloadToColorIndices(C.rsEncodePayloadToRaw(payload, GRID));
  return { payload, face: f => Q.faceSliceFromColorIndices(idx, GRID, f) };
}
const lin = s => { s /= 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const srgb = v => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(Math.min(1, v), 1 / 2.4) - 0.055);
/** Reflejo FIJO en la imagen, como el medido en el cubo real: una franja arriba y otra a
 * la derecha, de borde casi recto, que convierten el negro en gris medio. */
function reflect(img, power = 0.22){
  const side = (guide[1][0] - guide[0][0]) * (1 - 2 * BEZEL), o = (SAMPLE - side) / 2;
  const edge = (v, at) => 1 / (1 + Math.exp((v - at) * 90));
  for (let y = 0; y < SAMPLE; y++) for (let x = 0; x < SAMPLE; x++){
    const u = (x - o) / side, v = (y - o) / side; if (u < 0 || v < 0 || u > 1 || v > 1) continue;
    const add = power * Math.max(edge(v, 0.235), edge(1 - u, 0.27)); if (add < 0.002) continue;
    for (let h = 0; h < 3; h++){ const i = (y * SAMPLE + x) * 4 + h; img[i] = srgb(lin(img[i]) + add); }
  }
  return img;
}
function scan(img){
  const det = Q.detectFromCenter(img, SAMPLE, SAMPLE, guide);
  return det.ok ? Q.straightenTile(img, SAMPLE, SAMPLE, det, guide) : { id: { ok: false } };
}
const shot = (c, f, rot, seed) => scan(reflect(photo(c.face(f), GRID, f, { bezel: BEZEL, rot, tilt: 5, seed }, C)));

for (const rot of [0, 90, 180, 270]) test(`girada ${rot}°: las 6 caras se identifican y se leen con una sola toma`, () => {
  const c = cube(3);
  for (let f = 0; f < 6; f++){
    const r = shot(c, f, rot, f + 1);
    assert.ok(r.id.ok, `cara ${f + 1} no reconocida`);
    assert.equal(r.id.faceIndex, f, `cara ${f + 1} confundida`);
    assert.ok(Q.checkCapturedFace([r.canon], f, C.TIERS).ok, `cara ${f + 1} no se lee`);
  }
});

test('cualquier ángulo intermedio', () => {
  const c = cube(4); let n = 0;
  for (let rot = 15; rot < 360; rot += 30){ const f = n++ % 6, r = shot(c, f, rot, n); assert.ok(r.id.ok && r.id.faceIndex === f, `${rot}°`); assert.ok(Q.checkCapturedFace([r.canon], f, C.TIERS).ok, `${rot}° no se lee`); }
});

test('las 6 caras, cada una en un giro distinto, cierran el cubo a la primera', () => {
  const c = cube(5), turns = [90, 0, 270, 180, 45, 200], canons = {};
  for (let f = 0; f < 6; f++){ const r = shot(c, f, turns[f], f + 20); assert.ok(Q.checkCapturedFace([r.canon], r.id.faceIndex, C.TIERS).ok, `cara ${f + 1}`); canons[f] = r.canon; }
  assert.deepEqual(Buffer.from(Q.joinProvenFaces(canons, C.TIERS).payload), Buffer.from(c.payload));
});

test('una cara ya demostrada no vuelve a fallar, y repetir la misma toma mala no tapa a la buena', () => {
  const c = cube(6), canons = {}, extras = {};
  for (let f = 0; f < 6; f++) canons[f] = shot(c, f, 0, f + 40).canon;
  for (let f = 0; f < 6; f++) assert.ok(Q.checkCapturedFace([canons[f]], f, C.TIERS).ok);
  // Mancha que borra la primera fila de la cara 3: solo toca un bloque compartido.
  const bad = { size: 600, data: canons[2].data.slice(), turn: 0 };
  for (let y = 120; y < 135; y++) for (let x = 120; x < 480; x++) bad.data.fill(150, (y * 600 + x) * 4, (y * 600 + x) * 4 + 3);
  const again = () => ({ size: 600, data: bad.data.slice(), turn: 0 });
  assert.ok(Q.checkCapturedFace([bad], 2, C.TIERS).ok, 'los bloques internos siguen bien: se acepta');
  const set = { ...canons, 2: bad };
  let err = null; try{ Q.joinProvenFaces(set, C.TIERS); } catch(e){ err = e; }
  assert.ok(err, 'el bloque compartido no se puede inventar');
  assert.deepEqual(err.faces, [2], 'señala exactamente la cara dañada');
  // Cuatro tomas malas iguales y una buena con el cubo girado: se completa.
  extras[2] = [again(), again(), again(), shot(c, 2, 180, 77).canon];
  assert.deepEqual(Buffer.from(Q.joinProvenFaces(set, C.TIERS, extras).payload), Buffer.from(c.payload));
});

test('reintento de una cara: solo prueba lo que falta, barato y sin inventar', () => {
  const c = cube(8), canons = {};
  for (let f = 0; f < 6; f++){ canons[f] = shot(c, f, 0, f + 60).canon; assert.ok(Q.checkCapturedFace([canons[f]], f, C.TIERS).ok); }
  const clean = canons[2], bad = { size: 600, data: clean.data.slice(), turn: 0 };
  for (let y = 120; y < 135; y++) for (let x = 120; x < 480; x++) bad.data.fill(150, (y * 600 + x) * 4, (y * 600 + x) * 4 + 3);
  let err = null; try{ Q.joinProvenFaces({ ...canons, 2: bad }, C.TIERS); } catch(e){ err = e; }
  assert.ok(err && err.retry, 'debe poder continuar');
  const other = err.retry(4, canons[4]);
  assert.ok(!other.payload && !other.touched, 'una cara ajena no cuenta');
  const ms = [];
  for (let i = 0; i < 5; i++){ const t = performance.now(), r = err.retry(2, { size: 600, data: bad.data.slice(), turn: 0 }); ms.push(performance.now() - t); assert.ok(!r.payload && r.faces.includes(2), 'la misma toma mala no resuelve'); }
  ms.sort((x, y) => x - y);
  assert.ok(ms[2] < 80, `cada reintento ${ms[2].toFixed(0)} ms`);
  const done = err.retry(2, shot(c, 2, 180, 91).canon);
  assert.ok(done.payload, 'una toma limpia lo completa');
  assert.deepEqual(Buffer.from(done.payload), Buffer.from(c.payload));
  return `mediana ${ms[2].toFixed(0)} ms`;
});

// Diagnósticos REALES del cubo terminado (no se suben al repositorio).
const load = n => { const u = new URL(`./fixtures/${n}`, import.meta.url); return existsSync(u) ? diagnosticFaces(decodePng(readFileSync(u))) : null; };
const a = load('cubo-final-v34.png'), b = load('cubo-final-v35.png');
if (!a || !b) console.log('SKIP REAL: cubo terminado (faltan los fixtures reales)');
else {
  test('REAL v35: las 6 caras se demuestran con una toma; solo queda un bloque compartido de la cara 2', () => {
    for (let f = 0; f < 6; f++) assert.ok(Q.checkCapturedFace([b[f]], f, C.TIERS).ok, `cara ${f + 1}`);
    let err = null; try{ Q.joinProvenFaces(b, C.TIERS); } catch(e){ err = e; }
    assert.ok(!err || err.faces.every(f => f === 1), `caras ${err && err.faces}`);
  });
  test('REAL: con UNA toma más de esa cara el cubo se reconstruye, igual que con las del día anterior', () => {
    const one = Q.joinProvenFaces(b, C.TIERS, { 1: [a[1]] }).payload;
    for (let f = 0; f < 6; f++) Q.checkCapturedFace([a[f]], f, C.TIERS);
    assert.deepEqual(Buffer.from(one), Buffer.from(Q.joinProvenFaces(a, C.TIERS).payload));
  });
}

console.log(`\n${passed} OK, ${failed} fallidas`);
if (failed) process.exit(1);
