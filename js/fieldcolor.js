'use strict';
/* =========================================================
   FIELDCOLOR — lectura de color por ZONAS, para caras tras acrílico/vidrio.

   Por qué existe (medido con diagnósticos reales, 2026-12-30): una placa
   transparente y lisa es también un ESPEJO tenue. Sobre el patrón se suma la
   imagen reflejada del cuarto, y donde se refleja la silueta oscura del teléfono
   no se suma nada. El resultado no es un reflejo blanco reventado (la compuerta
   de reflejo marca 0.00 %) sino un VELO suave y desigual: en la misma cara, el
   mismo color vale distinto según la zona, y el marco negro llega a medir 67 de
   luma mientras las celdas negras miden 12.

   Los demás lectores calibran la cara entera con UN negro (el del marco) y UN
   blanco, y comparan contra UNA paleta o UN conjunto de centroides. Con velo
   desigual eso no puede funcionar: 32/32 bloques ilegibles con la geometría
   perfecta. Aquí la referencia de cada celda se estima de sus VECINAS:

     observado(x,y) ≈ ganancia(x,y) · color + velo(x,y)

   1) Arranque: estirado local de contraste y color de paleta más parecido (sin
      suponer calibración). Sin k-means a propósito: medido contra la verdad de
      un cubo real, nombrar mal un grupo hundía la cara entera; esto no.
   2) Refinado: para cada celda, el valor esperado de cada color se predice con
      un ajuste afín local por canal más la media local de las celdas ya
      asignadas a ese color. La banda blanca contigua ancla los bordes.
   3) Fusión: si hay varias capturas de la misma cara se SUMA la evidencia por
      celda. El velo se mueve entre capturas; el patrón no. (Fundir a nivel de
      píxel se probó y se revirtió: exige registro sub-píxel. Por celda no.)
   4) Realimentación: los bloques que Reed-Solomon valida se vuelven celdas de
      color CONOCIDO y ayudan a leer a sus vecinas.

   Nada de esto decide solo: el llamador valida SIEMPRE con Reed-Solomon.
   ========================================================= */
import {
  PALETTE, hexToRgb, colorIndicesToPayload, capacityBytesForGrid, effectiveCapacityForGrid,
  rsDecodeBlock, rsDecodeBlockErrorsErasures, rsEncodeBlock, RS_N,
} from './crypto.js';

const PAL_RGB = PALETTE.map(hexToRgb);
const DI = 0.20;             // inset de la región de datos (igual que cube3d.js)
const SPAN = 1 - 2 * DI;
const RING = 1;              // anillo de "celdas" de banda blanca alrededor de los datos
const WHITE = 8;             // índice extra: blanco del papel (color conocido)
const HALF = 0.20;           // medio-lado de la caja de muestreo, en celdas
const SIGMA = 1.2;           // alcance de la vecindad, en celdas (corto: el velo tiene bordes)
const PRIOR = 3;             // peso de la predicción afín frente a la media local por color
const NOISE_ABS = 5, NOISE_REL = 0.07;
const COST_CAP = 40;         // tope por celda/captura: una captura mala no aplasta a otra buena
const KNOWN_MARGIN = 1e6;

/* ---- Muestreo ---- */

/** Media RGB de una caja centrada en (cx,cy) normalizado. Escribe en out[o..o+2]. */
function boxMean(data, size, cx, cy, half, out, o){
  const x0 = Math.max(0, Math.round((cx - half) * size)), x1 = Math.min(size - 1, Math.round((cx + half) * size) - 1);
  const y0 = Math.max(0, Math.round((cy - half) * size)), y1 = Math.min(size - 1, Math.round((cy + half) * size) - 1);
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = y0; y <= Math.max(y0, y1); y++) for (let x = x0; x <= Math.max(x0, x1); x++){
    const i = (y * size + x) * 4; r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
  }
  out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n;
}

const NOMINAL_QUAD = [DI, DI, 1 - DI, DI, 1 - DI, 1 - DI, DI, 1 - DI]; // TL,TR,BR,BL
/** Punto de la rejilla (u,v en 0..1) dentro del cuadrilátero de datos (bilineal:
 * de sobra para correcciones de menos de una celda). */
function quadPoint(q, u, v){
  const a = (1 - u) * (1 - v), b = u * (1 - v), c = u * v, d = (1 - u) * v;
  return [a * q[0] + b * q[2] + c * q[4] + d * q[6], a * q[1] + b * q[3] + c * q[5] + d * q[7]];
}

/** Dispersión de color DENTRO de las celdas / dispersión total. Mínima cuando la
 * rejilla cae alineada y es la capacidad correcta. No depende de reconocer colores
 * ni de la luz, así que sirve con velo fuerte. `stride` submuestrea celdas. */
function inCellSpread(canon, grid, q, stride = 1){
  const { data, size } = canon, off = [-0.34, 0, 0.34];
  let within = 0, n = 0, s = 0, ss = 0;
  for (let r = 0; r < grid; r += stride) for (let c = 0; c < grid; c += stride){
    let m0 = 0, m1 = 0, m2 = 0, sq = 0;
    for (const dy of off) for (const dx of off){
      const p = quadPoint(q, (c + 0.5 + dx) / grid, (r + 0.5 + dy) / grid);
      const x = Math.max(0, Math.min(size - 1, (p[0] * size) | 0)), y = Math.max(0, Math.min(size - 1, (p[1] * size) | 0));
      const i = (y * size + x) * 4, a = data[i], b = data[i + 1], d = data[i + 2];
      m0 += a; m1 += b; m2 += d; sq += a * a + b * b + d * d;
    }
    within += sq - (m0 * m0 + m1 * m1 + m2 * m2) / 9;
    ss += sq; s += m0 + m1 + m2; n += 9;
  }
  const total = ss - (s * s) / (3 * n);
  return total > 0 ? within / total : 1;
}

/** Corrige desalineaciones residuales de la rejilla (hasta ~1 celda) moviendo las
 * esquinas de la región de datos para minimizar la mezcla dentro de las celdas. */
export function alignDataQuad(canon, grid){
  const cell = SPAN / grid;
  const stride = Math.max(2, Math.round(grid / 12)); // ~150 celdas bastan para alinear
  let q = NOMINAL_QUAD.slice(), best = inCellSpread(canon, grid, q, stride);
  const moves = [];
  for (const ax of [0, 1]){
    moves.push([0, 2, 4, 6].map(k => k + ax));                       // traslación
    for (const k of [0, 2, 4, 6]) moves.push([k + ax]);              // cada esquina
  }
  for (let step = cell * 0.4; step > cell * 0.06; step *= 0.5){
    for (let pass = 0; pass < 2; pass++){
      let moved = false;
      for (const mv of moves) for (const d of [-step, step]){
        const t = q.slice(); for (const k of mv) t[k] += d;
        if (t.some((v, k) => Math.abs(v - NOMINAL_QUAD[k]) > cell * 1.1)) continue;
        const e = inCellSpread(canon, grid, t, stride);
        if (e < best * 0.995){ best = e; q = t; moved = true; }
      }
      if (!moved) break;
    }
  }
  return { quad: q, spread: best };
}

/** ¿Los cambios de color caen en los BORDES de esta rejilla? Cociente entre lo que
 * cambia el color dentro de las celdas y lo que cambia al cruzar un borde, a la misma
 * distancia: ~0 en la rejilla correcta, ~1 en las demás. (La mezcla dentro de celda no
 * sirve para comparar capacidades: una rejilla más fina siempre mezcla menos, y con
 * media celda de desvío una cara Mini se intentaba leer como Pro.) */
function gridMismatch(canon, grid){
  const { data, size } = canon, cell = SPAN / grid, step = Math.max(1, Math.round(grid / 24));
  const diff = (x0, y0, x1, y1) => {
    const i = (((y0 * size) | 0) * size + ((x0 * size) | 0)) * 4, j = (((y1 * size) | 0) * size + ((x1 * size) | 0)) * 4;
    return Math.abs(data[i] - data[j]) + Math.abs(data[i + 1] - data[j + 1]) + Math.abs(data[i + 2] - data[j + 2]);
  };
  let inside = 0, across = 0;
  for (let r = 0; r < grid - 1; r += step) for (let c = 0; c < grid - 1; c += step){
    const x = DI + (c + 0.5) * cell, y = DI + (r + 0.5) * cell, d = cell * 0.25, h = cell * 0.5;
    inside += diff(x - d, y, x + d, y) + diff(x, y - d, x, y + d);
    across += diff(x + h - d, y, x + h + d, y) + diff(x, y + h - d, x, y + h + d);
  }
  return across ? inside / across : 1;
}

/** Ordena las capacidades por lo bien que su rejilla explica la cara y descarta las
 * que claramente no son. */
export function rankTiers(canons, tiers){
  const list = Object.keys(tiers).map(key => {
    const grid = tiers[key].grid;
    let s = 0; for (const c of canons) s += gridMismatch(c, grid);
    return { key, grid, score: s / canons.length };
  }).sort((a, b) => a.score - b.score);
  return list.filter(t => t.score <= list[0].score * 1.3 + 0.05);
}

/** Muestrea la rejilla de datos más el anillo de banda blanca → Float32Array RGB. */
function sampleRing(canon, grid, quad){
  const G = grid + 2 * RING, out = new Float32Array(G * G * 3);
  const half = Math.max(HALF * SPAN / grid, 1.2 / canon.size);
  for (let r = 0; r < G; r++) for (let c = 0; c < G; c++){
    const p = quadPoint(quad, (c - RING + 0.5) / grid, (r - RING + 0.5) / grid);
    boxMean(canon.data, canon.size, p[0], p[1], half, out, (r * G + c) * 3);
  }
  return out;
}

/* ---- Arranque ---- */

/** Estira el contraste de cada celda según los extremos de su vecindad (radio
 * `rad`). Con 8 colores al azar, toda vecindad contiene oscuros y claros en cada
 * canal: el estirado cancela ganancia y velo locales sin saber qué color es cuál. */
function localStretch(ring, grid, rad){
  const G = grid + 2 * RING, out = new Float32Array(grid * grid * 3);
  // Histograma deslizante: entra una columna y sale otra, en vez de ordenar la
  // vecindad entera de cada celda (era el mayor costo de toda la lectura).
  const hist = new Uint16Array(256);
  for (let h = 0; h < 3; h++){
    const v = new Uint8Array(grid * grid);
    for (let r = 0; r < grid; r++) for (let c = 0; c < grid; c++) v[r * grid + c] = ring[((r + RING) * G + c + RING) * 3 + h] + 0.5;
    for (let r = 0; r < grid; r++){
      const y0 = Math.max(0, r - rad), y1 = Math.min(grid - 1, r + rad);
      hist.fill(0); let n = 0;
      for (let x = 0; x < Math.min(grid, rad); x++) for (let y = y0; y <= y1; y++){ hist[v[y * grid + x]]++; n++; }
      for (let c = 0; c < grid; c++){
        if (c + rad < grid) for (let y = y0; y <= y1; y++){ hist[v[y * grid + c + rad]]++; n++; }
        if (c - rad - 1 >= 0) for (let y = y0; y <= y1; y++){ hist[v[y * grid + c - rad - 1]]--; n--; }
        const nLo = Math.floor(0.07 * (n - 1)), nHi = n - 1 - Math.floor(0.94 * (n - 1));
        let lo = 0, hi = 255, k = hist[0];
        while (k <= nLo) k += hist[++lo];
        k = hist[255]; while (k <= nHi) k += hist[--hi];
        out[(r * grid + c) * 3 + h] = (ring[((r + RING) * G + c + RING) * 3 + h] - lo) / Math.max(12, hi - lo) * 200 + 20;
      }
    }
  }
  return out;
}

// La paleta pasada por el mismo estirado: referencia para nombrar los grupos.
const PAL_STRETCH = (() => {
  const lo = [0, 1, 2].map(h => Math.min(...PAL_RGB.map(p => p[h]))), hi = [0, 1, 2].map(h => Math.max(...PAL_RGB.map(p => p[h])));
  return PAL_RGB.map(p => p.map((v, h) => (v - lo[h]) / (hi[h] - lo[h]) * 200 + 20));
})();

/** Etiquetas iniciales de una captura para un radio de estirado. */
function initialLabels(ring, grid, rad){
  const cells = localStretch(ring, grid, rad), lab = new Uint8Array(grid * grid);
  for (let i = 0; i < lab.length; i++){
    const p0 = cells[i * 3], p1 = cells[i * 3 + 1], p2 = cells[i * 3 + 2]; let bd = Infinity;
    for (let k = 0; k < 8; k++){ const c = PAL_STRETCH[k], d = (c[0] - p0) ** 2 + (c[1] - p1) ** 2 + (c[2] - p2) ** 2; if (d < bd){ bd = d; lab[i] = k; } }
  }
  return lab;
}

/* ---- Refinado local ---- */

/** Referencia por color de UNA captura (mediana de sus celdas con esa etiqueta) más
 * el blanco. Por captura y no común a todas: cada una tiene su luz y exposición. */
function captureRefs(ring, labels, grid){
  const G = grid + 2 * RING, acc = Array.from({ length: 27 }, () => []);
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++){
    const inner = y >= RING && x >= RING && y < G - RING && x < G - RING;
    const c = inner ? labels[(y - RING) * grid + x - RING] : WHITE, i = (y * G + x) * 3;
    acc[c * 3].push(ring[i]); acc[c * 3 + 1].push(ring[i + 1]); acc[c * 3 + 2].push(ring[i + 2]);
  }
  return Float64Array.from(acc, (a, j) => {
    if (!a.length) return j >= 24 ? 255 : PAL_RGB[(j / 3) | 0][j % 3];
    a.sort((p, q) => p - q); return a[a.length >> 1];
  });
}

const KR = Math.ceil(SIGMA * 2.5);
const KERNEL = (() => { const k = []; for (let dy = -KR; dy <= KR; dy++) for (let dx = -KR; dx <= KR; dx++) k.push(Math.exp(-(dx * dx + dy * dy) / (2 * SIGMA * SIGMA))); return k; })();

/** Costo de cada color en cada celda de UNA captura, prediciendo cómo se ve ese
 * color justo ahí a partir de las vecinas. known[i]=1 pesa doble.
 *
 * El reflejo SUMA la misma luz a los tres canales, así que un desvío en esa dirección
 * es esperable (borde del reflejo entre esta celda y sus vecinas) y uno hacia otro tono
 * no. Por eso el error no se mide igual en todas direcciones: covarianza = ruido +
 * VEIL²·v·vᵀ. Sin esto, un negro con reflejo se leía como verde con total seguridad
 * (medido: diagnóstico real del 31-dic-2026, bloque 16). */
const VEIL = 20, VEIL_LOGDET = 1;
function cellCosts(ring, labels, known, grid){
  const refs = captureRefs(ring, labels, grid);
  const G = grid + 2 * RING, cost = new Float32Array(grid * grid * 8), W = 2 * KR + 1;
  // Etiqueta y peso de cada casilla del anillo completo (evita decidirlo 49 veces).
  const tag = new Uint8Array(G * G).fill(WHITE), boost = new Float64Array(G * G).fill(2);
  for (let r = 0; r < grid; r++) for (let c = 0; c < grid; c++){
    const i = r * grid + c, j = (r + RING) * G + c + RING;
    tag[j] = labels[i]; boost[j] = known && known[i] ? 2 : 1;
  }
  const sw = new Float64Array(9), s = new Float64Array(27), af = new Float64Array(6);
  for (let r = 0; r < grid; r++) for (let c = 0; c < grid; c++){
    sw.fill(0); s.fill(0);
    const R0 = r + RING, C0 = c + RING;
    const y0 = Math.max(0, R0 - KR), y1 = Math.min(G - 1, R0 + KR), x0 = Math.max(0, C0 - KR), x1 = Math.min(G - 1, C0 + KR);
    for (let y = y0; y <= y1; y++){
      const kr = (y - R0 + KR) * W - C0 + KR;
      for (let x = x0; x <= x1; x++){
        if (y === R0 && x === C0) continue;
        const j = y * G + x, k = tag[j], w = KERNEL[kr + x] * boost[j], o = j * 3, q = k * 3;
        sw[k] += w; s[q] += w * ring[o]; s[q + 1] += w * ring[o + 1]; s[q + 2] += w * ring[o + 2];
      }
    }
    // Ajuste afín local por canal (referencia → observado), a partir de esas sumas.
    for (let h = 0; h < 3; h++){
      let w = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (let k = 0; k < 9; k++){ const X = refs[k * 3 + h], n = sw[k], Y = s[k * 3 + h]; w += n; sx += n * X; sy += Y; sxx += n * X * X; sxy += X * Y; }
      const mx = sx / w, my = sy / w;
      const g = Math.max(0.03, (sxy / w - mx * my + 30) / (sxx / w - mx * mx + 40));
      af[h * 2] = g; af[h * 2 + 1] = my - g * mx;
    }
    const o0 = (R0 * G + C0) * 3, ci = (r * grid + c) * 8;
    for (let k = 0; k < 8; k++){
      let ee = 0, vv = 0, ev = 0;
      for (let h = 0; h < 3; h++){
        const pred = Math.max(0, af[h * 2] * refs[k * 3 + h] + af[h * 2 + 1]);
        const mu = (s[k * 3 + h] + PRIOR * pred) / (sw[k] + PRIOR), sd = NOISE_ABS + NOISE_REL * mu;
        // La misma luz sumada mueve mucho un tono oscuro y casi nada uno claro (gamma).
        const e = (ring[o0 + h] - mu) / sd, v = VEIL * refs[WHITE * 3 + h] / 255 * 60 / (mu + 20) / sd;
        ee += e * e; vv += v * v; ev += e * v;
      }
      cost[ci + k] = ee - ev * ev / (1 + vv) + VEIL_LOGDET * Math.log(1 + vv);
    }
  }
  return cost;
}

/* ---- Refinado con la FÍSICA del reflejo ----
   En luz lineal, lo que llega de una celda es  luz·tinta + reflejo : dos números por
   zona (cuánta luz da y cuánto reflejo se suma), los MISMOS para los tres canales. El
   refinado de arriba ajusta cada canal por separado y con vecinas de ambos lados; en la
   franja donde un reflejo fuerte corta la cara (medido: la primera fila y las últimas
   columnas del cubo real, diagnóstico del 31-dic-2026) leía negro como verde y azul
   como celeste. Aquí cada celda prueba varias ventanas —su fila, su columna, su
   entorno— y se queda con la que mejor la explica: la que no cruza el borde del reflejo.
   Errores por diagnóstico real: 106 → ~40; con la cara girada, 442 → ~120. */
const GAMMA_LUT = Float64Array.from({ length: 2041 }, (_, i) => (i / 2040) ** 2);
// Tintas típicas vistas por un teléfono (blanco = 1): solo sostienen un color que casi no aparece.
const INK_TYPICAL = [0.91, 0.53, 0.11, 0.31, 0.59, 0.86, 0.07, 0.37, 0.26, 0.94, 0.83, 0.11, 0.04, 0.23, 0.51, 0.80, 0.16, 0.09, 0.75, 0.33, 0.50, 0.02, 0.02, 0.02];
const INK_SIGMA = 3.2, INK_PRIOR = 0.3, VEIL_SOFT = 0.2; // tintas locales: alcance, peso de la global, descuento por reflejo
const LIGHT_PRIOR = 0.002;                               // hacia "luz normal" al ajustar una ventana
const FIT_ABS = 0.011, FIT_REL = 0.10, FIT_ROBUST = 0.3;
const VEIL_ABS = 0.02, VEIL_REL = 0.1, VEIL_SPREAD = 1.5, LIGHT_VAR = 0.14;
const WINDOWS = [[-3, 3, 0, 0], [0, 0, -3, 3], [-1, 1, -1, 1], [-3, 3, -1, 0], [-3, 3, 0, 1], [-1, 0, -3, 3], [0, 1, -3, 3]]; // [x0,x1,y0,y1]

/** Celdas en luz ~lineal con el papel = 1 (así el reflejo suma lo mismo a cada canal). */
function linearCells(ring, grid){
  const G = grid + 2 * RING, Y = new Float64Array(grid * grid * 3), paper = [[], [], []];
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) for (let h = 0; h < 3; h++){
    const v = GAMMA_LUT[Math.max(0, Math.min(2040, Math.round(ring[(y * G + x) * 3 + h] * 8)))];
    if (x >= RING && y >= RING && x < G - RING && y < G - RING) Y[((y - RING) * grid + x - RING) * 3 + h] = v; else paper[h].push(v);
  }
  const white = paper.map(a => { a.sort((p, q) => p - q); return Math.max(1e-3, a[a.length >> 1]); });
  for (let i = 0; i < Y.length; i++) Y[i] /= white[i % 3];
  return Y;
}

const INK_R = Math.ceil(INK_SIGMA * 2.2);
const INK_KERNEL = Float64Array.from({ length: 2 * INK_R + 1 }, (_, i) => Math.exp(-((i - INK_R) ** 2) / (2 * INK_SIGMA * INK_SIGMA)));

/** Cómo se ve cada tinta SIN reflejo cerca de cada celda: [celda*24 + color*3 + canal]. */
function localInks(Y, labels, veil, grid){
  const n = grid * grid, ink = new Float64Array(24), loc = new Float64Array(n * 24);
  const byColor = Array.from({ length: 8 }, () => []);
  for (let i = 0; i < n; i++) byColor[labels[i]].push(i);
  byColor.forEach((list, k) => {
    list.sort((a, b) => veil[a] - veil[b]);
    const m = Math.ceil(list.length * 0.6);
    for (let h = 0; h < 3; h++){
      const q = Float64Array.from({ length: m }, (_, j) => Math.max(0, Y[list[j] * 3 + h] - veil[list[j]])).sort();
      ink[k * 3 + h] = ((m ? q[m >> 1] : 0) * m + INK_TYPICAL[k * 3 + h] * 4) / (m + 4);
    }
  });
  // Media gaussiana separable por color; pesan menos las celdas con mucho reflejo.
  const own = new Float64Array(n * 4), rows = new Float64Array(n * 32), D = new Float64Array(32);
  for (let i = 0; i < n; i++){
    const w = 1 / (1 + (veil[i] / VEIL_SOFT) ** 2); own[i * 4] = w;
    for (let h = 0; h < 3; h++) own[i * 4 + 1 + h] = w * Math.max(0, Y[i * 3 + h] - veil[i]);
  }
  for (let r = 0; r < grid; r++) for (let c = 0; c < grid; c++){
    const b = (r * grid + c) * 32;
    for (let x = Math.max(0, c - INK_R); x <= Math.min(grid - 1, c + INK_R); x++){
      const w = INK_KERNEL[x - c + INK_R], j = r * grid + x, k = b + labels[j] * 4;
      rows[k] += w * own[j * 4]; rows[k + 1] += w * own[j * 4 + 1]; rows[k + 2] += w * own[j * 4 + 2]; rows[k + 3] += w * own[j * 4 + 3];
    }
  }
  for (let r = 0; r < grid; r++) for (let c = 0; c < grid; c++){
    D.fill(0);
    for (let y = Math.max(0, r - INK_R); y <= Math.min(grid - 1, r + INK_R); y++){
      const w = INK_KERNEL[y - r + INK_R], b = (y * grid + c) * 32;
      for (let u = 0; u < 32; u++) D[u] += w * rows[b + u];
    }
    const i = r * grid + c, mine = labels[i] * 4;
    for (let u = 0; u < 4; u++) D[mine + u] -= own[i * 4 + u]; // una celda no es testigo de sí misma
    for (let k = 0; k < 8; k++) for (let h = 0; h < 3; h++) loc[i * 24 + k * 3 + h] = (D[k * 4 + 1 + h] + INK_PRIOR * ink[k * 3 + h]) / (D[k * 4] + INK_PRIOR);
  }
  return loc;
}

/** Una vuelta: con las etiquetas y el reflejo actuales, costo de cada color en cada celda
 * y reflejo que le correspondería. `veil` = null en la primera: el canal más oscuro de
 * una celda ya es casi todo reflejo (casi todas las tintas tienen un canal cerca de 0). */
function veilStep(Y, labels, veil, grid){
  const n = grid * grid;
  if (!veil){
    veil = new Float64Array(n);
    for (let i = 0; i < n; i++){ const k = labels[i] * 3; veil[i] = Math.max(0, Math.min(Y[i * 3], Y[i * 3 + 1], Y[i * 3 + 2]) - Math.min(INK_TYPICAL[k], INK_TYPICAL[k + 1], INK_TYPICAL[k + 2])); }
  }
  const loc = localInks(Y, labels, veil, grid);
  const weight = new Float64Array(n * 3); for (let i = 0; i < weight.length; i++) weight[i] = 1 / ((FIT_ABS + FIT_REL * Y[i]) ** 2 + 1e-4);
  const cost = new Float32Array(n * 8), nextVeil = new Float64Array(n);
  const cell = new Float64Array(8), cellVeil = new Float64Array(8), near = new Int32Array(24);
  for (let r = 0; r < grid; r++) for (let c = 0; c < grid; c++){
    const i = r * grid + c, L = i * 24; cell.fill(Infinity);
    for (const [wx0, wx1, wy0, wy1] of WINDOWS){
      let m = 0;
      for (let y = Math.max(0, r + wy0); y <= Math.min(grid - 1, r + wy1); y++) for (let x = Math.max(0, c + wx0); x <= Math.min(grid - 1, c + wx1); x++) if (x !== c || y !== r) near[m++] = y * grid + x;
      // Luz g y reflejo v de la ventana: observado = g·tinta + v (segunda pasada, robusta).
      let g = 1, v = 0;
      for (let pass = 0; pass < 2; pass++){
        let sw = 0, sx = 0, sy = 0, xx = 0, xy = 0;
        for (let q = 0; q < m; q++){
          const j = near[q] * 3, k = L + labels[near[q]] * 3;
          for (let h = 0; h < 3; h++){
            const X = loc[k + h], y = Y[j + h]; let w = weight[j + h];
            if (pass){ const e = (y - g * X - v) / (FIT_ROBUST * (0.2 + y)); w /= 1 + e * e; }
            sw += w; sx += w * X; sy += w * y; xx += w * X * X; xy += w * X * y;
          }
        }
        const mx = sx / sw, my = sy / sw;
        g = Math.max(0.15, Math.min(1.6, (xy / sw - mx * my + LIGHT_PRIOR) / (xx / sw - mx * mx + LIGHT_PRIOR))); v = Math.max(0, my - g * mx);
      }
      let miss = 0;
      for (let q = 0; q < m; q++){
        const j = near[q] * 3, k = L + labels[near[q]] * 3;
        miss += Math.min(Math.abs(Y[j] - g * loc[k] - v), Math.abs(Y[j + 1] - g * loc[k + 1] - v), Math.abs(Y[j + 2] - g * loc[k + 2] - v));
      }
      // Error de cada color, perdonando lo que expliquen algo más de reflejo o de luz.
      const sv = VEIL_ABS + VEIL_REL * v + VEIL_SPREAD * miss / m;
      for (let k = 0; k < 8; k++){
        let ee = 0, a = 0, b = 0, va = 0, vb = 0, ab = 0, noise = 1;
        for (let h = 0; h < 3; h++){
          const I = g * loc[L + k * 3 + h], sd = FIT_ABS + FIT_REL * (I + v), e = (Y[i * 3 + h] - I - v) / sd, p = sv / sd, q = LIGHT_VAR * I / sd;
          ee += e * e; a += e * p; b += e * q; va += p * p; vb += q * q; ab += p * q; noise *= sd;
        }
        const A = 1 + va, D = 1 + vb, det = A * D - ab * ab;
        const total = ee - (D * a * a - 2 * ab * a * b + A * b * b) / det + Math.log(det * noise * noise);
        if (total < cell[k]){ cell[k] = total; cellVeil[k] = v + sv * (D * a - ab * b) / det; }
      }
    }
    let best = 0;
    for (let k = 0; k < 8; k++){ cost[i * 8 + k] = cell[k]; if (cell[k] < cell[best]) best = k; }
    nextVeil[i] = Math.max(0, cellVeil[best]);
  }
  return { cost, veil: nextVeil };
}

/** Suma la evidencia de las capturas de una cara (cada una con su peso) → etiqueta y
 * margen por celda. */
function fuse(costs, cells, weights = [1]){
  const labels = new Uint8Array(cells), margin = new Float32Array(cells), sum = new Float64Array(8);
  for (let i = 0; i < cells; i++){
    const o = i * 8; sum.fill(0);
    for (let j = 0; j < costs.length; j++){
      const c = costs[j], w = costs.length > 1 ? weights[j] : 1;
      let m = Infinity; for (let k = 0; k < 8; k++) if (c[o + k] < m) m = c[o + k];
      for (let k = 0; k < 8; k++) sum[k] += w * Math.min(COST_CAP, c[o + k] - m);
    }
    let b = 0, bd = Infinity, b2 = Infinity;
    for (let k = 0; k < 8; k++){ const d = sum[k]; if (d < bd){ b2 = bd; bd = d; b = k; } else if (d < b2) b2 = d; }
    labels[i] = b; margin[i] = b2 - bd;
  }
  return { labels, margin };
}

/* ---- Lector ---- */

/** Mejor punto de partida de una captura: converge sola desde varios radios y se
 * queda con el que mejor EXPLICA lo observado (menor costo medio). */
const START_RADII = [2, 3, 4], START_STEPS = 4;
function settleCapture(ring, grid, radii = START_RADII){
  let best = null, bestCost = Infinity;
  for (const rad of radii){
    let labels = initialLabels(ring, grid, rad), cost;
    for (let i = 0; i < START_STEPS; i++){ cost = cellCosts(ring, labels, null, grid); labels = fuse([cost], grid * grid).labels; }
    let sum = 0;
    for (let i = 0; i < grid * grid; i++){ let m = Infinity; for (let k = 0; k < 8; k++) m = Math.min(m, cost[i * 8 + k]); sum += Math.min(20, m); }
    if (sum < bestCost){ bestCost = sum; best = labels; }
  }
  return best;
}

/** `sure` guarda los colores ya DEMOSTRADOS por Reed-Solomon en esa cara: valen igual al
 * capturar y al validar el cubo, así que una cara aceptada no puede rechazarse luego.
 * Alineación, muestras y arranque de una captura, recordados mientras la captura exista: al sumar
 * tomas de una cara (o juntar las seis) solo se trabaja sobre lo nuevo. */
const prepared = new WeakMap();
function prepare(canon, grid){
  let byGrid = prepared.get(canon); if (!byGrid) prepared.set(canon, byGrid = new Map());
  let p = byGrid.get(grid);
  if (!p){
    const ring = sampleRing(canon, grid, alignDataQuad(canon, grid).quad);
    p = { ring, light: linearCells(ring, grid), start: null, sure: null }; byGrid.set(grid, p);
  }
  return p;
}

/**
 * Prepara un lector sobre las capturas de una o más caras.
 * @param facesCanons array de caras; cada cara es un array de ≥1 capturas {data,size}.
 */
function createFieldReader(facesCanons, grid, classic = false){
  const per = grid * grid;
  const shots = [], owner = [], weight = [];
  let labels = []; // cada captura arranca por su cuenta; luego, por cara
  facesCanons.forEach((list, f) => list.forEach(canon => {
    const p = prepare(canon, grid);
    if (!p.start) p.start = settleCapture(p.ring, grid);
    shots.push(p); owner.push(f); labels.push(p.start);
    // Tomas con el cubo en la MISMA posición llevan el mismo reflejo y repiten el mismo
    // error: entre todas cuentan como una, para que no aplasten a la tomada girada.
    weight.push(classic ? 1 : 1 / list.filter(c => c.turn === canon.turn).length);
  }));
  const veils = shots.map(() => null);
  const proven = facesCanons.map((list) => mergeSure(list.map(c => prepare(c, grid).sure), per));
  let known = proven;
  let faces = null, costs = [];
  function step(){
    costs = shots.map((p, k) => {
      if (classic) return cellCosts(p.ring, labels[k], known[owner[k]], grid);
      const r = veilStep(p.light, labels[k], veils[k], grid); veils[k] = r.veil; return r.cost;
    });
    faces = facesCanons.map((_, f) => fuse(costs.filter((_, k) => owner[k] === f), per, weight.filter((_, k) => owner[k] === f)));
    faces.forEach((face, f) => applySure(face, known[f]));
    labels = shots.map((_, k) => faces[owner[k]].labels);
  }
  return {
    grid, per,
    run(n){ for (let i = 0; i < n; i++) step(); return faces; },
    /** known[f][i] = color+1 si se conoce con certeza, 0 si no. */
    setKnown(k){ known = k.map((x, f) => mergeSure([proven[f], x], per)); },
    /** Lecturas alternativas de la cara f: cada toma por separado y con los dos modelos
     * de color, que fallan en sitios distintos. */
    takes(f){
      const list = [];
      shots.forEach((p, k) => {
        if (owner[k] !== f) return;
        for (const c of [costs[k], cellCosts(p.ring, p.start, known[f], grid)]) list.push(applySure(fuse([c], per), known[f]));
      });
      return list;
    },
  };
}

/** Une los colores demostrados de varias fuentes (color+1; 0 = no se sabe). */
function mergeSure(list, cells){
  let out = null;
  for (const k of list) if (k){ if (!out) out = new Uint8Array(cells); for (let i = 0; i < cells; i++) if (k[i]) out[i] = k[i]; }
  return out;
}
function applySure(face, sure){
  if (sure) for (let i = 0; i < sure.length; i++) if (sure[i]){ face.labels[i] = sure[i] - 1; face.margin[i] = KNOWN_MARGIN; }
  return face;
}

/** Bytes de un tramo de celdas y, por byte, el margen de su celda más dudosa. */
function bytesWithMargin(labels, margin){
  const bytes = colorIndicesToPayload(labels, Math.floor(labels.length * 3 / 8));
  const m = new Float32Array(bytes.length).fill(Infinity);
  for (let i = 0; i < margin.length; i++){
    const b0 = (i * 3) >> 3, b1 = (i * 3 + 2) >> 3;
    if (b0 < m.length && margin[i] < m[b0]) m[b0] = margin[i];
    if (b1 < m.length && margin[i] < m[b1]) m[b1] = margin[i];
  }
  return { bytes, m };
}

/** Bloque RS: ciego primero; si no, borrando los bytes MÁS dudosos (de 1 en 1). */
function decodeSoftBlock(block, margins, k, parity){
  const blind = rsDecodeBlock(block, k, parity);
  if (blind.success) return blind;
  const order = Array.from(margins, (m, i) => [m, i]).filter(o => o[0] < KNOWN_MARGIN).sort((a, b) => a[0] - b[0]);
  for (let f = 1; f <= Math.min(parity - 2, order.length); f++){
    const r = rsDecodeBlockErrorsErasures(block, k, parity, order.slice(0, f).map(o => o[1]));
    if (r.success) return r;
  }
  return null;
}

/** Cuántos bloques RS COMPLETOS de una cara validan si ocupa la posición `slot`, y
 * las celdas que esos bloques dan por seguras (known[i] = color+1, 0 si no se sabe). */
function countFaceBlocks(face, grid, slot, parity){
  const { bytes, m } = bytesWithMargin(face.labels, face.margin);
  const { numBlocks, k } = effectiveCapacityForGrid(grid, parity);
  const bits = new Int8Array(bytes.length * 8).fill(-1);
  let ok = 0, total = 0;
  for (let i = Math.ceil(slot * bytes.length / RS_N); (i + 1) * RS_N <= (slot + 1) * bytes.length && i < numBlocks; i++){
    const off = i * RS_N - slot * bytes.length; total++;
    const solved = decodeSoftBlock(bytes.subarray(off, off + RS_N), m.subarray(off, off + RS_N), k, parity);
    if (solved){ ok++; spreadBits(bits, off, rsEncodeBlock(solved.data, parity)); }
  }
  return { ok, total, known: () => knownCells(bits, 0, face.labels.length) };
}
/** Comprueba una lectura ya hecha por otro lector y, si valida, recuerda sus colores. */
export function proveReading(canon, grid, labels, slot, parity){
  const res = countFaceBlocks({ labels, margin: new Float32Array(labels.length).fill(KNOWN_MARGIN) }, grid, slot, parity);
  if (res.total && res.ok === res.total){ const p = prepare(canon, grid); p.sure = mergeSure([p.sure, res.known()], labels.length); }
  return res;
}
function spreadBits(bits, off, block){ block.forEach((v, q) => { for (let b = 0; b < 8; b++) bits[(off + q) * 8 + b] = (v >> (7 - b)) & 1; }); }
function knownCells(bits, first, cells){
  const known = new Uint8Array(cells);
  for (let i = 0; i < cells; i++){
    const p = (first + i) * 3;
    if (bits[p] >= 0 && bits[p + 1] >= 0 && bits[p + 2] >= 0) known[i] = bits[p] * 4 + bits[p + 1] * 2 + bits[p + 2] + 1;
  }
  return known;
}

/** Mejor asignación cara→posición por bloques validados (DP sobre subconjuntos). */
function bestAssignment(faces, grid, parity){
  const n = faces.length;
  const gain = faces.map((face, f) => Array.from({ length: n }, (_, slot) => countFaceBlocks(face, grid, slot, parity).ok + (slot === f ? 0.5 : 0)));
  const best = new Float64Array(1 << n).fill(-1), from = new Int8Array(1 << n); best[0] = 0;
  for (let mask = 0; mask < (1 << n); mask++){
    if (best[mask] < 0) continue;
    let slot = 0; for (let m = mask; m; m &= m - 1) slot++;
    if (slot >= n) continue;
    for (let f = 0; f < n; f++){
      if (mask & (1 << f)) continue;
      const v = best[mask] + gain[f][slot], t = mask | (1 << f);
      if (v > best[t]){ best[t] = v; from[t] = f; }
    }
  }
  const order = new Array(n); // order[slot] = cara colocada ahí
  for (let mask = (1 << n) - 1, slot = n - 1; slot >= 0; slot--){ order[slot] = from[mask]; mask ^= 1 << from[mask]; }
  return order;
}

/**
 * Lee las 6 caras de un cubo a una capacidad y paridad(es) dadas.
 * @param facesCanons 6 arrays de capturas, en el orden de sus etiquetas leídas.
 * @returns { payload, totalCorrected, parity, order } o, si no completa,
 *          { failed: [bloques], numBlocks, perFaceFailed, perFaceTotal, parity }.
 *          `order[slot]` = índice de la cara de entrada que va en esa posición.
 */
export function readCubeByField(facesCanons, grid, parities){
  let bestFail = null;
  const reader = createFieldReader(facesCanons, grid);
  const snapshot = reader.run(2);
  for (const parity of parities){
    const { numBlocks, k, usable, raw } = effectiveCapacityForGrid(grid, parity);
    const order = bestAssignment(snapshot, grid, parity);
    const solved = new Array(numBlocks).fill(null);
    let faces = snapshot, count = 0, doubt = null;
    for (let round = 0; round < 5; round++){
      const labels = new Uint8Array(reader.per * 6), margin = new Float32Array(reader.per * 6);
      order.forEach((f, slot) => { labels.set(faces[f].labels, slot * reader.per); margin.set(faces[f].margin, slot * reader.per); });
      const { bytes, m } = bytesWithMargin(labels, margin);
      doubt = m;
      for (let i = 0; i < numBlocks; i++){
        if (!solved[i]) solved[i] = decodeSoftBlock(bytes.subarray(i * RS_N, (i + 1) * RS_N), m.subarray(i * RS_N, (i + 1) * RS_N), k, parity);
      }
      const now = solved.filter(Boolean).length;
      if (now === numBlocks) return assemble(solved, usable, k, parity, order);
      // Menos de un tercio legible: esta paridad/arranque no va a converger.
      if (now === count || now < numBlocks / 3) break;
      count = now;
      // Los bloques validados pasan a ser celdas conocidas y se relee el resto.
      const bits = new Int8Array(raw * 8).fill(-1);
      solved.forEach((s, i) => { if (s) spreadBits(bits, i * RS_N, rsEncodeBlock(s.data, parity)); });
      const known = facesCanons.map(() => null);
      order.forEach((f, slot) => { known[f] = knownCells(bits, slot * reader.per, reader.per); });
      reader.setKnown(known);
      faces = reader.run(3);
    }
    if (solveApart(solved, order, reader, k, parity) && solved.every(Boolean)) return assemble(solved, usable, k, parity, order);
    reader.setKnown(facesCanons.map(() => null));
    const failed = []; solved.forEach((s, i) => { if (!s) failed.push(i); });
    if (!bestFail || failed.length < bestFail.failed.length) bestFail = { failed, numBlocks, parity, order, ...perFace(failed, numBlocks, grid, order, doubt), resume: resumable(solved, order, reader, k, parity, usable) };
  }
  return bestFail;
}

// Bytes que puede corregir un bloque en un reintento. Se prueban muchas tomas seguidas,
// así que solo vale una corrección pequeña: con 3, que salga un bloque falso es ~1 en 10^8.
const RETRY_MAX_FIXED = 3, RETRY_READS = 12;

/** Sigue donde se quedó una lectura incompleta: con UNA toma nueva de una cara solo
 * intenta los bloques que faltan y la tocan. Cuesta unos pocos ms, frente a releer las
 * seis caras con todas sus tomas (cientos de ms, que en un teléfono congelaban la cámara).
 * `retry(f, canon)` → { payload, … } si completó el cubo, o { touched, faces } si no. */
function resumable(solved, order, reader, k, parity, usable){
  const per = reader.per, grid = reader.grid, bytesPerFace = per * 3 / 8, lists = [];
  const read = face => bytesWithMargin(face.labels, face.margin);
  const known = f => lists[f] || (lists[f] = reader.takes(f).map(read));
  return (f, canon) => {
    const slot = order.indexOf(f), p = prepare(canon, grid);
    const pending = solved.map((s, i) => i).filter(i => !solved[i] && Math.floor(i * RS_N / bytesPerFace) <= slot && Math.floor((i * RS_N + RS_N - 1) / bytesPerFace) >= slot);
    if (pending.length){
      // Dos lecturas de la toma (los dos modelos de color), apoyadas en lo ya demostrado.
      const start = p.start || (p.start = settleCapture(p.ring, grid, START_RADII.slice(1, 2)));
      let face = { labels: start }, veil = null;
      for (let i = 0; i < 2; i++){ const v = veilStep(p.light, face.labels, veil, grid); veil = v.veil; face = fuse([v.cost], per); }
      const fresh = [face, fuse([cellCosts(p.ring, start, p.sure, grid)], per)].map(x => read(applySure(x, p.sure)));
      for (const i of pending){
        const from = i * RS_N, first = Math.floor(from / bytesPerFace), at = from - first * bytesPerFace;
        const cut = Math.min(RS_N, bytesPerFace - at);
        const heads = first === slot ? fresh : known(order[first]);
        const tails = cut === RS_N ? [null] : first + 1 === slot ? fresh : known(order[first + 1]);
        for (const x of heads) for (const y of tails){
          if (solved[i]) break;
          const block = new Uint8Array(RS_N);
          block.set(x.bytes.subarray(at, at + cut));
          if (y) block.set(y.bytes.subarray(0, RS_N - cut), cut);
          const res = rsDecodeBlock(block, k, parity);
          if (res.success && res.corrected <= RETRY_MAX_FIXED) solved[i] = res;
        }
      }
      lists[f] = [...known(f), ...fresh].slice(-RETRY_READS);
      if (solved.every(Boolean)) return assemble(solved, usable, k, parity, order);
    }
    const faces = new Set();
    solved.forEach((s, i) => { if (!s){ faces.add(order[Math.floor(i * RS_N / bytesPerFace)]); faces.add(order[Math.floor((i * RS_N + RS_N - 1) / bytesPerFace)]); } });
    return { touched: pending.length > 0, faces: [...faces] };
  };
}

function assemble(solved, usable, k, parity, order){
  const payload = new Uint8Array(usable); let totalCorrected = 0;
  solved.forEach((s, i) => { payload.set(s.data, i * k); totalCorrected += Math.max(0, s.corrected); });
  return { payload, totalCorrected, parity, order };
}

/** Bloques que siguen fallando: se prueba cada lectura alternativa por separado y, si el
 * bloque está repartido entre dos caras, cada pareja. Basta que UNA toma de cada cara
 * tenga limpia su franja, aunque la suma de todas la ensucie. Devuelve si resolvió alguno. */
function solveApart(solved, order, reader, k, parity){
  const bytesPerFace = reader.per * 3 / 8; let any = false;
  const takes = [], read = f => takes[f] || (takes[f] = reader.takes(f).map(t => bytesWithMargin(t.labels, t.margin)));
  for (let i = 0; i < solved.length; i++){
    if (solved[i]) continue;
    const from = i * RS_N, slot = Math.floor(from / bytesPerFace), at = from - slot * bytesPerFace;
    const cut = Math.min(RS_N, bytesPerFace - at), next = cut < RS_N ? read(order[slot + 1]) : [null];
    for (const x of read(order[slot])) for (const y of next){
      if (solved[i]) break;
      const block = new Uint8Array(RS_N), margin = new Float32Array(RS_N);
      block.set(x.bytes.subarray(at, at + cut)); margin.set(x.m.subarray(at, at + cut));
      if (y){ block.set(y.bytes.subarray(0, RS_N - cut), cut); margin.set(y.m.subarray(0, RS_N - cut), cut); }
      solved[i] = decodeSoftBlock(block, margin, k, parity);
      if (solved[i]) any = true;
    }
  }
  return any;
}

/** Reparte los bloques fallidos entre las CARAS DE ENTRADA. Si un bloque cruza de una
 * cara a otra, se culpa a la que tiene en él los bytes más dudosos en promedio; si no
 * está claro, a las dos (o solo a la que ya haya que repetir). */
function perFace(failed, numBlocks, grid, order, margins){
  const bytesPerFace = grid * grid * 3 / 8, perFaceFailed = new Array(6).fill(0), perFaceTotal = new Array(6).fill(0);
  const bad = new Set(failed), unclear = [];
  for (let i = 0; i < numBlocks; i++){
    const slotOf = byte => Math.min(5, Math.floor(byte / bytesPerFace));
    perFaceTotal[order[slotOf(i * RS_N + RS_N / 2)]]++;
    if (!bad.has(i)) continue;
    const first = slotOf(i * RS_N), last = slotOf((i + 1) * RS_N - 1);
    if (first === last){ perFaceFailed[order[first]]++; continue; }
    const sum = [0, 0], n = [0, 0];
    for (let b = i * RS_N; b < (i + 1) * RS_N; b++){ const side = slotOf(b) - first; n[side]++; sum[side] += 1 / (1 + margins[b]); }
    const a = sum[0] / n[0], z = sum[1] / n[1];
    if (a > z * 1.15) perFaceFailed[order[first]]++;
    else if (z > a * 1.15) perFaceFailed[order[last]]++;
    else unclear.push([order[first], order[last]]);
  }
  // Dudoso: si una de las dos ya hay que repetirla, basta con esa.
  for (const [a, z] of unclear){
    const both = !perFaceFailed[a] && !perFaceFailed[z];
    if (both || perFaceFailed[a]) perFaceFailed[a]++;
    if (both || perFaceFailed[z]) perFaceFailed[z]++;
  }
  return { perFaceFailed, perFaceTotal };
}

/**
 * ¿Se lee bien UNA cara, por sí sola? Cada cara contiene varios bloques RS
 * completos, así que se puede comprobar al instante de capturarla, sin esperar a
 * las demás. Prueba las posiciones posibles, por si la etiqueta se leyó mal.
 * @param canons capturas de la misma cara. @returns { ok, okBlocks, total, slot, grid }
 */
export function checkFace(canons, slotHint, tiers, paritiesForGrid){
  let best = null;
  for (const { key, grid } of rankTiers(canons.slice(0, 1), tiers)){
    const per = grid * grid, first = prepare(canons[0], grid);
    let sure = mergeSure(canons.map(c => prepare(c, grid).sure), per); // bloques demostrados por tomas anteriores
    /** ¿Está la cara demostrada con esta lectura MÁS todo lo demostrado antes? */
    const judge = face => {
      applySure(face, sure);
      for (const parity of paritiesForGrid(grid)){
        for (const slot of [slotHint, 0, 1, 2, 3, 4, 5]){
          const { ok, total, known } = countFaceBlocks(face, grid, slot, parity);
          if (!best || ok / total > best.okBlocks / best.total + 1e-9) best = { okBlocks: ok, total, slot, grid, tier: key, parity };
          if (!ok) continue;
          first.sure = sure = mergeSure([sure, known()], per);
          if (ok === total){ first.start = applySure(face, sure).labels; return true; }
          break; // un bloque válido ya prueba la posición: no hace falta probar otras
        }
      }
      return false;
    };
    const quickVeil = start => {
      let face = { labels: start }, veil = null;
      for (let i = 0; i < 2; i++){ const r = veilStep(first.light, face.labels, veil, grid); veil = r.veil; face = fuse([r.cost], per); }
      return face;
    };
    // Lo habitual: la toma nueva basta con un solo arranque. Si no, el otro modelo de
    // color, y solo entonces el trabajo completo (tres arranques y suma de tomas).
    if (!first.start){
      const start = settleCapture(first.ring, grid, START_RADII.slice(1, 2));
      if (judge(quickVeil(start)) || judge(fuse([cellCosts(first.ring, start, sure, grid)], per))) return { ok: true, ...best };
    }
    const reader = createFieldReader([canons], grid);
    for (let round = 0; round < 3; round++){
      const had = best && best.grid === grid ? best.okBlocks : 0;
      if (round) reader.setKnown([sure]); // lo demostrado sirve de referencia para releer el resto
      if (judge(reader.run(2)[0]) || (!round && judge(fuse([cellCosts(first.ring, first.start, sure, grid)], per)))) return { ok: true, ...best };
      if (round && best.okBlocks <= had) break;
    }
  }
  return { ok: false, ...best };
}

// Margen mínimo para fiarse de una celda SIN Reed-Solomon detrás. Medido con partes
// sintéticas: toda lectura correcta tenía 0 celdas por debajo; toda lectura con algún
// error tenía al menos una.
const SURE_MARGIN = 6;

/** Lee caras de rejilla `grid` SIN validación RS (partes Shamir). Devuelve las
 * etiquetas y, por cara, cuántas celdas quedaron dudosas, para poder rechazar en vez
 * de aceptar basura en silencio. */
export function readFacesUnchecked(facesCanons, grid){
  const faces = createFieldReader(facesCanons, grid, true).run(3); // SURE_MARGIN está medido con este costo
  return {
    cells: faces.map(f => f.labels),
    doubtful: faces.map(f => { let n = 0; for (const m of f.margin) if (m < SURE_MARGIN) n++; return n; }),
  };
}
