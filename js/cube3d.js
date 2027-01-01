'use strict';
/* =========================================================
   CUBE3D — render y lectura de "baldosas" de cara para escaneo 3D.

   IMPORTANTE: esto NO cambia el formato del payload ni la criptografía.
   Una baldosa v2 contiene exactamente las MISMAS celdas de color que la
   cara correspondiente de la lámina plana (mismo pipeline
   payload→Reed-Solomon→colores). Lo único que se añade es un marco con
   marcas de orientación e identidad ALREDEDOR de la rejilla de datos, en
   una zona reservada que no toca ninguna celda de color.

   Al escanear las 6 caras, se reensambla el MISMO array de color-indices
   que produciría la lámina y se descifra con las funciones congeladas
   (colorIndicesToPayload → rsDecodeRawToPayload → tryDecryptPayload).
   ========================================================= */
import {
  PALETTE, FACE_ORDER, FACE_LABELS, SHARE_GRID, TIERS,
  capacityBytesForGrid, colorIndicesToPayload, rsDecodeRawToPayload, rsDecodeRawWithErasures,
  nearestPaletteIndex, hexToRgb, computeHomography, applyHomography,
  rsDecodeBlock, effectiveCapacityForGrid, RS_N, RS_K, RS_PARITY, RS_PARITY_HIGH,
} from './crypto.js';
import { classifyCellsAdaptive, fitAdaptiveModel, classifyWithModel } from './colorcluster.js';
import { readCubeByField, readFacesUnchecked, checkFace, proveReading, rankTiers } from './fieldcolor.js';

const PAL_RGB = PALETTE.map(hexToRgb);
/** Clasifica cada celda (RGB calibrado) a su índice de paleta y devuelve TAMBIÉN
 * la distancia² al color asignado. Esa distancia es la "sospecha": una celda bien
 * leída cae pegada a su color (distancia chica); una reventada por reflejo o
 * borrosa cae lejos de TODA la paleta (distancia grande) → candidata a borrón. */
function classifyWithDistance(rgbCells){
  const idx = new Array(rgbCells.length);
  const dist = new Float64Array(rgbCells.length);
  for (let i = 0; i < rgbCells.length; i++){
    const rgb = rgbCells[i]; let best = 0, bd = Infinity;
    for (let p = 0; p < PAL_RGB.length; p++){
      const c = PAL_RGB[p]; const d = (c[0]-rgb[0])**2 + (c[1]-rgb[1])**2 + (c[2]-rgb[2])**2;
      if (d < bd){ bd = d; best = p; }
    }
    idx[i] = best; dist[i] = bd;
  }
  return { idx, dist };
}

// Una celda solo es candidata a BORRÓN si su color queda CLARAMENTE lejos de toda
// la paleta (distancia² calibrada). Una celda bien leída cae casi pegada a su color
// (incluso una mal leída pero "confiada" cae sobre OTRO color de paleta, distancia
// chica). Solo el reflejo/desenfoque la empuja a tierra de nadie. Este umbral es la
// salvaguarda clave: sin él se marcarían celdas limpias y los borrones inventarían
// un descifrado falso (los síndromes se anularían por construcción). ~75²: muy por
// encima del ruido de una lectura limpia, muy por debajo de un blanco reventado.
const ERASURE_DIST_THRESHOLD = 5600;

/** Sospecha por byte del flujo raw a partir de la distancia por celda.
 *
 * Una celda REVENTADA por reflejo (centro del brillo) cae lejos de toda la paleta
 * (distancia > umbral) → marcable. Pero el BORDE del reflejo (penumbra) empuja
 * celdas a OTRO color de paleta: mal leídas pero con distancia chica, invisibles al
 * umbral. Como el reflejo es un blob CONTIGUO, esas celdas penumbra son vecinas de
 * las reventadas. Por eso se DILATA la marca: una celda es sospechosa si está
 * reventada O si toca (4-vecindad, dentro de su cara) a una reventada. Así se
 * captura toda la región dañada, no solo el núcleo. La sospecha del núcleo (la
 * distancia real) va más alta que la de la penumbra, para marcarla primero.
 * `dist` está en orden de caras (cada cara es un grid×grid contiguo). */
function byteSuspicionFromCellDist(dist, grid){
  const per = grid * grid, faces = Math.round(dist.length / per);
  const PENUMBRA = ERASURE_DIST_THRESHOLD * 0.5; // sospecha asignada a vecinos dilatados
  const cellSus = new Float64Array(dist.length);
  for (let f = 0; f < faces; f++){
    for (let r = 0; r < grid; r++) for (let c = 0; c < grid; c++){
      const gi = f * per + r * grid + c;
      if (dist[gi] < ERASURE_DIST_THRESHOLD) continue;
      if (dist[gi] > cellSus[gi]) cellSus[gi] = dist[gi]; // núcleo reventado
      // dilata a la 4-vecindad dentro de la MISMA cara (penumbra del blob)
      if (r > 0 && cellSus[gi - grid] < PENUMBRA) cellSus[gi - grid] = PENUMBRA;
      if (r < grid - 1 && cellSus[gi + grid] < PENUMBRA) cellSus[gi + grid] = PENUMBRA;
      if (c > 0 && cellSus[gi - 1] < PENUMBRA) cellSus[gi - 1] = PENUMBRA;
      if (c < grid - 1 && cellSus[gi + 1] < PENUMBRA) cellSus[gi + 1] = PENUMBRA;
    }
  }
  const nbytes = Math.ceil((dist.length * 3) / 8);
  const sus = new Float64Array(nbytes);
  for (let ci = 0; ci < cellSus.length; ci++){
    if (cellSus[ci] <= 0) continue;
    const b0 = (ci * 3) >> 3, b1 = (ci * 3 + 2) >> 3;
    if (cellSus[ci] > sus[b0]) sus[b0] = cellSus[ci];
    if (b1 !== b0 && cellSus[ci] > sus[b1]) sus[b1] = cellSus[ci];
  }
  return sus;
}

/** Variantes de paridad a probar para un grid dado al descifrar (no se sabe de
 * antemano si el cubo se generó con "alta corrección"): el nivel Pro admite la
 * variante normal y la de alta corrección; el resto solo la normal.
 * IMPORTANTE: se prueba primero la paridad ALTA. Los generadores Reed-Solomon
 * usados aquí son anidados (el de grado 16 incluye como factor al de grado 8),
 * así que un bloque codificado con paridad 16 también pasa, por construcción,
 * la verificación de paridad 8 — probar paridad 8 primero interpretaría mal
 * (en silencio, sin error) cualquier cubo de alta corrección. Un bloque
 * genuino de paridad 8 no satisface la verificación de paridad 16 por
 * casualidad, así que el orden inverso no tiene ese problema. */
function parityCandidatesForGrid(grid){
  return grid === TIERS.pro.grid ? [RS_PARITY_HIGH, RS_PARITY] : [RS_PARITY];
}

/* ---- Geometría normalizada de la baldosa (0..1 en ambos ejes) ---- */
const F = 0.07;            // grosor del marco negro exterior
const B = 0.10;            // banda de los finders (entre marco y datos)
const G = 0.03;            // separación entre finders y rejilla de datos
const DI = F + B + G;      // inset de la región de datos
const FINDER = 0.075;      // medio-lado aprox. de cada finder cuadrado
// Centros canónicos de los 4 finders, en orden [TL, TR, BR, BL].
const FINDER_CENTERS = [
  [F + B / 2, F + B / 2],          // TL
  [1 - F - B / 2, F + B / 2],      // TR
  [1 - F - B / 2, 1 - F - B / 2],  // BR  (vacío en orientación canónica)
  [F + B / 2, 1 - F - B / 2],      // BL
];
// En canónico: TL, TR, BL son negros; BR es blanco (el "vacío" marca rotación).
const CANONICAL_DARK = [true, true, false, true]; // por índice [TL,TR,BR,BL]
// 3 bits de identidad de cara (0..5), en la banda superior entre TL y TR.
const ID_BIT_X = [0.42, 0.50, 0.58];
const ID_BIT_Y = F + B / 2;

// Puntos de la banda blanca sin marcas (izquierda, derecha, abajo).
const BAND_POINTS = [[F + B / 2, 0.35], [F + B / 2, 0.65], [1 - F - B / 2, 0.35], [1 - F - B / 2, 0.65], [0.35, 1 - F - B / 2], [0.65, 1 - F - B / 2]];

export const FACE_COUNT = 6;

function tilePxForGrid(grid){
  // Apunta a ~8px por celda de datos; la región de datos ocupa (1-2*DI) del lado.
  const dataSpan = 1 - 2 * DI;
  return Math.max(360, Math.ceil((grid * 8) / dataSpan));
}

/** Extrae las grid*grid celdas de color de una cara concreta del array completo. */
export function faceSliceFromColorIndices(colorIndices, grid, faceIndex){
  const per = grid * grid;
  return colorIndices.slice(faceIndex * per, (faceIndex + 1) * per);
}

/* ---- Render de una baldosa v2 ---- */
export function drawFaceTileV2(canvas, faceCells, grid, faceIndex){
  const px = tilePxForGrid(grid);
  canvas.width = px; canvas.height = px;
  const ctx = canvas.getContext('2d');
  const N = v => v * px; // normalizado → píxeles

  // Fondo blanco + marco negro grueso.
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = '#0A0A0A';
  ctx.fillRect(0, 0, px, N(F));
  ctx.fillRect(0, px - N(F), px, N(F));
  ctx.fillRect(0, 0, N(F), px);
  ctx.fillRect(px - N(F), 0, N(F), px);

  // Finders: TL, TR, BL negros; BR vacío.
  const half = N(FINDER) / 2;
  FINDER_CENTERS.forEach(([cx, cy], i) => {
    if (!CANONICAL_DARK[i]) return;
    ctx.fillStyle = '#0A0A0A';
    ctx.fillRect(N(cx) - half, N(cy) - half, N(FINDER), N(FINDER));
  });

  // Identidad de cara (3 bits, MSB primero).
  for (let b = 0; b < 3; b++){
    const bit = (faceIndex >> (2 - b)) & 1;
    ctx.fillStyle = bit ? '#0A0A0A' : '#ffffff';
    const s = N(FINDER) * 0.7;
    ctx.fillRect(N(ID_BIT_X[b]) - s / 2, N(ID_BIT_Y) - s / 2, s, s);
  }
  // Marca de borde alrededor de los bits para que se distingan del blanco del fondo.
  ctx.strokeStyle = '#0A0A0A'; ctx.lineWidth = 1;
  for (let b = 0; b < 3; b++){
    const s = N(FINDER) * 0.7;
    ctx.strokeRect(N(ID_BIT_X[b]) - s / 2, N(ID_BIT_Y) - s / 2, s, s);
  }

  // Rejilla de datos (idéntica a la cara de la lámina).
  const dataSpan = 1 - 2 * DI;
  const cellN = dataSpan / grid;
  let idx = 0;
  for (let r = 0; r < grid; r++){
    for (let c = 0; c < grid; c++){
      const colorIdx = faceCells[idx++] || 0;
      ctx.fillStyle = PALETTE[colorIdx];
      ctx.fillRect(
        N(DI + c * cellN), N(DI + r * cellN),
        Math.ceil(N(cellN)) + 1, Math.ceil(N(cellN)) + 1
      );
    }
  }
  // Etiqueta legible para humanos (fuera de la zona de datos, no afecta la lectura).
  ctx.fillStyle = '#0A0A0A'; ctx.font = `600 ${Math.round(px*0.03)}px monospace`;
  ctx.textAlign = 'center';
  ctx.fillText(FACE_LABELS[FACE_ORDER[faceIndex]], px / 2, px - N(F) / 2 + Math.round(px*0.01));
  ctx.textAlign = 'left';
  return px;
}

/** Disposición de la hoja imprimible de 6 caras (2 columnas × 3 filas). */
export function sheetLayout(grid){
  const tile = tilePxForGrid(grid);
  const pad = Math.round(tile * 0.12);
  const cols = 2, rows = 3;
  return { tile, pad, cols, rows, width: pad + cols * (tile + pad), height: pad + rows * (tile + pad) };
}

/** Renderiza las 6 baldosas (en FACE_ORDER) a partir del array completo de colores. */
export function renderAllFaceTilesV2(colorIndices, grid){
  const tiles = [];
  for (let f = 0; f < FACE_COUNT; f++){
    const cells = faceSliceFromColorIndices(colorIndices, grid, f);
    const canvas = document.createElement('canvas');
    drawFaceTileV2(canvas, cells, grid, f);
    tiles.push(canvas);
  }
  return tiles;
}

/* ---- Lectura de una baldosa desde una imagen/cuadro ----
   `corners`: las 4 esquinas de la baldosa en el espacio de la imagen, en
   orden [TL, TR, BR, BL] (las del cuadro guía). `sample(nx,ny)` mapea un
   punto normalizado canónico al espacio de la imagen vía homografía. */
function makeSampler(ctxData, w, h, corners){
  const canonical = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const H = computeHomography(canonical, corners);
  const one = (nx, ny) => {
    let [px, py] = applyHomography(H, nx, ny);
    px = Math.max(0, Math.min(w - 1, Math.round(px)));
    py = Math.max(0, Math.min(h - 1, Math.round(py)));
    const i = (py * w + px) * 4;
    return [ctxData[i], ctxData[i + 1], ctxData[i + 2]];
  };
  // Muestreo promediado sobre una pequeña vecindad normalizada (3×3). Es clave
  // para la cámara: un solo píxel es muy sensible al desenfoque y al ruido, así
  // que promediar estabiliza tanto la detección de marcas como la lectura.
  one.avg = (nx, ny, halfN) => {
    if (!halfN) return one(nx, ny);
    let r = 0, g = 0, b = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++){
      const p = one(nx + dx * halfN, ny + dy * halfN);
      r += p[0]; g += p[1]; b += p[2]; n++;
    }
    return [r / n, g / n, b / n];
  };
  return one;
}
function rotPoint(nx, ny, k){
  // Rota (nx,ny) en pasos de 90° alrededor del centro (0.5,0.5). k horario.
  let x = nx - 0.5, y = ny - 0.5;
  for (let i = 0; i < k; i++){ const nxr = -y, nyr = x; x = nxr; y = nyr; }
  return [x + 0.5, y + 0.5];
}
/** Rota (nx,ny) un ángulo arbitrario `deg` (grados) alrededor del centro. Para
 * deg = k*90 coincide exactamente con rotPoint(.,.,k). */
function rotPointDeg(nx, ny, deg){
  const t = deg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
  const x = nx - 0.5, y = ny - 0.5;
  return [0.5 + x * c - y * s, 0.5 + x * s + y * c];
}
function luma(rgb){ return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]; }
const DARK_LUMA = 110;
function isDark(rgb, thr = DARK_LUMA){ return luma(rgb) < thr; }

/* ---- API para escaneo en vivo: detección barata + warp + multi-capacidad ---- */

/** Detecta solo orientación e identidad (sin muestrear toda la rejilla). Barato
 * para correr cada frame de la cámara. Devuelve {ok, faceIndex, rotation}. */
// Factores de "achicado": a mano, casi nadie llena el recuadro guía exacto —
// la cara real suele quedar algo más chica y centrada dentro de él. Antes
// detectTile asumía cara=guide al pie de la letra, así que un encuadre normal
// (90-95%) hacía que los puntos de revisión del marco cayeran fuera de la
// cara real (en el papel blanco) y la detección fallaba por completo —
// nunca llegaba a refineTileCorners, que sí tolera bien ese rango.
// Factores de escala de la cara respecto al recuadro guía. <1: la cara queda más
// chica y centrada (lo típico a mano con papel, que deja margen blanco). >1: la
// cara DESBORDA la guía — pasa en el CUBO FÍSICO, donde la cara impresa va pegada
// al borde y la llenas sin margen, así que ocupa más que la guía. Sin los factores
// >1 esos encuadres no se detectaban (la cara llenaba el cuadro y los puntos de
// chequeo del marco caían dentro de la zona de datos). Se ordenan de lo más común
// (≈1) a lo extremo para retornar rápido en el caso normal.
const DETECT_SHRINKS = [1, 0.97, 1.05, 0.94, 1.1, 0.91, 1.15, 0.88, 1.2, 0.85];
// Ángulos finos (grados) que se prueban ADEMÁS de los 4 múltiplos de 90°. El
// usuario tiene mal pulso: a mano la cara entra girada unos grados y antes la
// detección fallaba en seco (los puntos de chequeo del marco/finders, lejos del
// centro, se salían de su sitio con ~5° de giro). Con esta tolerancia "agarra"
// mucho más fácil; el giro residual exacto lo corrige refineTileCorners después,
// así que `rotation` sigue siendo el múltiplo de 90° (k). Se prueba 0° primero
// para que un encuadre recto retorne de inmediato (coste casi nulo en ese caso).
const DETECT_FINE_DEG = [0, -6, 6];

// Corrimientos del CENTRO de la baldosa respecto a la guía (fracción del lado).
// Un cubo físico con el margen blanco cortado DESIGUAL alrededor del marco deja la
// baldosa impresa descentrada dentro de la cara: solo escalas concéntricas nunca la
// encuentran (medido: margen 2%/8% → no detecta, o detecta la cara equivocada).
// (0,0) primero: el caso bien centrado (papel/pantalla) retorna igual de rápido.
const DETECT_OFFSETS = [0, -0.04, 0.04, -0.08, 0.08];

// Escalas y giros EXTRA, solo para el segundo intento. Un cubo con bordes gruesos
// encuadrado por su contorno deja la baldosa mucho más chica que la guía.
const FAR_SHRINKS = [0.82, 0.79, 0.76, 0.73, 0.70, 0.67, 0.64];
const FAR_FINE_DEG = [0, -6, 6];
const WIDE_FINE_DEG = [-12, 12];

/** Umbral oscuro/claro propio de la escena: punto medio entre lo más oscuro y lo
 * más claro dentro de la guía, con la holgura que se exige a cada marca (así el ruido
 * o una textura cualquiera no pasan por marcas). null = no hay contraste. */
function sceneDarkThreshold(sample){
  const v = [];
  for (let y = 0; y < 28; y++) for (let x = 0; x < 28; x++) v.push(luma(sample((x + 0.5) / 28, (y + 0.5) / 28)));
  v.sort((a, b) => a - b);
  const lo = v[(v.length * 0.05) | 0], hi = v[(v.length * 0.93) | 0];
  return hi - lo < 45 ? null : { thr: lo + (hi - lo) * 0.5, guard: (hi - lo) * 0.12 };
}

/** Busca la baldosa dentro del recuadro guía. El primer intento es exactamente el
 * de siempre (umbral fijo, mismas escalas y giros), así que lo que ya se detectaba
 * se detecta igual y al mismo costo. Solo si no encuentra nada prueba con el umbral
 * de la escena (un velo de luz sobre acrílico aclara el negro del marco; la luz
 * pobre oscurece el blanco) y con baldosas más chicas o más giradas. Esos intentos
 * extra exigen además ver la banda blanca, para no inventar caras. */
export function detectTile(data, w, h, corners){
  const sample = makeSampler(data, w, h, corners);
  const first = searchTile(sample, corners, DARK_LUMA, 0, DETECT_SHRINKS, DETECT_FINE_DEG);
  // Sobre un cuerpo NEGRO casi cualquier punto "es marco": el primer cuadro que
  // cumple puede ser mayor que la baldosa. Si en él no se ve la banda blanca se sigue
  // buscando uno mejor, pero sin perder este (sombra sobre la banda, por ejemplo).
  if (first.ok && first.band) return first;
  const scene = sceneDarkThreshold(sample);
  if (!scene) return first;
  const { thr, guard } = scene;
  if (Math.abs(thr - DARK_LUMA) > 12){
    const adapted = searchTile(sample, corners, thr, guard, DETECT_SHRINKS, DETECT_FINE_DEG);
    if (adapted.ok) return adapted;
  }
  const far = searchTile(sample, corners, thr, guard, FAR_SHRINKS, FAR_FINE_DEG);
  if (far.ok || first.ok) return far.ok ? far : first;
  return searchTile(sample, corners, thr, guard, DETECT_SHRINKS, WIDE_FINE_DEG);
}

/** `guard` = 0 reproduce la búsqueda de siempre. Con guard > 0 cada marca debe
 * separarse del umbral al menos eso y la banda blanca tiene que verse. */
function searchTile(sample, corners, darkThr, guard, shrinks, fineDegs){
  let fallback = null;
  const MARK = 0.012; // radio normalizado para promediar marcas (estabiliza con cámara)
  const gsize = Math.hypot(corners[1][0] - corners[0][0], corners[1][1] - corners[0][1]);
  const gcx = (corners[0][0] + corners[2][0]) / 2, gcy = (corners[0][1] + corners[2][1]) / 2;
  for (let k = 0; k < 4; k++){
    for (const fine of fineDegs){
      const rot = (nx, ny) => rotPointDeg(nx, ny, k * 90 + fine);
      for (const s of shrinks){
        for (const ty of DETECT_OFFSETS){
          for (const tx of DETECT_OFFSETS){
            // baldosa candidata: guía escalada s y corrida (tx,ty); las marcas se
            // muestrean en su posición dentro de ESA baldosa. Chequeos con salida
            // temprana: la mayoría de candidatos mueren en la primera marca.
            const at = (nx, ny) => [0.5 + (nx - 0.5) * s + tx, 0.5 + (ny - 0.5) * s + ty];
            let ok = true;
            for (let i = 0; i < 4 && ok; i++){
              const [px, py] = at(FINDER_CENTERS[i][0], FINDER_CENTERS[i][1]);
              const [rx, ry] = rot(px, py);
              const lum = luma(sample.avg(rx, ry, MARK));
              if (CANONICAL_DARK[i] ? lum >= darkThr - guard : lum < darkThr + guard) ok = false;
            }
            if (!ok) continue;
            for (const [fx, fy] of [[0.5, F / 2], [0.5, 1 - F / 2], [F / 2, 0.5], [1 - F / 2, 0.5]]){
              const [px, py] = at(fx, fy);
              const [rx, ry] = rot(px, py);
              if (!isDark(sample.avg(rx, ry, MARK), darkThr - guard)){ ok = false; break; }
            }
            if (!ok) continue;
            let bandSeen = 0;
            for (const [bx, by] of BAND_POINTS){
              const [px, py] = at(bx, by); const [rx, ry] = rot(px, py);
              if (!isDark(sample.avg(rx, ry, MARK), darkThr + guard)) bandSeen++;
            }
            if (guard && bandSeen < BAND_POINTS.length) continue;
            const band = bandSeen >= 4;
            if (!band && fallback) continue;
            // NOTA: aquí hubo un filtro anti-falso-positivo de "banda blanca" (v28/v29)
            // que en la cámara real dificultaba detectar el cubo (sombras/luz). Se
            // QUITÓ a pedido del usuario: una detección fantasma ocasional es inocua
            // porque las compuertas de captura (identidad estable sobre la baldosa
            // enderezada + comparación por CONTENIDO) impiden capturar basura.
            let faceIndex = 0;
            for (let b = 0; b < 3; b++){
              const [px, py] = at(ID_BIT_X[b], ID_BIT_Y);
              const [rx, ry] = rot(px, py);
              faceIndex = (faceIndex << 1) | (isDark(sample.avg(rx, ry, MARK), darkThr) ? 1 : 0);
            }
            if (faceIndex < 0 || faceIndex >= FACE_COUNT) continue;
            // Cuadro REAL de la baldosa encontrada (en píxeles de la imagen): la guía
            // escalada y corrida. refineTileCorners parte de aquí en vez de la guía
            // cruda, clave con el margen de corte desigual del cubo físico.
            const half = gsize * s / 2, ox = tx * gsize, oy = ty * gsize;
            const tileCorners = [
              [gcx - half + ox, gcy - half + oy], [gcx + half + ox, gcy - half + oy],
              [gcx + half + ox, gcy + half + oy], [gcx - half + ox, gcy + half + oy],
            ];
            const found = { ok: true, faceIndex, rotation: k, corners: tileCorners, band };
            if (band) return found;
            fallback = found;
          }
        }
      }
    }
  }
  return fallback || { ok: false };
}

/** Endereza la baldosa a un cuadrado canónico (sin rotación) para muestrear
 * después a cualquier capacidad. Devuelve { data, size }. */
export function warpToCanonical(data, w, h, corners, rotation, outSize = 600){
  const H = computeHomography([[0, 0], [1, 0], [1, 1], [0, 1]], corners);
  const out = new Uint8ClampedArray(outSize * outSize * 4);
  // El giro de 90°·rotation es una transformación afín: se saca de tres puntos.
  const o = rotPoint(0, 0, rotation), ux = rotPoint(1, 0, rotation), uy = rotPoint(0, 1, rotation);
  const ax = ux[0] - o[0], ay = ux[1] - o[1], bx = uy[0] - o[0], by = uy[1] - o[1];
  for (let oy = 0, di = 0; oy < outSize; oy++){
    const v = oy / outSize;
    for (let ox = 0; ox < outSize; ox++, di += 4){
      const u = ox / outSize, x = o[0] + ax * u + bx * v, y = o[1] + ay * u + by * v;
      const q = H[6] * x + H[7] * y + H[8];
      const px = Math.max(0, Math.min(w - 1, Math.round((H[0] * x + H[1] * y + H[2]) / q)));
      const py = Math.max(0, Math.min(h - 1, Math.round((H[3] * x + H[4] * y + H[5]) / q)));
      const i = (py * w + px) * 4;
      out[di] = data[i]; out[di + 1] = data[i + 1]; out[di + 2] = data[i + 2]; out[di + 3] = 255;
    }
  }
  return { data: out, size: outSize };
}

/* ---- Afinado de esquinas reales de la baldosa (clave para la cámara) ----
   La detección es tolerante (marcas grandes y promediadas), así que valida la
   cara aunque no llene exacto el recuadro guía; pero entonces la rejilla de datos
   se muestrea corrida y la lectura sale basura. Aquí localizamos el marco negro.

   IMPORTANTE — por qué se ancla en el borde INTERIOR del marco y no el exterior:
   el borde exterior (transición fondo→marco) solo es fiable si el fondo es claro
   (papel). Al escanear desde una PANTALLA, o sobre una mesa/sombra oscura, el
   fondo es oscuro y se funde con el marco negro: buscar "la primera racha oscura
   desde fuera" agarraba el FONDO, no el marco, y disparaba la baldosa a ~1.22× su
   tamaño real → la rejilla de datos quedaba descuadrada y TODA la lectura salía
   basura (causa real del fallo crónico de escaneo). El borde INTERIOR del marco
   (transición marco-negro → banda-blanca interior) es invariante a lo que haya
   fuera: la banda blanca siempre está ahí. Desde ese cuadro interior (posición
   canónica conocida [F,1-F]) se reconstruyen las esquinas exteriores por
   homografía exacta. */

function lumaAt(data, w, x, y){ const i = ((y | 0) * w + (x | 0)) * 4; return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]; }

/** Camina desde (x0,y0) en pasos (dx,dy) y devuelve el BORDE INTERIOR del marco:
 * el punto donde, tras una racha oscura de al menos `minDark` (el marco, que
 * puede venir fundido con un fondo oscuro), reaparece la banda BLANCA interior
 * (racha clara de al menos `minLight`). Cualquier racha clara ANTERIOR al marco
 * (papel del fondo) se ignora. Así el resultado no depende de si el exterior de
 * la baldosa es claro u oscuro.
 *
 * `sMin`/`sMax` (opcionales) acotan DÓNDE puede caer la transición aceptada, en
 * pasos desde el arranque. Los necesita el CUBO FÍSICO: alrededor del marco queda
 * un margen blanco de corte y, más afuera, las otras caras del cubo (oscuras o de
 * colores). Sin ventana, la transición fondo-oscuro → margen-blanco se confunde
 * con marco → banda y el afinado ancla en el borde del corte (medido: canónica
 * corrida, identidad ilegible). Una transición demasiado temprana se DESCARTA y
 * se sigue caminando en busca del marco real. */
function scanInnerFrameEdge(data, w, h, x0, y0, dx, dy, steps, thr, minDark, minLight, sMin = 0, sMax = Infinity){
  let dark = 0, frameSeen = false, lightStart = -1, light = 0;
  for (let s = 0; s < steps; s++){
    const x = x0 + dx * s, y = y0 + dy * s;
    if (x < 0 || x >= w || y < 0 || y >= h){ if (!frameSeen) dark = 0; continue; }
    if (lumaAt(data, w, x, y) < thr){
      dark++; light = 0; lightStart = -1;
      if (dark >= minDark) frameSeen = true;
    } else if (frameSeen){
      if (lightStart < 0) lightStart = s;
      if (lightStart < sMin){
        // Transición antes de la ventana: era fondo→margen de corte, no el marco.
        frameSeen = false; dark = 0; light = 0; lightStart = -1;
        continue;
      }
      if (lightStart > sMax) return null;
      if (++light >= minLight) return [x0 + dx * lightStart, y0 + dy * lightStart];
    } else {
      dark = 0; // racha clara previa al marco (fondo de papel): se ignora
    }
  }
  return null;
}

/** Mínimos cuadrados. mode 'xy': x=a*y+b (aristas verticales); 'yx': y=a*x+b. */
function fitLine(points, mode){
  const u = points.map(p => mode === 'xy' ? p[1] : p[0]);
  const v = points.map(p => mode === 'xy' ? p[0] : p[1]);
  const n = u.length; let su = 0, sv = 0, suu = 0, suv = 0;
  for (let i = 0; i < n; i++){ su += u[i]; sv += v[i]; suu += u[i] * u[i]; suv += u[i] * v[i]; }
  const den = n * suu - su * su;
  if (Math.abs(den) < 1e-6) return null;
  const a = (n * suv - su * sv) / den;
  return [a, (sv - a * su) / n]; // v = a*u + b
}

/** Ajuste de recta ROBUSTO: descarta atípicos iterativamente. Lo necesita la
 * detección del borde interior porque un finder o un bit de identidad que caiga
 * bajo una línea de barrido (cuando la baldosa está girada/encogida respecto al
 * guide) fusiona su negro con el del marco y empuja ESE punto hacia dentro. Esos
 * atípicos son minoría y siempre apuntan hacia el centro, así que basta con
 * quitar el de mayor residual mientras supere `tol` y queden ≥3 puntos. */
function fitLineRobust(points, mode, tol){
  let pts = points.slice();
  let line = fitLine(pts, mode);
  if (!line) return null;
  while (pts.length > 3){
    let worst = -1, worstRes = 0;
    for (let i = 0; i < pts.length; i++){
      const u = mode === 'xy' ? pts[i][1] : pts[i][0];
      const v = mode === 'xy' ? pts[i][0] : pts[i][1];
      const res = Math.abs(v - (line[0] * u + line[1]));
      if (res > worstRes){ worstRes = res; worst = i; }
    }
    if (worstRes <= tol) break;
    pts.splice(worst, 1);
    line = fitLine(pts, mode);
    if (!line) return null;
  }
  return line;
}

/** Intersección de una arista vertical (x=aL*y+bL) con una horizontal (y=aT*x+bT). */
function intersect(vert, horz){
  const [aL, bL] = vert, [aT, bT] = horz;
  const denom = 1 - aL * aT;
  if (Math.abs(denom) < 1e-6) return null;
  const x = (aL * bT + bL) / denom;
  return [x, aT * x + bT];
}

/** Afina las 4 esquinas de la baldosa por detección de bordes del marco. Devuelve
 * las esquinas originales si algo no cuadra (nunca empeora la captura).
 * SOLO DIAGNÓSTICO: incluye en el resultado por qué se aceptó o se descartó el
 * afinado (`reason`), para poder ver en una foto real si esta etapa está
 * funcionando o cayendo siempre al fallback (que es mucho menos preciso). */
export function refineTileCornersDebug(data, w, h, corners, rotation, opts = {}){
  const first = refineCornersOnce(data, w, h, corners, rotation, opts);
  if (first.refined || first.reason === 'ya-alineado' || !opts.trustCorners) return first;
  // Sobre un cuerpo NEGRO de borde grueso la detección puede dar un cuadro mayor que
  // la baldosa: los puntos de "blanco" caen en el marco y el umbral sale tan bajo que
  // ni el negro es oscuro. Se repite con el blanco real de la escena.
  const sample = makeSampler(data, w, h, corners), v = [];
  for (let y = 0; y < 28; y++) for (let x = 0; x < 28; x++) v.push(luma(sample((x + 0.5) / 28, (y + 0.5) / 28)));
  v.sort((a, b) => a - b);
  const second = refineCornersOnce(data, w, h, corners, rotation, { ...opts, whiteLuma: v[(v.length * 0.93) | 0] });
  return second.refined ? second : first;
}

function refineCornersOnce(data, w, h, corners, rotation, opts){
  const square = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const H = computeHomography(square, corners);
  const tileSpan = Math.hypot(corners[1][0] - corners[0][0], corners[1][1] - corners[0][1]);
  if (!tileSpan) return { corners, refined: false, reason: 'sin-span' };
  // Umbral oscuro relativo a la exposición (mitad del blanco de la banda).
  const whiteSamples = [[F + B / 2, 0.5], [1 - F - B / 2, 0.5]].map(([nx, ny]) => {
    const [rx, ry] = rotPoint(nx, ny, rotation);
    const [px, py] = applyHomography(H, rx, ry);
    return lumaAt(data, w, Math.max(0, Math.min(w - 1, Math.round(px))), Math.max(0, Math.min(h - 1, Math.round(py))));
  });
  const thr = opts.whiteLuma ? opts.whiteLuma * 0.6 : Math.max(...whiteSamples, 60) * 0.55;
  const margin = tileSpan * 0.14;             // arranca fuera del guide
  const steps = Math.round(tileSpan * 0.45);  // alcance del barrido (atraviesa marco→banda)
  const minDark = Math.max(4, Math.round(F * tileSpan * 0.45));  // ~mitad del grosor del marco
  // Con esquinas CONFIABLES (vienen de detectTile con escala+corrimiento, no de la
  // guía cruda), DOS filtros distinguen el marco real del margen blanco de corte
  // del cubo físico (fondo-oscuro→margen se confunde con marco→banda):
  //  · ventana posicional: el borde interior cae cerca de margin + F·span; las
  //    transiciones más tempranas (el corte) se descartan y se sigue caminando.
  //  · racha blanca LARGA: tras el marco viene la banda entera (≈B·span); se exige
  //    ~55% de B, que un margen de corte típico no alcanza. Cubre el caso en que la
  //    cuantización de la detección (pasos de 4%) mete el corte dentro de la ventana.
  // Sin esquinas confiables (compatibilidad) ambos filtros quedan apagados.
  const minLight = opts.trustCorners
    ? Math.max(6, Math.round(B * tileSpan * 0.55))
    : Math.max(4, Math.round(B * tileSpan * 0.12));
  const sMin = opts.trustCorners ? Math.round(margin + tileSpan * 0.02) : 0;
  const sMax = opts.trustCorners ? Math.round(margin + (F + B) * tileSpan) : Infinity;
  // Posiciones de barrido en BANDA BLANCA limpia. En los bordes sup/inf se evitan
  // los finders (esquinas) y los 3 bits de identidad (centro, x≈0.394–0.606); en
  // izq/der solo hay finders en las esquinas. Se toman VARIAS posiciones por arista
  // para que, si la baldosa girada/encogida desliza un finder bajo alguna columna,
  // ese punto atípico quede en minoría y lo descarte el ajuste robusto de recta.
  const fracsLR = [0.25, 0.35, 0.45, 0.55, 0.65, 0.75];
  const fracsTB = [0.22, 0.28, 0.34, 0.66, 0.72, 0.78];
  // Caja aproximada del guide (ejes de la imagen).
  const xL0 = corners[0][0], xR0 = corners[1][0], yT0 = corners[0][1], yB0 = corners[3][1];
  const lerp = (a, b, t) => a + (b - a) * t;

  const leftPts = [], rightPts = [], topPts = [], botPts = [];
  for (const t of fracsLR){
    const y = lerp(yT0, yB0, t);
    const pL = scanInnerFrameEdge(data, w, h, xL0 - margin, y, 1, 0, steps, thr, minDark, minLight, sMin, sMax);
    const pR = scanInnerFrameEdge(data, w, h, xR0 + margin, y, -1, 0, steps, thr, minDark, minLight, sMin, sMax);
    if (pL) leftPts.push(pL); if (pR) rightPts.push(pR);
  }
  for (const t of fracsTB){
    const x = lerp(xL0, xR0, t);
    const pT = scanInnerFrameEdge(data, w, h, x, yT0 - margin, 0, 1, steps, thr, minDark, minLight, sMin, sMax);
    const pB = scanInnerFrameEdge(data, w, h, x, yB0 + margin, 0, -1, steps, thr, minDark, minLight, sMin, sMax);
    if (pT) topPts.push(pT); if (pB) botPts.push(pB);
  }
  const counts = { left: leftPts.length, right: rightPts.length, top: topPts.length, bot: botPts.length };
  if (leftPts.length < 3 || rightPts.length < 3 || topPts.length < 3 || botPts.length < 3){
    return { corners, refined: false, reason: 'pocos-bordes', counts, thr: Math.round(thr) };
  }
  const tol = Math.max(3, tileSpan * 0.012); // ~7px en muestreo de 720: separa el ruido sub-px de un finder (decenas de px)
  const left = fitLineRobust(leftPts, 'xy', tol), right = fitLineRobust(rightPts, 'xy', tol);
  const top = fitLineRobust(topPts, 'yx', tol), bot = fitLineRobust(botPts, 'yx', tol);
  if (!left || !right || !top || !bot) return { corners, refined: false, reason: 'ajuste-de-recta-fallo', counts };
  // Esquinas del BORDE INTERIOR del marco [TL,TR,BR,BL] (cuadro canónico [F,1-F]).
  const inner = [intersect(left, top), intersect(right, top), intersect(right, bot), intersect(left, bot)];
  for (const c of inner){ if (!c) return { corners, refined: false, reason: 'sin-interseccion', counts }; }
  // Del borde interior (canónico [F,1-F]) a las esquinas EXTERIORES de la baldosa
  // (canónico [0,1]) por homografía exacta — tolera perspectiva leve sin suponer
  // marco simétrico, y es independiente del fondo exterior.
  const innerCanon = [[F, F], [1 - F, F], [1 - F, 1 - F], [F, 1 - F]];
  const Hci = computeHomography(innerCanon, inner); // canónico → imagen
  const refined = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([sx, sy]) => applyHomography(Hci, sx, sy));
  for (const c of refined){
    if (!c || !isFinite(c[0]) || !isFinite(c[1])) return { corners, refined: false, reason: 'sin-interseccion', counts };
    const [x, y] = c;
    if (x < -w || x > 2 * w || y < -h || y > 2 * h) return { corners, refined: false, reason: 'esquina-fuera-de-rango', counts };
  }
  // Cordura: el área afinada debe parecerse a la del guide (no colapsada ni gigante).
  const refSpan = Math.hypot(refined[1][0] - refined[0][0], refined[1][1] - refined[0][1]);
  const spanRatio = refSpan / tileSpan;
  if (refSpan < tileSpan * 0.5 || refSpan > tileSpan * 1.6){
    return { corners, refined: false, reason: 'tamano-fuera-de-rango', counts, spanRatio: +spanRatio.toFixed(2) };
  }
  // Zona muerta estrecha: salta solo correcciones a nivel de ruido (~0.8px de la
  // detección de bordes) en caras ya bien encuadradas, pero permite corregir
  // perspectiva/desalineación real (varios px). Ajustada al muestreo de 720px,
  // donde el afinado es lo bastante preciso para que perspectivas leves del grid
  // Pro (las que más sufren) se corrijan en vez de bloquearse.
  let maxShift = 0;
  for (let i = 0; i < 4; i++) maxShift = Math.max(maxShift, Math.hypot(refined[i][0] - corners[i][0], refined[i][1] - corners[i][1]));
  if (maxShift < tileSpan * 0.003){
    return { corners, refined: false, reason: 'ya-alineado', counts, maxShift: Math.round(maxShift) };
  }
  return { corners: refined, refined: true, reason: 'ok', counts, maxShift: Math.round(maxShift), spanRatio: +spanRatio.toFixed(2) };
}

/** Afina las 4 esquinas de la baldosa por detección de bordes del marco. Devuelve
 * las esquinas originales si algo no cuadra (nunca empeora la captura).
 * opts.trustCorners: las esquinas vienen de detectTile (escala+corrimiento ya
 * resueltos) → activa la ventana anti margen-de-corte del cubo físico. */
export function refineTileCorners(data, w, h, corners, rotation, opts){
  return refineTileCornersDebug(data, w, h, corners, rotation, opts).corners;
}

/** Promedia el RGB sobre una caja centrada (en coordenadas normalizadas) del lienzo canónico. */
function avgCanonRegion(data, size, cx, cy, halfN){
  const x0 = Math.max(0, Math.floor((cx - halfN) * size));
  const x1 = Math.min(size - 1, Math.ceil((cx + halfN) * size));
  const y0 = Math.max(0, Math.floor((cy - halfN) * size));
  const y1 = Math.min(size - 1, Math.ceil((cy + halfN) * size));
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++){
    const i = (y * size + x) * 4; r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
  }
  return n ? [r / n, g / n, b / n] : [0, 0, 0];
}

function med1(arr){ arr.sort((a, b) => a - b); const m = arr.length >> 1; return arr.length % 2 ? arr[m] : (arr[m - 1] + arr[m]) / 2; }

/** Como avgCanonRegion, pero MEDIANA por canal en vez de media. Es la clave para
 * tolerar REFLEJOS de luz (brillo especular): un reflejo revienta a blanco una
 * MINORÍA de los píxeles de la celda; la media los arrastra hacia el blanco y
 * cambia el color leído, pero la mediana los descarta mientras el color real siga
 * siendo mayoría (<50% de la celda reflejada). En una celda limpia y uniforme la
 * mediana es idéntica a la media, así que las hojas pixel-perfect no cambian. */
function medianCanonRegion(data, size, cx, cy, halfN){
  const x0 = Math.max(0, Math.floor((cx - halfN) * size));
  const x1 = Math.min(size - 1, Math.ceil((cx + halfN) * size));
  const y0 = Math.max(0, Math.floor((cy - halfN) * size));
  const y1 = Math.min(size - 1, Math.ceil((cy + halfN) * size));
  const rs = [], gs = [], bs = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++){
    const i = (y * size + x) * 4; rs.push(data[i]); gs.push(data[i + 1]); bs.push(data[i + 2]);
  }
  return rs.length ? [med1(rs), med1(gs), med1(bs)] : [0, 0, 0];
}

/** Combina varios lienzos canónicos (mismo tamaño) en uno, resistente a REFLEJOS
 * y a ruido. Es el arma principal contra el reflejo en vivo.
 *
 * Idea clave: un reflejo especular solo SUMA brillo, nunca lo quita. Y como el
 * brillo se desliza con el pulso de la mano, un mismo punto de la cara solo está
 * reflejado en una minoría de los cuadros. Así que por cada píxel ordenamos los
 * cuadros por luminancia, DESCARTAMOS el ~40% más brillante (los reflejados) y
 * promediamos el resto (el color real, con el ruido de sensor promediado). El
 * descarte es por LUMINANCIA del píxel completo (no por canal) para no torcer el
 * tono de los cuadros que sí conservamos.
 *
 * En cuadros limpios sin reflejo todos valen casi lo mismo, así que el resultado
 * es esencialmente la media y no degrada nada (un leve oscurecimiento uniforme
 * que la calibración negro→10/blanco→255 reabsorbe). Cada cuadro se endereza de
 * forma independiente al mismo lienzo canónico, así que están alineados aunque la
 * mano se moviera entre cuadros. */
export function combineCanonicalFrames(canons){
  const list = canons.filter(Boolean);
  if (!list.length) throw new Error('No hay cuadros para combinar.');
  if (list.length === 1) return list[0];
  const size = list[0].size, n = list.length;
  const keep = Math.max(1, Math.round(n * 0.6)); // conserva el 60% más oscuro
  const out = new Uint8ClampedArray(size * size * 4);
  const order = new Array(n);
  for (let p = 0; p < size * size; p++){
    const i = p * 4;
    for (let k = 0; k < n; k++){
      const d = list[k].data;
      order[k] = { l: 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2], r: d[i], g: d[i + 1], b: d[i + 2] };
    }
    order.sort((a, b) => a.l - b.l);
    let r = 0, g = 0, b = 0;
    for (let k = 0; k < keep; k++){ r += order[k].r; g += order[k].g; b += order[k].b; }
    out[i] = r / keep; out[i + 1] = g / keep; out[i + 2] = b / keep; out[i + 3] = 255;
  }
  return { data: out, size };
}

/** Mediana por canal de una lista de muestras RGB. Rechaza puntos atípicos
 * (p. ej. una banda blanca manchada de tinta o un finder mal recortado) sin
 * dejar que arrastren el promedio, cosa que sí hacía la media aritmética. */
function medianRgb(samples){
  const ch = c => { const v = samples.map(s => s[c]).sort((a, b) => a - b); const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
  return [ch(0), ch(1), ch(2)];
}

/** Blanco de referencia: muestrea las bandas IZQUIERDA y DERECHA (que nunca
 * llevan finders ni bits de identidad y son las menos propensas a recortes) en
 * varias alturas, más el punto inferior. Toma la mediana para que un punto
 * contaminado (banda inferior repasada con tinta) no tuerza la referencia. */
function canonWhiteRef(data, size){
  const lx = F + B / 2, rx = 1 - F - B / 2;
  const pts = [
    [lx, 0.35], [lx, 0.5], [lx, 0.65],
    [rx, 0.35], [rx, 0.5], [rx, 0.65],
    [0.5, 1 - F - B / 2],
  ];
  return medianRgb(pts.map(([nx, ny]) => avgCanonRegion(data, size, nx, ny, 0.012)));
}

/** Negro de referencia tomado del marco y los finders (zonas garantizadas
 * oscuras). Se evita el borde inferior por si fue recortado/repasado. Mediana
 * por robustez. */
function canonBlackRef(data, size){
  const pts = [
    [0.5, F / 2], [F / 2, 0.5], [1 - F / 2, 0.5],   // marco: arriba, izquierda, derecha
    [F + B / 2, F + B / 2], [1 - F - B / 2, F + B / 2], // finders TL y TR
  ];
  return medianRgb(pts.map(([nx, ny]) => avgCanonRegion(data, size, nx, ny, 0.012)));
}

// Valor de negro de la paleta de marcas (#0A0A0A). La calibración mapea el negro
// captado a este valor para que en hojas pixel-perfect la corrección sea identidad.
const BLACK_TARGET = 10;

/** Muestrea las grid*grid celdas de datos de una baldosa ya enderezada.
 * Promedia la zona central de cada celda y aplica una calibración afín por canal
 * de 2 puntos (negro del marco → 10, blanco de la banda → 255). Esto neutraliza
 * tinte de luz, exposición y el negro elevado de la cámara mucho mejor que solo
 * ganancia de blanco; en hojas exportadas pixel-perfect (negro≈10, blanco≈255) la
 * transformación es la identidad, así que ese camino no cambia. */
function sampleFaceCellsRGBWith(canon, grid, cellSampler, geom){
  const { data, size } = canon;
  const dataSpan = 1 - 2 * DI;
  const cellN = dataSpan / grid;
  // Geometría opcional: `half` = medio-lado de la caja como fracción de celda
  // (default 0.22, el probado); `ox`/`oy` = desplazamiento del centro de muestreo
  // en fracción de celda (para los modos anti-moiré que esquivan interferencia).
  const half = cellN * ((geom && geom.half) || 0.22);
  const ox = (geom && geom.ox) || 0, oy = (geom && geom.oy) || 0;
  const white = canonWhiteRef(data, size);
  const black = canonBlackRef(data, size);
  // Solo calibrar si las referencias son sanas: blanco claro y separado del negro.
  const span = [white[0] - black[0], white[1] - black[1], white[2] - black[2]];
  const calibrate = white[0] > 120 && white[1] > 120 && white[2] > 120 &&
    span[0] > 40 && span[1] > 40 && span[2] > 40;
  const cells = new Array(grid * grid);
  let idx = 0;
  for (let r = 0; r < grid; r++){
    for (let c = 0; c < grid; c++){
      const nx = DI + (c + 0.5 + ox) * cellN, ny = DI + (r + 0.5 + oy) * cellN;
      let rgb = cellSampler(data, size, nx, ny, half);
      if (calibrate){
        rgb = rgb.map((v, ch) => {
          const out = BLACK_TARGET + (v - black[ch]) / span[ch] * (255 - BLACK_TARGET);
          return Math.max(0, Math.min(255, out));
        });
      }
      cells[idx++] = rgb;
    }
  }
  return cells;
}
export function sampleFaceCellsRGB(canon, grid){ return sampleFaceCellsRGBWith(canon, grid, avgCanonRegion); }

/** Muestreo ANCHO anti-moiré: caja del 60% de la celda (media aritmética), con la
 * rejilla opcionalmente micro-desplazada ox/oy (fracción de celda). Lo usan los
 * modos 'cw*' de decodeCanonicalFaces para escaneos desde pantalla con moiré. */
export function sampleFaceCellsRGBWide(canon, grid, ox = 0, oy = 0){
  return sampleFaceCellsRGBWith(canon, grid, avgCanonRegion, { half: 0.30, ox, oy });
}

/** ¿Dos baldosas enderezadas son la MISMA cara física? Compara el CONTENIDO
 * (RGB calibrado en una rejilla gruesa 12×12), no la etiqueta de identidad: como
 * el descifrado ya no depende de las etiquetas, lo único que el escáner en vivo
 * debe evitar es guardar la misma cara dos veces (o rechazar una cara NUEVA solo
 * porque su etiqueta mal leída apunta a un lugar ocupado — el candado que dejaba
 * al usuario atascado). Dos capturas de la misma cara difieren poco (~≤12 por
 * canal: jitter de alineación); dos caras distintas son colores aleatorios
 * independientes (~60+ por canal). Umbral en medio, holgado hacia abajo. */
export function canonsLookSame(a, b){
  const grid = 12;
  const ra = sampleFaceCellsRGB(a, grid), rb = sampleFaceCellsRGB(b, grid);
  let d = 0;
  for (let i = 0; i < ra.length; i++){
    d += Math.abs(ra[i][0] - rb[i][0]) + Math.abs(ra[i][1] - rb[i][1]) + Math.abs(ra[i][2] - rb[i][2]);
  }
  if (d / (ra.length * 3) < 28) return true;
  // Tras acrílico el velo cambia de una toma a otra y la diferencia absoluta engaña
  // (medido en capturas reales: 3 de 4 pares de la MISMA cara superaban el umbral, y
  // la cara repetida ocupaba el hueco de otra). La correlación del detalle fino, con
  // media y contraste locales descontados, no ve la luz: solo el patrón.
  return patternCorrelation(a, b) > SAME_PATTERN_MIN;
}
const SAME_PATTERN_MIN = 0.45;

/** Correlación (−1..1) del patrón de dos baldosas, insensible a brillo, velo y
 * contraste locales. Misma cara: alta. Caras distintas: alrededor de 0. */
export function patternCorrelation(a, b){
  const na = localDetail(a), nb = localDetail(b);
  let sum = 0; for (let i = 0; i < na.length; i++) sum += na[i] * nb[i];
  return sum / na.length;
}
function localDetail(canon){
  const n = 24, cell = (1 - 2 * DI) / n, R = 2;
  const v = new Float32Array(n * n * 3), out = new Float32Array(n * n * 3);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++){
    const p = avgCanonRegion(canon.data, canon.size, DI + (c + 0.5) * cell, DI + (r + 0.5) * cell, cell * 0.3);
    for (let h = 0; h < 3; h++) v[(r * n + c) * 3 + h] = p[h];
  }
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) for (let h = 0; h < 3; h++){
    let s = 0, ss = 0, k = 0;
    for (let y = Math.max(0, r - R); y <= Math.min(n - 1, r + R); y++) for (let x = Math.max(0, c - R); x <= Math.min(n - 1, c + R); x++){ const t = v[(y * n + x) * 3 + h]; s += t; ss += t * t; k++; }
    const m = s / k, sd = Math.sqrt(Math.max(1, ss / k - m * m));
    out[(r * n + c) * 3 + h] = (v[(r * n + c) * 3 + h] - m) / sd;
  }
  return out;
}

/** Igual que sampleFaceCellsRGB pero con MEDIANA por celda (tolerante a reflejos).
 * Idéntica a la media en celdas limpias/uniformes, así que no cambia la lectura de
 * hojas pixel-perfect; solo difiere cuando un reflejo contamina parte de la celda. */
export function sampleFaceCellsRGBRobust(canon, grid){ return sampleFaceCellsRGBWith(canon, grid, medianCanonRegion); }

/** Lectura "congelada" por celda: el RGB calibrado clasificado contra la paleta
 * teórica fija. Rápida y exacta para hojas pixel-perfect; es el primer intento. */
export function sampleFaceCells(canon, grid){
  return sampleFaceCellsRGB(canon, grid).map(nearestPaletteIndex);
}
/** Variante robusta a reflejos de la lectura congelada (mediana por celda). */
export function sampleFaceCellsRobust(canon, grid){
  return sampleFaceCellsRGBRobust(canon, grid).map(nearestPaletteIndex);
}

/** Lee la identidad de cara (0..5) y valida las marcas sobre una baldosa YA
 * enderezada (canónica). Es mucho más fiable que la lectura de detectTile sobre
 * el frame crudo: detectTile muestrea finders/bits SIN corregir el giro residual
 * de la mano (~2-3°), que desplaza los pequeños bits de identidad —alejados del
 * centro— casi media casilla y los lee mal → cara equivocada (típicamente la 0).
 * Sobre la canónica afinada las marcas caen en su sitio. Devuelve {ok, faceIndex}.
 * Si no se ve el patrón de marcas (warp dudoso) devuelve {ok:false} y el llamador
 * conserva la cara que dio la detección. */
export function readCanonicalFaceId(canon){
  const fixed = readFaceMarks(canon, DARK_LUMA);
  if (fixed.ok) return fixed;
  // Segundo intento con el umbral de ESTA cara (velo sobre acrílico, luz pobre).
  const white = luma(canonWhiteRef(canon.data, canon.size)), black = luma(canonBlackRef(canon.data, canon.size));
  return white - black < 45 ? fixed : readFaceMarks(canon, (white + black) / 2);
}
function readFaceMarks(canon, darkThr){
  const { data, size } = canon;
  const dark = (nx, ny) => isDark(avgCanonRegion(data, size, nx, ny, 0.018), darkThr);
  // Finders [TL,TR,BR,BL] = [oscuro,oscuro,claro,oscuro].
  if (!FINDER_CENTERS.every(([cx, cy], i) => dark(cx, cy) === CANONICAL_DARK[i])) return { ok: false };
  // Marco oscuro en los puntos medios de los lados.
  if (![[0.5, F / 2], [0.5, 1 - F / 2], [F / 2, 0.5], [1 - F / 2, 0.5]].every(([fx, fy]) => dark(fx, fy))) return { ok: false };
  let faceIndex = 0;
  for (let b = 0; b < 3; b++) faceIndex = (faceIndex << 1) | (dark(ID_BIT_X[b], ID_BIT_Y) ? 1 : 0);
  if (faceIndex < 0 || faceIndex >= FACE_COUNT) return { ok: false };
  return { ok: true, faceIndex };
}

/** Baldosa bien enderezada pero GIRADA en múltiplos de 90° (un cuerpo negro alrededor
 * hace que la detección adivine mal la rotación): la única esquina sin marca indica
 * cuánto girarla. Devuelve la baldosa derecha, o null si no hay una sola vacía. */
function uprightTile(canon){
  const { data, size } = canon;
  const thr = (luma(canonWhiteRef(data, size)) + luma(canonBlackRef(data, size))) / 2;
  const empty = FINDER_CENTERS.map(([x, y], i) => isDark(avgCanonRegion(data, size, x, y, 0.018), thr) ? -1 : i).filter(i => i >= 0);
  if (empty.length !== 1 || empty[0] === 2) return null;
  const turns = (empty[0] + 2) % 4; // cuartos de vuelta que separan esa esquina de la inferior derecha
  const out = new Uint8ClampedArray(data.length), m = size - 1;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++){
    const [sx, sy] = turns === 1 ? [m - y, x] : turns === 2 ? [m - x, m - y] : [y, m - x];
    const a = (y * size + x) * 4, b = (sy * size + sx) * 4;
    out[a] = data[b]; out[a + 1] = data[b + 1]; out[a + 2] = data[b + 2]; out[a + 3] = 255;
  }
  return { data: out, size };
}

/** Del cuadro detectado a la baldosa canónica con su identidad: { canon, id }.
 * Si las marcas no quedan en su sitio (inclinación fuerte, cuadro inicial lejos del
 * real), afina OTRA vez partiendo de las esquinas ya mejoradas. */
export function straightenTile(data, w, h, det, guide){
  if (det.exact){
    // Ya trae las esquinas reales (afinar desde fuera las estropearía) y las marcas
    // comprobadas una a una. NO se releen con readCanonicalFaceId: su negro de referencia
    // sale de los lados superior, izquierdo y derecho, así que con un reflejo fijo su
    // resultado dependía de cómo estuviera girado el cubo (rechazaba o confundía caras).
    const canon = warpToCanonical(data, w, h, det.corners, det.rotation);
    canon.turn = Math.round(Math.atan2(det.corners[1][1] - det.corners[0][1], det.corners[1][0] - det.corners[0][0]) * 2 / Math.PI + det.rotation + 4) % 4;
    return { canon, id: { ok: true, faceIndex: det.faceIndex } };
  }
  const trust = { trustCorners: !!det.corners };
  let corners = refineTileCorners(data, w, h, det.corners || guide, det.rotation, trust);
  const warp = () => {
    let c = warpToCanonical(data, w, h, corners, det.rotation), i = readCanonicalFaceId(c);
    if (!i.ok){
      const turned = uprightTile(c);
      if (turned){ const j = readCanonicalFaceId(turned); if (j.ok){ c = turned; i = j; } }
    }
    return { c, i };
  };
  let { c: canon, i: id } = warp();
  for (let pass = 0; pass < 2 && !id.ok; pass++){
    corners = refineTileCorners(data, w, h, corners, det.rotation, trust);
    const again = warp();
    if (again.i.ok){ canon = again.c; id = again.i; }
  }
  return { canon, id };
}

/* ---- Detección del escáner en vivo: del CENTRO hacia fuera ----
   Se recorre mosaico → banda blanca → fin de la banda, que es el borde interior del
   marco impreso. Como el recorrido termina ahí, da igual lo que haya más allá: papel,
   mesa, pantalla, el cuerpo negro del cubo 3D o sus puntos tipo dado. Por eso sirve lo
   mismo con la guía sobre el marco del sticker que sobre el borde exterior del cubo, y
   da las esquinas reales (con giro y perspectiva) de una vez: ~0.3 ms frente a los
   ~25 ms de probar escalas, giros y corrimientos con detectTile sobre plástico negro,
   donde casi cualquier punto "parece marco". */

// Cuánto debe caer el brillo para dar por terminada la banda. Con acrílico no hay un
// valor único: su canto deja una franja de SOMBRA dentro de la banda (parece el marco
// sin serlo) y su reflejo AGRISA el marco (apenas se distingue de la banda). Se anotan
// los finales posibles y deciden las marcas impresas.
const BAND_DROPS = [0.82, 0.7, 0.5];

/** Desde (x0,y0) hacia fuera: dónde TERMINA la banda blanca según cada caída de
 * BAND_DROPS (null si no se ve). La racha blanca debe medir una fracción del camino
 * recorrido (banda + separación ≈ 0.30); las que corta una marca (finder, bit de
 * identidad) miden menos de 0.155 y se descartan. `minEnd` ignora los bordes pálidos entre
 * celdas pegadas al centro. */
function scanBandEnds(data, w, h, x0, y0, dx, dy, white, minEnd){
  const ends = BAND_DROPS.map(() => null);
  let level = 0, run = 0, sum = 0, drop = 0;
  for (let s = 0; level < ends.length; s++){
    const x = Math.round(x0 + dx * s), y = Math.round(y0 + dy * s);
    if (x < 0 || x >= w || y < 0 || y >= h) break;
    const i = (y * w + x) * 4, r = data[i], g = data[i + 1], b = data[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b, mx = Math.max(r, g, b);
    const pale = mx - Math.min(r, g, b) < mx * 0.3;
    // "Blanco" se compara con la propia racha: la luz cambia de un lado a otro.
    if (level || (pale && l > (run ? sum / run * BAND_DROPS[0] : white * 0.62))){
      if (!level){ run++; sum += l; drop = 0; continue; }
      if (l > sum / run * BAND_DROPS[level]){ drop = 0; continue; }
    }
    if (!run || ++drop < 3) continue;
    const end = s - 2;
    if (!level && !(end > minEnd && run > end * 0.2)){ run = 0; sum = 0; drop = 0; continue; }
    // Una caída brusca cruza varios niveles en el mismo punto.
    while (level < ends.length && l <= sum / run * BAND_DROPS[level]) ends[level++] = [x0 + dx * (end - 0.5), y0 + dy * (end - 0.5)];
    if (!level) ends[level++] = [x0 + dx * (end - 0.5), y0 + dy * (end - 0.5)]; // cambió el tono, no el brillo
    drop = 0;
  }
  return ends;
}

/** Mismo formato que detectTile, con `exact: true` (las esquinas ya son las reales).
 * Exige TODAS las marcas en su sitio, así que no inventa caras. */
export function detectFromCenter(data, w, h, guide){
  // Recta primero; si no, girada. Cada intento cubre ±12°, así que estos cubren todo.
  for (const deg of [0, 22.5, -22.5, 45]){
    const det = detectAtAngle(data, w, h, guide, deg * Math.PI / 180);
    if (det.ok) return det;
  }
  return { ok: false };
}

function detectAtAngle(data, w, h, guide, angle){
  const none = { ok: false }, co = Math.cos(angle), si = Math.sin(angle);
  const gs = guide[1][0] - guide[0][0], cx = (guide[0][0] + guide[2][0]) / 2, cy = (guide[0][1] + guide[2][1]) / 2;
  const lum = [];
  for (let y = -14; y <= 14; y++) for (let x = -14; x <= 14; x++) lum.push(lumaAt(data, w, cx + x * gs / 42, cy + y * gs / 42));
  lum.sort((a, b) => a - b);
  const white = lum[(lum.length * 0.95) | 0];
  if (white < 60) return none;

  // Rectas candidatas de cada lado: izquierda, derecha, arriba, abajo.
  const points = [0, 1, 2, 3].map(() => BAND_DROPS.map(() => []));
  for (let k = -7; k <= 7; k++){
    const o = k * gs * 0.03;
    // (px,py) y (dx,dy) en los ejes de la cara; se recorren girados en la imagen.
    [[0, o, -1, 0], [0, o, 1, 0], [o, 0, 0, -1], [o, 0, 0, 1]].forEach(([px, py, dx, dy], i) => {
      scanBandEnds(data, w, h, cx + px * co - py * si, cy + px * si + py * co, dx * co - dy * si, dx * si + dy * co, white, gs * 0.12)
        .forEach((p, level) => { if (p){ const X = p[0] - cx, Y = p[1] - cy; points[i][level].push([X * co + Y * si, Y * co - X * si]); } });
    });
  }
  const tol = Math.max(2, gs * 0.006);
  const lines = points.map((levels, i) => {
    const list = [];
    for (const pts of levels){
      if (pts.length < 5) continue;
      const line = fitLineRobust(pts, i < 2 ? 'xy' : 'yx', tol); if (!line) continue;
      if (!list.some(q => Math.abs(q[1] - line[1]) < gs * 0.008)) list.push(line);
    }
    return list;
  });

  let best = none, bestFit = 0;
  for (const left of lines[0]) for (const right of lines[1]) for (const top of lines[2]) for (const bot of lines[3]){
    const inner = [intersect(left, top), intersect(right, top), intersect(right, bot), intersect(left, bot)];
    if (inner.some(c => !c)) continue;
    inner.forEach((c, i) => { inner[i] = [cx + c[0] * co - c[1] * si, cy + c[0] * si + c[1] * co]; });
    const len = inner.map((c, i) => Math.hypot(c[0] - inner[(i + 1) % 4][0], c[1] - inner[(i + 1) % 4][1]));
    if (Math.min(...len) < gs * 0.38 || Math.max(...len) > Math.min(...len) * 1.25) continue;
    const Hci = computeHomography([[F, F], [1 - F, F], [1 - F, 1 - F], [F, 1 - F]], inner);
    const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => applyHomography(Hci, x, y));
    const marks = readMarks(makeSampler(data, w, h, corners));
    if (marks && marks.fit > bestFit){ bestFit = marks.fit; best = { ok: true, faceIndex: marks.faceIndex, rotation: marks.rotation, corners, band: true, exact: true }; }
  }
  return best;
}

/** Marcas impresas vistas a través de un cuadro candidato: { rotation, faceIndex, fit }
 * o null si alguna no está. `fit` = lo ajustados que caen los bordes de los finders,
 * que es lo que distingue el cuadro exacto de uno corrido unos puntos. */
function readMarks(sample){
  const FIN = FINDER / 2 + 0.018, GAP = 0.04; // del centro de un finder / de un bit al blanco contiguo
  for (let k = 0; k < 4; k++){
    const at = (x, y, r) => luma(sample.avg(...rotPoint(x, y, k), r));
    // Cada marca se compara con el blanco que tiene AL LADO: el acrílico agrisa unas y
    // su canto deja otras en sombra, así que un blanco común a toda la cara no sirve.
    const white = FINDER_CENTERS.map(([x, y]) => (at(x + (x < 0.5 ? FIN : -FIN), y, 0.006) + at(x, y + (y < 0.5 ? FIN : -FIN), 0.006)) / 2);
    const mark = FINDER_CENTERS.map(([x, y]) => at(x, y, 0.012));
    if (!mark.every((m, i) => (m < white[i] * 0.82) === CANONICAL_DARK[i])) continue;
    let faceIndex = 0;
    for (const x of ID_BIT_X) faceIndex = (faceIndex << 1) | (at(x, ID_BIT_Y, 0.008) < (at(x - GAP, ID_BIT_Y, 0.004) + at(x + GAP, ID_BIT_Y, 0.004)) / 2 * 0.82 ? 1 : 0);
    if (faceIndex >= FACE_COUNT) continue;
    let fit = 0, seen = 0;
    FINDER_CENTERS.forEach(([x, y], i) => {
      if (!CANONICAL_DARK[i]) return;
      for (const [ux, uy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]){
        const edge = d => at(x + ux * (FINDER / 2 + d), y + uy * (FINDER / 2 + d), 0);
        const inside = edge(-0.01), step = edge(0.01) - inside;
        seen += Math.max(0, Math.min(1, step / Math.max(20, white[i] - mark[i])));
        if (step < (white[i] - mark[i]) * 0.3) continue;
        // Justo en el borde el brillo está a medio camino: premia el cuadro exacto.
        fit += 1 - Math.min(0.9, 2 * Math.abs((edge(0) - inside) / step - 0.5));
      }
    });
    if (seen > 5) return { rotation: k, faceIndex, fit }; // cerca de la mitad de los 12 bordes en su sitio
  }
  return null;
}

// Compuerta de reflejo al capturar una cara. Un reflejo especular de luz revienta
// a BLANCO un blob de píxeles de la cara; las celdas de datos nunca son blanco puro
// (el color más claro, el amarillo #F0E442, es muy saturado: max-min grande), así
// que "muy claro + poca saturación" delata reflejo, no dato. Umbral conservador:
// afínese con el dispositivo real si hiciera falta. GLARE_MARGIN aleja la medición
// del borde de la zona de datos para no confundir la banda blanca con reflejo.
const GLARE_LUMA = 245, GLARE_SAT = 26, GLARE_MAX = 0.02, GLARE_MARGIN = 0.02;

/** Calidad de lectura de UNA cara ya enderezada, INDEPENDIENTE del grid (al
 * capturar aún no se sabe el tier). Mide en la zona de datos [DI,1-DI] la fracción
 * de píxeles reventados a blanco especular: la firma de un reflejo de luz, la causa
 * #1 de que una sola cara tumbe el descifrado (RS exige todos los bloques limpios).
 * Devuelve { ok, glareFrac }. Seguro por diseño: no asume fronteras de celda, así
 * que no penaliza caras Pro limpias. */
export function faceScanQuality(canon){
  const { data, size } = canon;
  const lo = Math.floor((DI + GLARE_MARGIN) * size);
  const hi = Math.ceil((1 - DI - GLARE_MARGIN) * size);
  let glare = 0, total = 0;
  for (let y = lo; y < hi; y += 2){
    for (let x = lo; x < hi; x += 2){
      const i = (y * size + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      if (l > GLARE_LUMA && (Math.max(r, g, b) - Math.min(r, g, b)) < GLARE_SAT) glare++;
      total++;
    }
  }
  const glareFrac = total ? glare / total : 0;
  return { ok: glareFrac < GLARE_MAX, glareFrac };
}

/** SOLO DIAGNÓSTICO. Devuelve, para cada celda de datos en orden de lectura, la
 * caja normalizada (0..1 sobre el lienzo canónico) donde el lector toma su color.
 * Sirve para dibujar encima de la cara enderezada y ver si la rejilla cae
 * centrada en cada cuadro de color (alineación) o corrida (la lectura sale
 * basura). DI, dataSpan y el 0.22 deben coincidir con sampleFaceCellsRGB. */
export function dataSampleBoxes(grid){
  const dataSpan = 1 - 2 * DI;
  const cellN = dataSpan / grid;
  const half = cellN * 0.22;
  const boxes = [];
  for (let r = 0; r < grid; r++){
    for (let c = 0; c < grid; c++){
      const nx = DI + (c + 0.5) * cellN, ny = DI + (r + 0.5) * cellN;
      boxes.push({ cx: nx, cy: ny, x: nx - half, y: ny - half, w: 2 * half, h: 2 * half });
    }
  }
  return boxes;
}

/** Clasifica una LISTA de baldosas enderezadas por color ADAPTATIVO (clustering
 * global): muestrea el RGB robusto de cada celda de todas las baldosas y deja que
 * colorcluster mapee los colores como los ve la cámara. Devuelve un array con las
 * celdas de cada baldosa, en el mismo orden de entrada. */
function clusterClassifyTiles(tiles, grid){
  const facesRgb = tiles.map(c => sampleFaceCellsRGBRobust(c, grid));
  return classifyCellsAdaptive(facesRgb);
}

/** Compat: clasifica {faceIndex: canon} (lo usa el diagnóstico). */
function clusterClassifyFaces(canonByFace, grid){
  const tiles = [];
  for (let f = 0; f < FACE_COUNT; f++) tiles.push(canonByFace[f]);
  const labels = clusterClassifyTiles(tiles, grid);
  const facesByIndex = {};
  for (let f = 0; f < FACE_COUNT; f++) facesByIndex[f] = labels[f];
  return facesByIndex;
}

/** Permutaciones candidatas para reasignar caras mal etiquetadas, guiadas por la
 * ESTRUCTURA de Reed-Solomon en vez de enumerar a ciegas. Clave: cada cara ocupa
 * un rango de BYTES contiguo y byte-alineado del flujo (grid²·3 bits es múltiplo
 * de 8 en todos los tiers), así que los bloques RS que caen COMPLETOS dentro de
 * una posición dependen solo de qué baldosa se coloque ahí. Se evalúa la matriz
 * de costo 6×6 (bloques irrecuperables si la baldosa c va en la posición f: 36
 * chequeos baratos) y se ordenan las 720 permutaciones por costo predicho. La
 * asignación correcta queda de primera aunque TODAS las etiquetas estén mal (el
 * cubo físico con margen de corte desigual las confunde sistemáticamente; los
 * intercambios acotados de antes solo cubrían 1-2 confusiones). Un escaneo
 * genuinamente malo produce costos altos en toda la matriz y se poda casi todo
 * → no congela el móvil. */
function permCandidatesByCost(cellsList, grid, parity){
  const per = grid * grid;
  const bytesPerFace = (per * 3) / 8;
  const { numBlocks, k } = effectiveCapacityForGrid(grid, parity);
  // Bytes de cada baldosa aislada (mismo empaquetado que el flujo completo).
  const chunks = cellsList.map(cells => colorIndicesToPayload(cells, bytesPerFace));
  // Bloques RS contenidos por completo en cada posición.
  const fullBlocks = [];
  for (let f = 0; f < FACE_COUNT; f++){
    const list = [];
    for (let i = Math.ceil((f * bytesPerFace) / RS_N); (i + 1) * RS_N <= (f + 1) * bytesPerFace && i < numBlocks; i++) list.push(i);
    fullBlocks.push(list);
  }
  // cost[f][c] = bloques irrecuperables si la baldosa c se coloca en la posición f.
  const cost = [];
  for (let f = 0; f < FACE_COUNT; f++){
    cost.push(new Array(FACE_COUNT).fill(0));
    for (let c = 0; c < FACE_COUNT; c++){
      for (const i of fullBlocks[f]){
        const off = i * RS_N - f * bytesPerFace;
        if (!rsDecodeBlock(chunks[c].slice(off, off + RS_N), k, parity).success) cost[f][c]++;
      }
    }
  }
  // Todas las permutaciones, ordenadas por costo predicho.
  const perms = [];
  const stack = [];
  (function rec(pos, used, acc){
    if (pos === FACE_COUNT){ perms.push({ p: stack.slice(), acc }); return; }
    for (let c = 0; c < FACE_COUNT; c++){
      if (used & (1 << c)) continue;
      stack.push(c);
      rec(pos + 1, used | (1 << c), acc + cost[pos][c]);
      stack.pop();
    }
  })(0, 0, 0);
  perms.sort((a, b) => a.acc - b.acc);
  // Poda: solo las cercanas al mejor costo (la validación RS completa es lo caro);
  // si hasta el mejor costo es alto, el escaneo es basura y casi no se intenta nada.
  const best = perms[0].acc;
  const totalFull = fullBlocks.reduce((s, l) => s + l.length, 0);
  const maxTry = best > totalFull * 0.4 ? 3 : 48;
  return perms.filter(o => o.acc <= best + 2).slice(0, maxTry).map(o => o.p);
}

/** Dadas las 6 caras enderezadas (objeto {faceIndex: canon}), prueba cada
 * capacidad de `tiers` hasta que Reed-Solomon valide. Devuelve
 * { payload, totalCorrected, grid, tier }.
 *
 * Tres ejes de reintento, del más barato/probable al más caro:
 *  1) Color: primero el lector "congelado" robusto (paleta fija, mediana por
 *     celda) — rápido y exacto para hojas pixel-perfect y tolerante a reflejos.
 *     Si nada valida, la clasificación ADAPTATIVA por clustering, que además
 *     tolera la curva de tono no lineal de cámaras/pantallas (gamma/tinte/satur.).
 *  2) Capacidad y paridad: prueba mini/estándar/pro y normal/alta corrección.
 *  3) ASIGNACIÓN de caras (fase 'permute'): si con la asignación tal cual (la que
 *     dio la lectura de identidad de cara) nada valida, prueba TODAS las
 *     permutaciones de qué baldosa va en cada posición. Así, que el detector lea
 *     mal qué cara es (problema crónico: los bits de identidad son diminutos)
 *     deja de importar — Reed-Solomon valida la única asignación correcta y
 *     descarta el resto. RS nunca da falso positivo, así que es seguro.
 *
 * El muestreo de cada baldosa se cachea por (color, capacidad), así que las 720
 * permutaciones solo reordenan celdas ya muestreadas: la fase cara solo se paga
 * cuando de verdad hizo falta. */
export function decodeCanonicalFaces(canonByFace, tiers, opts = {}){
  // `opts.phases` acota el trabajo. Por defecto prueba identidad y luego permutación
  // de caras (el fallback caro, ~540 intentos RS). La auto-verificación en vivo pasa
  // ['identity']: como readCanonicalFaceId ya lee la identidad de cara de forma
  // fiable sobre la baldosa enderezada, saltarse 'permute' hace la lectura casi
  // instantánea cuando el problema real es una cara dañada (no una etiqueta cruzada).
  const phases = opts.phases || ['identity', 'permute'];
  const tiles = [];
  for (let f = 0; f < FACE_COUNT; f++){
    if (!canonByFace[f]) throw new Error(`Falta la cara ${f + 1} de ${FACE_COUNT}.`);
    tiles.push(canonByFace[f]);
  }
  // Modos de color, del PROBADO al más tolerante. 'mean' es exactamente la lectura
  // congelada que siempre funcionó para hojas/pantalla pixel-perfect, así que va
  // primero y descifra al instante un cubo bien capturado. 'median' es robusta a
  // reflejo parcial; 'cluster' tolera la curva de tono no lineal de cámaras. Para
  // mean/median se calcula además la distancia² de cada celda a su color (sospecha
  // para BORRONES); cluster no la usa.
  //
  // Modos ANCHOS anti-moiré (medidos sobre el escaneo real de una PANTALLA,
  // diagnóstico del usuario 2026-07-01): el moiré del pixelado del monitor mete
  // ruido de color disperso que la caja probada (22% de celda) no promedia — 8/32
  // bloques irrecuperables, inmunes a borrones (>6 bytes/bloque) y al clustering.
  //  · 'cw': caja ANCHA (30% de celda, media aritmética) + clustering. Promedia la
  //    interferencia: 8/32 → 1/32 bloques malos en el escaneo real.
  //  · 'cwfix': reparación DIRIGIDA del residuo. La fase del moiré que cae justo en
  //    el centro de las celdas se esquiva re-muestreando con la rejilla micro-
  //    desplazada ±8% de celda, pero SOLO en la(s) cara(s) cuyos bloques fallan:
  //    aplicado a todas las caras, el mismo desplazamiento arregla una y rompe otra
  //    (medido). Con esto el escaneo real queda 0/32 → descifra.
  // El modelo de clustering se ajusta UNA vez por grid (en 'cw') y 'cwfix' lo
  // reutiliza: solo paga re-muestreos. Van al final: solo corren si todo lo
  // probado falló, así que el caso limpio no cambia ni se paga nada nuevo.
  const WIDE_OFFSETS = [[0.08, 0], [-0.08, 0], [0, 0.08], [0, -0.08]];
  // Dos TANDAS de modos: los probados/baratos agotan identidad Y permutación antes
  // de pagar los anchos (que ajustan k-means por grid). Así un cubo limpio con las
  // etiquetas revueltas (cubo físico) se resuelve en la tanda barata en <1 s, en
  // vez de esperar ~7 s a que la fase identidad agote los modos caros.
  //
  // Entre ambas va la lectura por ZONAS (fieldcolor.js): la única que tolera el velo
  // de luz desigual que deja una placa de acrílico, y la que aprovecha varias
  // capturas de la misma cara (`opts.extras`: {hueco: [canon, …]}). Resuelve sola la
  // asignación de caras, por eso no pasa por las fases.
  const MODE_GROUPS = [['mean', 'median', 'cluster'], 'field', ['cw', 'cwfix']];
  const extras = opts.extras || {};
  // Capacidades cuya rejilla explica de verdad las caras: los modos caros no pierden
  // tiempo ajustando colores sobre una rejilla que no es (congelaba el móvil al fallar).
  let ranked = null;
  const likelyTiers = () => (ranked || (ranked = rankTiers(tiles, tiers))).map(t => t.key);
  const wideModelByGrid = {};
  const sampleCache = new Map(); // `${mode}:${grid}` → resultado (evita repetir k-means en fase permute)
  /** Índices de los bloques RS que no validan para estas celdas (paridad base). */
  const badBlocks = (cellsList, grid, parity) => {
    const facesByIndex = {};
    cellsList.forEach((v, f) => { facesByIndex[f] = v; });
    let raw;
    try{ raw = colorIndicesToPayload(assembleFaces(facesByIndex, grid), capacityBytesForGrid(grid)); }
    catch(_){ return null; }
    const { numBlocks, k } = effectiveCapacityForGrid(grid, parity);
    const bad = [];
    for (let i = 0; i < numBlocks; i++){
      if (!rsDecodeBlock(raw.slice(i * RS_N, (i + 1) * RS_N), k, parity).success) bad.push(i);
    }
    return bad;
  };
  const sampleByMode = (mode, grid) => {
    const key = `${mode}:${grid}`;
    if (sampleCache.has(key)) return sampleCache.get(key);
    let out;
    if (mode === 'cluster') out = { cells: clusterClassifyTiles(tiles, grid), dist: null };
    else if (mode === 'cw'){
      const facesRgb = tiles.map(c => sampleFaceCellsRGBWide(c, grid));
      if (!wideModelByGrid[grid]) wideModelByGrid[grid] = fitAdaptiveModel(facesRgb);
      out = { cells: classifyWithModel(facesRgb, wideModelByGrid[grid]), dist: null };
    } else if (mode === 'cwfix'){
      const base = sampleByMode('cw', grid);
      const parity0 = parityCandidatesForGrid(grid)[0];
      const bad0 = badBlocks(base.cells, grid, parity0);
      if (!bad0 || !bad0.length) out = base; // sin residuo que reparar (o ilegible)
      else {
        const model = wideModelByGrid[grid];
        const cells = base.cells.slice();
        for (const f of new Set(bad0.map(i => blockFaceIndex(i, grid)))){
          let bestCells = null;
          let bestBad = bad0.filter(i => blockFaceIndex(i, grid) === f).length;
          for (const [ox, oy] of WIDE_OFFSETS){
            const labels = classifyWithModel([sampleFaceCellsRGBWide(tiles[f], grid, ox, oy)], model)[0];
            const trial = cells.slice(); trial[f] = labels;
            const nb = badBlocks(trial, grid, parity0);
            const nf = nb ? nb.filter(i => blockFaceIndex(i, grid) === f).length : Infinity;
            if (nf < bestBad){ bestBad = nf; bestCells = labels; if (nf === 0) break; }
          }
          if (bestCells) cells[f] = bestCells;
        }
        out = { cells, dist: null };
      }
    } else {
      const fn = mode === 'median' ? sampleFaceCellsRGBRobust : sampleFaceCellsRGB;
      const cells = [], dist = [];
      for (const c of tiles){ const cd = classifyWithDistance(fn(c, grid)); cells.push(cd.idx); dist.push(cd.dist); }
      out = { cells, dist };
    }
    sampleCache.set(key, out);
    return out;
  };
  for (const modeGroup of MODE_GROUPS){
  if (modeGroup === 'field'){
    if (opts.field === false) continue; // el llamador ya la probó con estas mismas caras
    const captures = tiles.map((c, f) => [c, ...(extras[f] || [])]);
    for (const { key, grid } of rankTiers(tiles, tiers)){
      const r = readCubeByField(captures, grid, parityCandidatesForGrid(grid));
      if (r && r.payload) return { payload: r.payload, totalCorrected: r.totalCorrected, grid, tier: key, parity: r.parity };
    }
    continue;
  }
  for (const phase of phases){
    for (const mode of modeGroup){
      for (const tierKey of modeGroup === MODE_GROUPS[0] ? Object.keys(tiers) : likelyTiers()){
        const grid = tiers[tierKey].grid, cap = capacityBytesForGrid(grid);
        let sampled;
        try{ sampled = sampleByMode(mode, grid); } catch(_){ continue; }
        // Fase permute: candidatos guiados por costo, memorizados por (modo, grid)
        // sobre la misma entrada de caché del muestreo (no recalcular la matriz).
        // Una matriz POR PARIDAD: con solo la alta, un cubo Pro normal veía todos sus
        // bloques mal en cualquier posición y sus etiquetas revueltas no se resolvían.
        if (phase === 'permute' && !sampled.perms){
          const seen = new Set(); sampled.perms = [];
          for (const parity of parityCandidatesForGrid(grid)){
            try{
              for (const p of permCandidatesByCost(sampled.cells, grid, parity)){ if (!seen.has(p.join())){ seen.add(p.join()); sampled.perms.push(p); } }
            } catch(_){ /* sin candidatos para esta paridad */ }
          }
        }
        for (const perm of (phase === 'identity' ? [[0, 1, 2, 3, 4, 5]] : sampled.perms)){
          if (phase === 'permute' && perm.every((v, i) => v === i)) continue; // ya probada en fase identity
          const indices = [], distArr = sampled.dist ? [] : null;
          for (let f = 0; f < FACE_COUNT; f++){
            for (const v of sampled.cells[perm[f]]) indices.push(v);
            if (distArr) for (const d of sampled.dist[perm[f]]) distArr.push(d);
          }
          let raw; try{ raw = colorIndicesToPayload(indices, cap); } catch(_){ continue; }
          const byteSus = distArr ? byteSuspicionFromCellDist(distArr, grid) : null;
          for (const parity of parityCandidatesForGrid(grid)){
            // 1) Corrección ciega (probada, instantánea para un cubo bien capturado).
            try{
              const { payload, totalCorrected } = rsDecodeRawToPayload(raw, grid, parity);
              return { payload, totalCorrected, grid, tier: tierKey, parity };
            } catch(_){ /* la ciega no pudo; abajo se prueban BORRONES */ }
            // 2) BORRONES: recupera defectos LOCALIZADOS (un reflejo en una cara que
            //    revienta varias celdas juntas) que la ciega no alcanza. Solo con la
            //    asignación identidad (lo común) y modos con distancia, para acotar coste.
            if (byteSus && phase === 'identity'){
              try{
                const { payload, totalCorrected } = rsDecodeRawWithErasures(raw, grid, parity, byteSus);
                return { payload, totalCorrected, grid, tier: tierKey, parity };
              } catch(_){ /* siguiente paridad / capacidad */ }
            }
          }
        }
      }
    }
  }
  }
  throw new Error('No se pudo reconstruir el cubo con ninguna capacidad. Reescanea las caras con buena luz.');
}

/** Une seis caras que ya validaron cada una por su cuenta (ver checkCapturedFace): solo
 * quedan por resolver los pocos bloques repartidos entre dos caras. Va directo a la
 * lectura por zonas, sin los modos ni permutaciones de decodeCanonicalFaces. */
export function joinProvenFaces(canonByFace, tiers, extras = {}){
  const captures = Array.from({ length: FACE_COUNT }, (_, f) => [canonByFace[f], ...(extras[f] || [])]);
  let best = null;
  for (const { key, grid } of rankTiers(captures.map(c => c[0]), tiers)){
    const r = readCubeByField(captures, grid, parityCandidatesForGrid(grid));
    if (r && r.payload) return { payload: r.payload, totalCorrected: r.totalCorrected, grid, tier: key, parity: r.parity };
    if (r && (!best || r.failed.length / r.numBlocks < best.failed.length / best.numBlocks)) best = { ...r, grid, tier: key };
  }
  const err = new Error('Falta un bloque compartido entre dos caras.');
  err.faces = best ? best.perFaceFailed.map((n, f) => n ? f : -1).filter(f => f >= 0) : []; // huecos que conviene volver a ver
  if (best){ // con una toma nueva se sigue desde aquí, sin releer todo (ver fieldcolor.js)
    const { resume, parity } = best, grid = best.grid, tier = best.tier;
    err.retry = (f, canon) => { const r = resume(f, canon); return r.payload ? { payload: r.payload, totalCorrected: r.totalCorrected, grid, tier, parity } : r; };
  }
  throw err;
}

/** A qué cara pertenece (mayormente) un bloque Reed-Solomon. Cada bloque son
 * RS_N bytes contiguos del flujo de colores; tomo el byte central, lo convierto
 * a celda (3 bits/celda) y de ahí a cara (grid*grid celdas por cara). */
function blockFaceIndex(blockIdx, grid){
  const per = grid * grid;
  const midByte = blockIdx * RS_N + Math.floor(RS_N / 2);
  const midCell = Math.floor((midByte * 8) / 3);
  return Math.max(0, Math.min(FACE_COUNT - 1, Math.floor(midCell / per)));
}

/** Bloques dañados por cara según la lectura por zonas: con velo de luz, la única que
 * señala QUÉ cara es la culpable (las demás dan "todo mal"). */
function fieldReport(canonByFace, tiers, extras, best){
  const tiles = Array.from({ length: FACE_COUNT }, (_, f) => canonByFace[f]);
  if (!tiles.every(Boolean)) return best;
  for (const { key, grid } of rankTiers(tiles, tiers)){
    const r = readCubeByField(tiles.map((c, f) => [c, ...(extras[f] || [])]), grid, parityCandidatesForGrid(grid));
    if (r && !r.payload && (!best || r.failed.length < best.failedBlocks)){
      best = { tier: key, grid, parity: r.parity, numBlocks: r.numBlocks, failedBlocks: r.failed.length, perFaceFailed: r.perFaceFailed, perFaceTotal: r.perFaceTotal };
    }
  }
  return best;
}

/** Diagnóstico cuando el descifrado falla: prueba cada capacidad SIN lanzar y
 * cuenta, por cara, cuántos bloques RS quedan irrecuperables. Devuelve el reporte
 * de la capacidad con menos bloques dañados (la más probable), o null si ni
 * siquiera se pudo muestrear. No cambia el pipeline de descifrado. */
export function diagnoseCanonicalFaces(canonByFace, tiers, extras = {}){
  let best = fieldReport(canonByFace, tiers, extras, null);
  // Casi todo legible: ya se sabe qué falla, sin pagar los lectores lentos.
  if (best && best.failedBlocks < best.numBlocks / 4) return best;
  for (const adaptive of [false, true]){
  for (const tierKey of Object.keys(tiers)){
    const grid = tiers[tierKey].grid;
    let raw;
    try{
      let facesByIndex;
      if (adaptive){
        facesByIndex = clusterClassifyFaces(canonByFace, grid);
      } else {
        facesByIndex = {};
        for (let f = 0; f < FACE_COUNT; f++) facesByIndex[f] = sampleFaceCells(canonByFace[f], grid);
      }
      const indices = assembleFaces(facesByIndex, grid);
      raw = colorIndicesToPayload(indices, capacityBytesForGrid(grid));
    } catch(_){ continue; }
    for (const parity of parityCandidatesForGrid(grid)){
      const { numBlocks, k } = effectiveCapacityForGrid(grid, parity);
      const perFaceFailed = new Array(FACE_COUNT).fill(0);
      const perFaceTotal = new Array(FACE_COUNT).fill(0);
      let failedBlocks = 0;
      for (let i = 0; i < numBlocks; i++){
        const block = raw.slice(i * RS_N, (i + 1) * RS_N);
        const res = rsDecodeBlock(block, k, parity);
        const face = blockFaceIndex(i, grid);
        perFaceTotal[face]++;
        if (!res.success){ failedBlocks++; perFaceFailed[face]++; }
      }
      const report = { tier: tierKey, grid, parity, numBlocks, failedBlocks, perFaceFailed, perFaceTotal };
      if (!best || report.failedBlocks < best.failedBlocks) best = report;
    }
  }
  }
  return best;
}

/** ¿Esta cara se puede leer YA, sin esperar a las otras cinco? Cada cara lleva
 * varios bloques Reed-Solomon completos: basta comprobarlos. `canons` = todas las
 * capturas que se tengan de ella. Devuelve { ok, okBlocks, total, slot }. */
export function checkCapturedFace(canons, slotHint, tiers){
  // Vía rápida: una cara limpia (papel, pantalla) valida con el lector de siempre en
  // un par de milisegundos y no paga nada más.
  for (const { key, grid } of rankTiers(canons.slice(0, 1), tiers)){
    const cells = sampleFaceCells(canons[0], grid);
    for (const parity of parityCandidatesForGrid(grid)){
      const { ok, total } = proveReading(canons[0], grid, cells, slotHint, parity);
      if (total && ok === total) return { ok: true, okBlocks: ok, total, slot: slotHint, grid, tier: key, parity };
    }
  }
  return checkFace(canons, slotHint, tiers, parityCandidatesForGrid);
}

/** ¿Las dimensiones de la imagen corresponden a una hoja 3D exportada? Devuelve la capacidad o null. */
export function detectSheetTier(img, tiers){
  const tol = 4;
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  for (const k of Object.keys(tiers)){
    const L = sheetLayout(tiers[k].grid);
    if (Math.abs(w - L.width) <= tol && Math.abs(h - L.height) <= tol) return k;
  }
  return null;
}

/** Decodifica una hoja 3D exportada (PNG exacto) leyendo las 6 baldosas por su posición conocida. */
export function decodeSheetImage(img, grid){
  const L = sheetLayout(grid);
  const off = document.createElement('canvas'); off.width = L.width; off.height = L.height;
  const ctx = off.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, L.width, L.height);
  const full = ctx.getImageData(0, 0, L.width, L.height);
  const facesByIndex = {};
  for (let i = 0; i < FACE_COUNT; i++){
    const cx = L.pad + (i % L.cols) * (L.tile + L.pad);
    const cy = L.pad + Math.floor(i / L.cols) * (L.tile + L.pad);
    const corners = [[cx, cy], [cx + L.tile - 1, cy], [cx + L.tile - 1, cy + L.tile - 1], [cx, cy + L.tile - 1]];
    const det = detectTile(full.data, L.width, L.height, corners);
    if (!det.ok) throw new Error('No se reconoció una de las caras en la hoja 3D.');
    const canon = warpToCanonical(full.data, L.width, L.height, corners, det.rotation);
    facesByIndex[det.faceIndex] = sampleFaceCells(canon, grid);
  }
  for (const parity of parityCandidatesForGrid(grid)){
    try{ return facesToPayload(facesByIndex, grid, parity); } catch(_){ /* prueba la siguiente paridad */ }
  }
  throw new Error('No se pudo reconstruir el cubo con ninguna capacidad. Revisa la imagen.');
}

/** Reensambla las 6 caras (objeto {faceIndex: cells}) en el array completo. */
export function assembleFaces(facesByIndex, grid){
  const per = grid * grid;
  const indices = new Array(FACE_COUNT * per);
  for (let f = 0; f < FACE_COUNT; f++){
    const cells = facesByIndex[f];
    if (!cells) throw new Error(`Falta la cara ${f + 1} de ${FACE_COUNT}.`);
    for (let i = 0; i < per; i++) indices[f * per + i] = cells[i];
  }
  return indices;
}

/** Convierte las 6 caras capturadas en payload, reutilizando el pipeline congelado. */
export function facesToPayload(facesByIndex, grid, parity = RS_PARITY){
  const indices = assembleFaces(facesByIndex, grid);
  const rawBytes = colorIndicesToPayload(indices, capacityBytesForGrid(grid));
  return rsDecodeRawToPayload(rawBytes, grid, parity); // { payload, totalCorrected }
}

/* ---- Partes Shamir como cubos escaneables ----
   Una parte usa SHARE_GRID y NO lleva Reed-Solomon: el ensamblado va directo
   de colores a bytes de la parte (igual que la lectura de lámina de parte). */

/** ¿Esta cara de una parte se lee sin ninguna celda dudosa? (ver checkCapturedFace) */
export function checkShareFace(canons, slotHint){
  return { ok: readFacesUnchecked([canons], SHARE_GRID).doubtful[0] === 0, slot: slotHint };
}

function shareCanonToPayload(canonByFace, extras = {}){
  const facesByIndex = {};
  for (let f = 0; f < FACE_COUNT; f++) facesByIndex[f] = sampleFaceCells(canonByFace[f], SHARE_GRID);
  // Segunda lectura independiente, por zonas. Si coincide con la de siempre, lista;
  // si discrepan hay velo o tinte de impresión y manda la de zonas, salvo que tenga
  // dudas: las partes NO llevan corrección de errores, un color mal leído altera la
  // frase sin que nada lo delate. Mejor pedir otra toma que devolver algo corrupto.
  const field = readFacesUnchecked(Array.from({ length: FACE_COUNT }, (_, f) => [canonByFace[f], ...(extras[f] || [])]), SHARE_GRID);
  let differ = 0;
  for (let f = 0; f < FACE_COUNT; f++) for (let i = 0; i < field.cells[f].length; i++) if (field.cells[f][i] !== facesByIndex[f][i]) differ++;
  if (differ){
    const badFaces = field.doubtful.map((n, f) => n ? f : -1).filter(f => f >= 0);
    if (badFaces.length){
      const err = new Error('La parte tiene reflejos o poca luz y no se lee con seguridad. Vuelve a mostrar las caras que faltan, inclinándolas un poco.');
      err.badFaces = badFaces;
      throw err;
    }
    for (let f = 0; f < FACE_COUNT; f++) facesByIndex[f] = field.cells[f];
  }
  const indices = assembleFaces(facesByIndex, SHARE_GRID);
  return colorIndicesToPayload(indices, capacityBytesForGrid(SHARE_GRID));
}

/** Caras canónicas escaneadas de una parte → bytes de payload de la parte. */
export function shareFacesToPayload(canonByFace, extras){ return shareCanonToPayload(canonByFace, extras); }

/** Hoja 3D exportada de una parte (PNG exacto) → bytes de payload de la parte. */
export function decodeShareSheetImage(img){
  const grid = SHARE_GRID;
  const L = sheetLayout(grid);
  const off = document.createElement('canvas'); off.width = L.width; off.height = L.height;
  const ctx = off.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, L.width, L.height);
  const full = ctx.getImageData(0, 0, L.width, L.height);
  const canonByFace = {};
  for (let i = 0; i < FACE_COUNT; i++){
    const cx = L.pad + (i % L.cols) * (L.tile + L.pad);
    const cy = L.pad + Math.floor(i / L.cols) * (L.tile + L.pad);
    const corners = [[cx, cy], [cx + L.tile - 1, cy], [cx + L.tile - 1, cy + L.tile - 1], [cx, cy + L.tile - 1]];
    const det = detectTile(full.data, L.width, L.height, corners);
    if (!det.ok) throw new Error('No se reconoció una de las caras de la parte 3D.');
    canonByFace[det.faceIndex] = warpToCanonical(full.data, L.width, L.height, corners, det.rotation);
  }
  return shareCanonToPayload(canonByFace);
}

/** ¿La imagen es una hoja 3D de parte (dimensiones de SHARE_GRID)? */
export function isShareSheet(img){
  const tol = 4;
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const L = sheetLayout(SHARE_GRID);
  return Math.abs(w - L.width) <= tol && Math.abs(h - L.height) <= tol;
}
