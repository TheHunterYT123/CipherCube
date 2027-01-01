/* =========================================================
   ASSEMBLY — dónde está cada pieza en cada instante. Sin Three ni DOM de por medio:
   poseAt(t) es una función pura, así el armado se puede pausar, invertir o probar.

   Orden real del producto: cubo central → stickers → acrílico dentro del marco →
   marco a presión sobre el cubo. Unidades: 1 = 1 cm. Medidas de los STEP.
   ========================================================= */
import { Matrix4, Quaternion, Vector3, MathUtils } from 'three';

/* Cara n de la app (1 ARRIBA, 2 IZQ, 3 FRENTE, 4 DER, 5 ATRÁS, 6 ABAJO) con el marco de n
   puntos. `up` es hacia dónde mira la parte de arriba del sticker, igual que en la lámina. */
const FACES = [
  { n: [0, 1, 0], up: [0, 0, -1] },
  { n: [-1, 0, 0], up: [0, 1, 0] },
  { n: [0, 0, 1], up: [0, 1, 0] },
  { n: [1, 0, 0], up: [0, 1, 0] },
  { n: [0, 0, -1], up: [0, 1, 0] },
  { n: [0, -1, 0], up: [0, 0, 1] },
].map(({ n, up }) => {
  const N = new Vector3(...n), U = new Vector3(...up), R = new Vector3().crossVectors(U, N);
  return { n: N, q: new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(R, U, N)) };
});
export const faceQuaternion = f => FACES[f].q;

const HALF_TURN = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI);
const FRAME_Z = 3.0735 + 0.315;            // el marco apoya su respaldo en la cara del cubo
const SEAT = {
  sticker: 2.9735 + 0.008,                 // fondo del hueco de 1 mm
  acrilico: FRAME_Z - 0.15,                // 3 mm, asentado dentro del marco
  marco: FRAME_Z,
};
const HOVER = { sticker: 5.4, acrilico: 6.7, marco: 8.4 };

// Primero las caras de atrás; las tres que se ven al final cierran el armado.
const ORDER = [4, 1, 5, 3, 2, 0];
const rank = f => ORDER.indexOf(f);

const smooth = x => x * x * x * (x * (6 * x - 15) + 10);
const out = x => 1 - Math.pow(1 - x, 3);
const span = (t, a, d) => MathUtils.clamp((t - a) / d, 0, 1);
/** Encaje a presión: acelera y se detiene en seco, como un clip. */
const snap = x => (x < 0.8 ? 0.94 * Math.pow(x / 0.8, 2.2) : 0.94 + 0.06 * out((x - 0.8) / 0.2));

export const DURATION = 7;

/* Nube inicial. Cada pieza flota en el lado de SU cara y siempre más lejos que su punto de
   espera, así ninguna atraviesa el cubo ni a otra pieza en el camino.
   Por cara: [lejanía, a la derecha, hacia arriba] vistos de frente a esa cara. */
const CLOUD = {
  sticker:  [[8.5, -3.2, 1.0], [8.5, 1.5, -3.2], [8.5, -3.4, -2.6], [8.5, 2.6, 3.0], [8.5, 3.0, 2.5], [8.5, 2.5, 2.0]],
  acrilico: [[10.5, 3.4, 2.6], [10.5, -2.8, 2.6], [10.5, 3.4, -4.2], [10.5, -3.4, -2.6], [10.5, -3.0, 3.6], [10.5, -3.2, -1.0]],
  marco:    [[13, -1.6, -2.2], [13, 1.2, 1.6], [12.5, -5.6, 2.2], [13, 3.2, -1.2], [12.5, 2.2, -2.4], [12.5, 1.6, -1.6]],
};
const scatter = {};
Object.entries(CLOUD).forEach(([kind, list], k) => {
  scatter[kind] = list.map(([far, x, y], f) => {
    const a = f * 2.4 + k * 1.9;
    return {
      p: new Vector3(x, y, far).applyQuaternion(FACES[f].q),
      q: new Quaternion().setFromAxisAngle(new Vector3(Math.sin(a), Math.cos(a), 0.6 * Math.sin(a * 1.7)).normalize(), 0.55 + 0.2 * Math.sin(a * 3)),
      sway: a * 3,
    };
  });
});

const home = new Vector3(), at = new Vector3(), qa = new Quaternion(), tilt = new Quaternion();
/** Posición y giro de una pieza en el segundo t del armado (0 … DURATION).
 *  `clock` solo mueve la flotación mientras la pieza sigue suelta. */
export function poseAt(kind, f, t, clock, pos, quat) {
  const { n, q } = FACES[f], i = rank(f), s = scatter[kind][f];
  const isSticker = kind === 'sticker';
  const align = smooth(isSticker ? span(t, 0.9 + i * 0.13, 1.5) : span(t, 1.7 + i * 0.13, 1.7));
  const press = isSticker ? out(span(t, 2.2 + i * 0.13, 0.7)) : snap(span(t, 4.4 + i * 0.24, 0.85));
  // El acrílico entra al marco ANTES de que el marco baje; después viajan juntos.
  const intoFrame = smooth(span(t, 3.3 + i * 0.1, 0.9));

  let hover = HOVER[kind];
  if (kind === 'acrilico') hover += intoFrame * (HOVER.marco - 0.15 - HOVER.acrilico);
  home.copy(n).multiplyScalar(MathUtils.lerp(hover, SEAT[kind], press));

  const loose = 1 - align;
  at.copy(s.p);
  at.y += Math.sin(clock * 0.9 + s.sway) * 0.28;
  pos.lerpVectors(at, home, align);
  qa.copy(q); if (kind === 'marco') qa.multiply(HALF_TURN); // los puntos quedan en la esquina sin marca del sticker
  quat.slerpQuaternions(tilt.multiplyQuaternions(qa, s.q), qa, align);
  return { appear: out(span(t, (i % 3) * 0.1 + (isSticker ? 0.1 : 0.2), 0.8)), loose };
}
/** 0 = piezas flotando, 1 = cubo cerrado. Para la cámara y la sombra. */
export const closeness = t => smooth(span(t, 4.1, 2.9));
