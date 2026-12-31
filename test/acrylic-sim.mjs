// Helper compartido (NO es test): "fotos" sintéticas de una cara del cubo final —
// cuerpo negro de borde grueso y placa de acrílico— con física de luz LINEAL.
//
// El acrílico liso no cambia los colores: les SUMA la escena que refleja. Se modela
// un cuarto claro con la silueta oscura del teléfono en medio (borde suave) y,
// opcionalmente, una lámpara. Los niveles salen de capturas reales del usuario
// (30-dic-2026): el marco negro sube de ~12 a ~40-80 de luma sRGB → velo lineal ≈
// 0.02-0.08 del blanco.
const F = 0.07, B = 0.10, G = 0.03, DI = F + B + G, FINDER = 0.075;
const CENTERS = [[F + B / 2, F + B / 2], [1 - F - B / 2, F + B / 2], [1 - F - B / 2, 1 - F - B / 2], [F + B / 2, 1 - F - B / 2]];
const ID_X = [0.42, 0.50, 0.58], ID_Y = F + B / 2;
// Colores IMPRESOS medidos (reflectancia lineal relativa al papel), no los de la
// paleta teórica: la tinta sale más oscura que en pantalla.
const INK = [[0.60, 0.33, 0.04], [0.07, 0.38, 0.68], [0.015, 0.15, 0.06], [0.80, 0.70, 0.03], [0.012, 0.14, 0.36], [0.40, 0.10, 0.035], [0.46, 0.14, 0.27], [0.012, 0.011, 0.012]];
const BLACK = [0.012, 0.011, 0.012], WHITE = [1, 1, 1];
export const SAMPLE = 720, INSET = 0.09;
export const guide = (() => { const m = Math.round(SAMPLE * INSET), e = SAMPLE - m; return [[m, m], [e, m], [e, e], [m, e]]; })();
export function makeRng(seed){ let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

function tileInk(x, y, cells, grid, face){
  if (x < F || x > 1 - F || y < F || y > 1 - F) return BLACK;
  for (let i = 0; i < 4; i++) if (i !== 2 && Math.abs(x - CENTERS[i][0]) < FINDER / 2 && Math.abs(y - CENTERS[i][1]) < FINDER / 2) return BLACK;
  for (let b = 0; b < 3; b++) if (((face >> (2 - b)) & 1) && Math.abs(x - ID_X[b]) < FINDER * 0.35 && Math.abs(y - ID_Y) < FINDER * 0.35) return BLACK;
  if (x >= DI && x < 1 - DI && y >= DI && y < 1 - DI){ const n = (1 - 2 * DI) / grid; return INK[cells[Math.min(grid - 1, ((y - DI) / n) | 0) * grid + Math.min(grid - 1, ((x - DI) / n) | 0)]]; }
  return WHITE;
}
const smooth = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const toSrgb = v => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

/**
 * @param o.veil    velo máximo (lineal, fracción del blanco); 0 = sin acrílico
 * @param o.lamp    intensidad de una lámpara reflejada (0 = ninguna)
 * @param o.exposure exposición global; o.shade caída de luz por la sombra del teléfono (0..1)
 * @param o.warm    calidez de la luz (0 neutra, 1 bombilla)
 * @param o.tilt    inclinación del cubo en grados (perspectiva real); o.rot giro en el plano
 * @param o.fill    lado de la CARA DEL CUBO respecto a la guía; o.bezel borde negro por lado
 * @param o.bodyLuma reflectancia del cuerpo; o.table reflectancia del fondo
 * @param o.take    número de toma: mueve el reflejo, la mano y el ruido, no el patrón
 */
export function photo(cells, grid, face, o = {}, homography){
  const { veil = 0, lamp = 0, exposure = 0.85, shade = 0.15, warm = 0.2, tilt = 0, rot = 0, fill = 1, bezel = 0, blur = 0.6, noise = 1.5, seed = 1, take = 0, bodyLuma = 0.02, table = 0.35, dx = 0, dy = 0 } = o;
  const { computeHomography } = homography;
  const rnd = makeRng(seed * 7919 + take * 104729 + 13), S = SAMPLE, gs = guide[1][0] - guide[0][0];
  for (let i = 0; i < 5; i++) rnd();
  const side = gs * fill, half = side / 2, th = (rot + (rnd() - 0.5) * 1.5) * Math.PI / 180, ax = rnd() * Math.PI * 2, tl = tilt * Math.PI / 180, dist = side * 4.5;
  const jx = dx * gs + (rnd() - 0.5) * 6, jy = dy * gs + (rnd() - 0.5) * 6;
  const corners = [[-half, -half], [half, -half], [half, half], [-half, half]].map(([x, y]) => {
    const u = x * Math.cos(ax) + y * Math.sin(ax), v = -x * Math.sin(ax) + y * Math.cos(ax);
    const z = u * Math.sin(tl), uu = u * Math.cos(tl), k = dist / (dist + z);
    const X = (uu * Math.cos(ax) - v * Math.sin(ax)) * k, Y = (uu * Math.sin(ax) + v * Math.cos(ax)) * k;
    return [S / 2 + jx + X * Math.cos(th) - Y * Math.sin(th), S / 2 + jy + X * Math.sin(th) + Y * Math.cos(th)];
  });
  const H = computeHomography(corners, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  // Silueta del teléfono reflejada (rectángulo de borde suave) y lámpara. Se mueven con la toma.
  const px = 0.45 + (rnd() - 0.5) * 0.5, py = 0.5 + (rnd() - 0.5) * 0.5, pw = 0.25 + rnd() * 0.12, ph = 0.33 + rnd() * 0.12, soft = 0.05 + rnd() * 0.06;
  const lx = 0.2 + rnd() * 0.6, ly = 0.2 + rnd() * 0.6, sx = rnd() * 6.28;
  const light = [1 + 0.12 * warm, 1, 1 - 0.35 * warm], room = [1.05, 1, 0.93];
  const lin = new Float32Array(S * S * 3);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++){
    let r = 0, g = 0, b = 0;
    for (let q = 0; q < 2; q++){
      const X = x + 0.25 + q * 0.5, Y = y + 0.25 + q * 0.5, w = H[6] * X + H[7] * Y + H[8];
      const u = (H[0] * X + H[1] * Y + H[2]) / w, v = (H[3] * X + H[4] * Y + H[5]) / w;
      let ink; const onFace = u >= 0 && u <= 1 && v >= 0 && v <= 1;
      const s = 1 - 2 * bezel; const tx = (u - bezel) / s, ty = (v - bezel) / s, onTile = onFace && tx >= 0 && tx <= 1 && ty >= 0 && ty <= 1;
      if (onTile) ink = tileInk(tx, ty, cells, grid, face); else ink = onFace ? [bodyLuma, bodyLuma, bodyLuma] : [table, table * 0.95, table * 0.88];
      const il = exposure * (1 - shade * smooth(0, 1.2, (Math.cos(sx) * (tx - 0.5) + Math.sin(sx) * (ty - 0.5)) + 0.6));
      let ve = 0;
      if (onTile && (veil || lamp)){
        const inPhone = smooth(pw + soft, pw - soft, Math.abs(tx - px)) * smooth(ph + soft, ph - soft, Math.abs(ty - py));
        ve = veil * (1 - 0.93 * inPhone) * (0.75 + 0.25 * Math.sin(3 * tx + sx));
        if (lamp) ve += lamp * Math.exp(-((tx - lx) ** 2 + (ty - ly) ** 2) / (2 * 0.07 ** 2));
      }
      r += ink[0] * il * light[0] + ve * room[0]; g += ink[1] * il * light[1] + ve * room[1]; b += ink[2] * il * light[2] + ve * room[2];
    }
    const i = (y * S + x) * 3; lin[i] = r / 2; lin[i + 1] = g / 2; lin[i + 2] = b / 2;
  }
  const img = blur > 0 ? blurLinear(lin, S, blur) : lin;
  const data = new Uint8ClampedArray(S * S * 4);
  for (let i = 0; i < S * S; i++){ for (let h = 0; h < 3; h++) data[i * 4 + h] = toSrgb(Math.min(1, img[i * 3 + h])) + (rnd() + rnd() + rnd() - 1.5) * 2 * noise; data[i * 4 + 3] = 255; }
  return data;
}
function blurLinear(src, S, sigma){
  const R = Math.ceil(sigma * 2.5), k = []; let sum = 0; for (let d = -R; d <= R; d++){ const w = Math.exp(-d * d / (2 * sigma * sigma)); k.push(w); sum += w; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  // Separable; los bordes de la imagen se copian tal cual (no hay cara ahí).
  const pass = (a, st) => {
    const out = a.slice();
    for (let y = R; y < S - R; y++) for (let i = (y * S + R) * 3, e = (y * S + S - R) * 3; i < e; i++){
      let v = 0; for (let d = 0, p = i - R * st; d <= 2 * R; d++, p += st) v += k[d] * a[p];
      out[i] = v;
    }
    return out;
  };
  return pass(pass(src, 3), S * 3);
}

/** Cadena de captura del escáner en vivo: detectar → afinar → enderezar → identidad. */
export function capture(cube, data){
  const det = cube.detectTile(data, SAMPLE, SAMPLE, guide);
  if (!det.ok) return { stage: 'detección' };
  let canon, id;
  if (cube.straightenTile) ({ canon, id } = cube.straightenTile(data, SAMPLE, SAMPLE, det, guide));
  else { // versiones anteriores a v31 (para comparar)
    const corners = cube.refineTileCorners(data, SAMPLE, SAMPLE, det.corners || guide, det.rotation, { trustCorners: !!det.corners });
    canon = cube.warpToCanonical(data, SAMPLE, SAMPLE, corners, det.rotation); id = cube.readCanonicalFaceId(canon);
  }
  if (!id.ok) return { stage: 'marcas', canon };
  if (!cube.faceScanQuality(canon).ok) return { stage: 'reflejo fuerte', canon };
  return { stage: 'ok', canon, face: id.faceIndex };
}
