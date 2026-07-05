// Regresión del CUBO FÍSICO imperfecto (reporte del usuario 2026-07-04): las caras
// pegadas al cubo quedan con el margen blanco de corte DESIGUAL alrededor del marco
// y, fuera de la cara, se ven las otras caras del cubo (fondo de colores, sin
// blanco). Medido antes del arreglo: margen 2%/8% → NO detecta; 0%/6% → detecta la
// CARA EQUIVOCADA; margen parejo 3% → detecta pero la canónica sale corrida (id
// ilegible), porque el afinado confundía fondo-oscuro→margen-blanco con
// marco→banda y anclaba en el borde del corte.
//
// Arreglos que cubre este test:
//  1) detectTile busca también CORRIMIENTOS (±4%, ±8%) además de escalas, y
//     devuelve el cuadro real encontrado (det.corners).
//  2) refineTileCorners con {trustCorners:true} acota la transición marco→banda a
//     una ventana alrededor de su posición esperada: la transición falsa
//     fondo→margen-de-corte (siempre más temprana) se descarta.
//
// Ejecutar: node test/scan-cube-margins.test.mjs
import assert from 'node:assert/strict';
globalThis.window = globalThis;
globalThis.document = { createElement(){ return {}; }, head:{ appendChild(){} } };

const crypto_ = await import('../js/crypto.js');
const cube = await import('../js/cube3d.js');
const { PALETTE, TIERS, MAGIC, buildPayload, rsEncodePayloadToRaw, payloadToColorIndices, computeHomography, applyHomography } = crypto_;
const {
  detectTile, refineTileCorners, warpToCanonical, readCanonicalFaceId,
  canonsLookSame, decodeCanonicalFaces, faceSliceFromColorIndices, FACE_COUNT,
} = cube;

let passed = 0, failed = 0;
async function test(name, fn){
  try{ await fn(); console.log(`OK   ${name}`); passed++; }
  catch(e){ console.error(`FAIL ${name}\n     ${e.message}`); failed++; }
}

// --- Geometría de baldosa (copiada de cube3d.js; no exportada) ---
const F = 0.07, B = 0.10, G = 0.03, DI = F + B + G, FINDER = 0.075;
const FINDER_CENTERS = [[F + B / 2, F + B / 2], [1 - F - B / 2, F + B / 2], [1 - F - B / 2, 1 - F - B / 2], [F + B / 2, 1 - F - B / 2]];
const CANONICAL_DARK = [true, true, false, true];
const ID_BIT_X = [0.42, 0.50, 0.58], ID_BIT_Y = F + B / 2;
const BLACK = [10, 10, 10], WHITE = [255, 255, 255];
const hexToRgb = h => { const v = h.replace('#', ''); return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)]; };
function makeRng(seed){ let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

function tileColorAt(nx, ny, cells, grid, faceIndex){
  if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
  if (nx < F || nx > 1 - F || ny < F || ny > 1 - F) return BLACK;
  for (let i = 0; i < 4; i++){ if (!CANONICAL_DARK[i]) continue; const [cx, cy] = FINDER_CENTERS[i]; if (Math.abs(nx - cx) < FINDER / 2 && Math.abs(ny - cy) < FINDER / 2) return BLACK; }
  for (let b = 0; b < 3; b++){ const bit = (faceIndex >> (2 - b)) & 1; if (!bit) continue; const s = FINDER * 0.7 / 2; if (Math.abs(nx - ID_BIT_X[b]) < s && Math.abs(ny - ID_BIT_Y) < s) return BLACK; }
  if (nx >= DI && nx <= 1 - DI && ny >= DI && ny <= 1 - DI){ const span = 1 - 2 * DI, cellN = span / grid; const c = Math.min(grid - 1, ((nx - DI) / cellN) | 0); const r = Math.min(grid - 1, ((ny - DI) / cellN) | 0); return hexToRgb(PALETTE[cells[r * grid + c]]); }
  return WHITE;
}

const SAMPLE = 720, INSET = 0.09;
const guide = (() => { const m = Math.round(SAMPLE * INSET), e = SAMPLE - m; return [[m, m], [e, m], [e, e], [m, e]]; })();

/** Foto de una cara del CUBO FÍSICO: baldosa impresa + margen blanco de corte
 * DESIGUAL (margins [izq,der,arriba,abajo] en fracción del lado de la cara),
 * rodeada de las otras caras del cubo (fondo de colores atenuados). */
function makeCubePhoto(cells, grid, faceIndex, { margins = [0, 0, 0, 0], lumaScale = 1, bgMode = 'cubo', fillScale = 1.0, rotDeg = 0, seed = 3 } = {}){
  const rg = makeRng(seed);
  const data = new Uint8ClampedArray(SAMPLE * SAMPLE * 4);
  for (let y = 0; y < SAMPLE; y++) for (let x = 0; x < SAMPLE; x++){
    const i = (y * SAMPLE + x) * 4;
    let c;
    if (bgMode === 'cubo'){ const p = hexToRgb(PALETTE[(rg() * 8) | 0]); c = [p[0] * 0.8, p[1] * 0.8, p[2] * 0.8]; }
    else if (bgMode === 'oscuro') c = [38, 36, 40];
    else c = [225, 222, 218];
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
  }
  const [ml, mr, mt, mb] = margins;
  const gs = guide[1][0] - guide[0][0];
  const cx = (guide[0][0] + guide[2][0]) / 2, cy = (guide[0][1] + guide[2][1]) / 2;
  const phys = gs * fillScale;
  const th = rotDeg * Math.PI / 180, cos = Math.cos(th), sin = Math.sin(th);
  const rot = (x, y) => [cx + x * cos - y * sin, cy + x * sin + y * cos];
  const half = phys / 2;
  const corners = [rot(-half, -half), rot(half, -half), rot(half, half), rot(-half, half)];
  const H = computeHomography(corners, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c[0])))), x1 = Math.min(SAMPLE - 1, Math.ceil(Math.max(...corners.map(c => c[0]))));
  const y0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c[1])))), y1 = Math.min(SAMPLE - 1, Math.ceil(Math.max(...corners.map(c => c[1]))));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++){
    const [u, v] = applyHomography(H, x, y);
    if (u < 0 || u > 1 || v < 0 || v > 1) continue;
    const nx = (u - ml) / (1 - ml - mr), ny = (v - mt) / (1 - mt - mb);
    const c = (nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1) ? tileColorAt(nx, ny, cells, grid, faceIndex) : WHITE;
    const i = (y * SAMPLE + x) * 4;
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2];
  }
  for (let y = 0; y < SAMPLE; y++) for (let x = 0; x < SAMPLE; x++){
    const i = (y * SAMPLE + x) * 4;
    for (let ch = 0; ch < 3; ch++){
      data[i + ch] = Math.max(0, Math.min(255, data[i + ch] * lumaScale + (rg() - 0.5) * 8));
    }
  }
  return data;
}

/** Cadena de captura real: detect → refine(confiado) → warp → releer identidad. */
function captureChain(data){
  const det = detectTile(data, SAMPLE, SAMPLE, guide);
  if (!det.ok) return { det };
  const corners = refineTileCorners(data, SAMPLE, SAMPLE, det.corners || guide, det.rotation, { trustCorners: !!det.corners });
  const canon = warpToCanonical(data, SAMPLE, SAMPLE, corners, det.rotation);
  return { det, canon, id: readCanonicalFaceId(canon) };
}

const grid = 24;
const rng = makeRng(11);
const someCells = Array.from({ length: grid * grid }, () => (rng() * 8) | 0);

await test('margen de corte parejo 3% + fondo de cubo: detecta y la identidad relee bien', () => {
  const r = captureChain(makeCubePhoto(someCells, grid, 2, { margins: [0.03, 0.03, 0.03, 0.03] }));
  assert.equal(r.det.ok, true, 'no detectó');
  assert.equal(r.id.ok && r.id.faceIndex, 2, 'identidad mal releída');
});

await test('margen DESIGUAL 2%/8% (antes: NO detectaba)', () => {
  const r = captureChain(makeCubePhoto(someCells, grid, 2, { margins: [0.02, 0.08, 0.05, 0.01] }));
  assert.equal(r.det.ok, true, 'no detectó');
  assert.equal(r.id.ok && r.id.faceIndex, 2, 'identidad mal releída');
});

await test('margen desigual 0%/6% (antes: detectaba la cara EQUIVOCADA)', () => {
  const r = captureChain(makeCubePhoto(someCells, grid, 2, { margins: [0, 0.06, 0.03, 0.02] }));
  assert.equal(r.det.ok, true, 'no detectó');
  assert.equal(r.id.ok && r.id.faceIndex, 2, 'identidad mal releída');
});

await test('margen desigual + giro 3° + luz pobre 0.6 (cubo en mano realista)', () => {
  const r = captureChain(makeCubePhoto(someCells, grid, 2, { margins: [0.02, 0.08, 0.05, 0.01], rotDeg: 3, lumaScale: 0.6 }));
  assert.equal(r.det.ok, true, 'no detectó');
  assert.equal(r.id.ok && r.id.faceIndex, 2, 'identidad mal releída');
});

await test('CONTROL papel (fondo claro, sin margen): sigue detectando igual', () => {
  const r = captureChain(makeCubePhoto(someCells, grid, 2, { bgMode: 'claro' }));
  assert.equal(r.det.ok, true);
  assert.equal(r.id.ok && r.id.faceIndex, 2);
});

await test('CONTROL pantalla (fondo oscuro fundido con el marco): sigue detectando igual', () => {
  const r = captureChain(makeCubePhoto(someCells, grid, 2, { bgMode: 'oscuro' }));
  assert.equal(r.det.ok, true);
  assert.equal(r.id.ok && r.id.faceIndex, 2);
});

await test('CUBO FÍSICO COMPLETO con margen desigual: las 6 caras capturan y el cubo RECONSTRUYE', async () => {
  const built = await buildPayload({ secretText: 'cubo fisico imperfecto', realPass: 'frase cubo fisico', hiddenEnabled: false, tier: 'mini' });
  const indices = payloadToColorIndices(rsEncodePayloadToRaw(built.payload, built.grid, built.parity));
  const canonByFace = {};
  for (let f = 0; f < FACE_COUNT; f++){
    const cells = faceSliceFromColorIndices(indices, built.grid, f);
    const photo = makeCubePhoto(cells, built.grid, f, { margins: [0.02, 0.06, 0.04, 0.01], lumaScale: 0.75, rotDeg: f % 2 ? 2 : -2, seed: 20 + f });
    const r = captureChain(photo);
    assert.equal(r.det.ok, true, `cara ${f + 1} no detectó`);
    assert.equal(r.id.ok, true, `cara ${f + 1}: identidad ilegible tras el warp`);
    canonByFace[r.id.faceIndex] = r.canon;
  }
  assert.equal(Object.keys(canonByFace).length, FACE_COUNT, 'colisión de identidades');
  const rec = decodeCanonicalFaces(canonByFace, TIERS, { phases: ['identity'] });
  assert.equal(rec.payload[0], MAGIC[0]);
  assert.equal(rec.payload[1], MAGIC[1]);
  assert.equal(rec.payload[2], MAGIC[2]);
});

await test('el CUBO FÍSICO imperfecto detecta y DESCIFRA en los 3 tiers (mini/estándar/pro)', async () => {
  // Punto del usuario: solo probó en Mini; ¿funciona con celdas más pequeñas? La
  // detección/geometría es idéntica (el marco y las marcas miden lo mismo en los 3);
  // solo cambia la densidad de datos. Se verifica un cubo físico completo por tier.
  for (const tierKey of Object.keys(TIERS)){
    const built = await buildPayload({ secretText: `secreto ${tierKey}`, realPass: 'frase tier', hiddenEnabled: false, tier: tierKey });
    const indices = payloadToColorIndices(rsEncodePayloadToRaw(built.payload, built.grid, built.parity));
    const canonByFace = {};
    for (let f = 0; f < FACE_COUNT; f++){
      const cells = faceSliceFromColorIndices(indices, built.grid, f);
      const photo = makeCubePhoto(cells, built.grid, f, { margins: [0.02, 0.06, 0.04, 0.01], lumaScale: 0.78, rotDeg: f % 2 ? 2 : -2, seed: 30 + f });
      const r = captureChain(photo);
      assert.equal(r.det.ok, true, `${tierKey} cara ${f + 1} no detectó`);
      assert.equal(r.id.ok, true, `${tierKey} cara ${f + 1}: identidad ilegible`);
      canonByFace[r.id.faceIndex] = r.canon;
    }
    assert.equal(Object.keys(canonByFace).length, FACE_COUNT, `${tierKey}: colisión de identidades`);
    const rec = decodeCanonicalFaces(canonByFace, TIERS);
    assert.equal(rec.payload[0], MAGIC[0], `${tierKey} no reconstruye`);
  }
});

await test('FALSOS POSITIVOS: escenas que NO son el cubo no se detectan', () => {
  // Punto del usuario: "a veces detecta algo que ni siquiera es el cubo". El filtro
  // de BANDA BLANCA (existe + contraste real contra el marco) rechaza escenas que
  // por azar tienen 4 zonas oscuras donde caen los finders.
  const S = SAMPLE;
  const rndScene = seed => { const rg = makeRng(seed); const d = new Uint8ClampedArray(S * S * 4); for (let i = 0; i < S * S; i++){ d[i * 4] = rg() * 255; d[i * 4 + 1] = rg() * 255; d[i * 4 + 2] = rg() * 255; d[i * 4 + 3] = 255; } return d; };
  for (let seed = 1; seed <= 6; seed++){
    assert.equal(detectTile(rndScene(seed * 97), S, S, guide).ok, false, `ruido #${seed} dio falso positivo`);
  }
  // Adversarial: finders válidos (3 oscuros + BR claro) y marco oscuro, pero SIN
  // banda blanca interior (todo oscuro dentro) → el filtro de banda debe rechazarlo.
  const d = new Uint8ClampedArray(S * S * 4);
  for (let i = 0; i < S * S; i++){ d[i * 4] = 25; d[i * 4 + 1] = 25; d[i * 4 + 2] = 28; d[i * 4 + 3] = 255; }
  const gs = guide[1][0] - guide[0][0], m = guide[0][0];
  const [bx, by] = FINDER_CENTERS[2];
  for (let dy = -24; dy <= 24; dy++) for (let dx = -24; dx <= 24; dx++){ const x = (m + bx * gs + dx) | 0, y = (m + by * gs + dy) | 0; const i = (y * S + x) * 4; d[i] = 230; d[i + 1] = 230; d[i + 2] = 230; }
  assert.equal(detectTile(d, S, S, guide).ok, false, 'escena sin banda blanca dio falso positivo');
});

await test('canonsLookSame: misma cara física con jitter = IGUAL; caras distintas = DISTINTAS', () => {
  // El escáner en vivo compara CONTENIDO (no etiqueta) para no guardar duplicados
  // ni atascar al usuario cuando una etiqueta mal leída ocupa el lugar de otra cara.
  const a1 = captureChain(makeCubePhoto(someCells, grid, 2, { margins: [0.02, 0.06, 0.04, 0.01], lumaScale: 0.75, rotDeg: -2, seed: 11 }));
  const a2 = captureChain(makeCubePhoto(someCells, grid, 2, { margins: [0.02, 0.06, 0.04, 0.01], lumaScale: 0.9, rotDeg: 3, seed: 77 }));
  const rngB = makeRng(99);
  const otherCells = Array.from({ length: grid * grid }, () => (rngB() * 8) | 0);
  const b = captureChain(makeCubePhoto(otherCells, grid, 4, { margins: [0.02, 0.06, 0.04, 0.01], lumaScale: 0.8, rotDeg: 2, seed: 55 }));
  assert.equal(a1.det.ok && a2.det.ok && b.det.ok, true, 'alguna captura falló');
  assert.equal(canonsLookSame(a1.canon, a2.canon), true, 'misma cara no se reconoció');
  assert.equal(canonsLookSame(a1.canon, b.canon), false, 'caras distintas se confundieron');
});

/** Baldosa canónica pixel-perfect (lo que produce warpToCanonical con captura ideal). */
function paintCanon(cells, grid, faceIndex, size = 600){
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++){
    const c = tileColorAt((x + 0.5) / size, (y + 0.5) / size, cells, grid, faceIndex) || WHITE;
    const i = (y * size + x) * 4;
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
  }
  return { data, size };
}

await test('TODAS las etiquetas mal (permutación cíclica de las 6): el decode aún reconstruye', async () => {
  // El cubo físico confunde identidades de forma sistemática; los intercambios
  // acotados de antes solo cubrían 1-2 confusiones. Con la asignación guiada por
  // costo, cualquier permutación de etiquetas se recupera.
  const built = await buildPayload({ secretText: 'etiquetas revueltas', realPass: 'frase etiquetas', hiddenEnabled: false, tier: 'mini' });
  const indices = payloadToColorIndices(rsEncodePayloadToRaw(built.payload, built.grid, built.parity));
  const canonByFace = {};
  for (let f = 0; f < FACE_COUNT; f++){
    const cells = faceSliceFromColorIndices(indices, built.grid, f);
    canonByFace[(f + 1) % FACE_COUNT] = paintCanon(cells, built.grid, f); // ciclo completo
  }
  const t0 = Date.now();
  const rec = decodeCanonicalFaces(canonByFace, TIERS);
  const ms = Date.now() - t0;
  assert.equal(rec.payload[0], MAGIC[0]);
  assert.equal(rec.payload[1], MAGIC[1]);
  console.log(`     (recuperada la asignación cíclica en ${ms} ms)`);
});

console.log(`\n${passed} pasaron, ${failed} fallaron`);
if (failed) process.exit(1);
