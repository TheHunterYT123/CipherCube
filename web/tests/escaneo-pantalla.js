/* Prueba en navegador (consola de `npm run dev`):
     (await import('/tests/escaneo-pantalla.js')).probar()
   Muestra cada cara como lo hace el modo escaneo, la degrada como una cámara (giro, escala,
   desenfoque, curva de tono, ruido) y la lee con el escáner REAL de la app. */
import { detectFromCenter, detectTile, straightenTile, checkCapturedFace, decodeCanonicalFaces } from '../../js/cube3d.js';
import { TIERS, tryDecryptPayload } from '../../js/crypto.js';
import demo from '../src/data/cubo-demo.json';

const N = 720, M = Math.round(N * 0.09), guide = [[M, M], [N - M, M], [N - M, N - M], [M, N - M]];
function camera(src, { deg, scale, blur, gamma, noise }) {
  const cv = document.createElement('canvas'); cv.width = cv.height = N;
  const c = cv.getContext('2d', { willReadFrequently: true });
  c.fillStyle = '#777'; c.fillRect(0, 0, N, N); c.filter = `blur(${blur}px)`;
  const k = (N * 0.82 * scale) / src.face;
  c.translate(N / 2 + 6, N / 2 - 5); c.rotate(deg * Math.PI / 180); c.scale(k, k);
  c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--color-bg'); c.fillRect(-src.cx, -src.cy, src.el.width, src.el.height); // el lienzo es transparente
  c.drawImage(src.el, -src.cx, -src.cy);
  const img = c.getImageData(0, 0, N, N);
  for (let i = 0; i < img.data.length; i++) if (i % 4 < 3) img.data[i] = 255 * Math.pow(img.data[i] / 255, gamma) * 0.92 + (Math.random() - 0.5) * noise;
  return img.data;
}
export async function probar(stage = window.__stage) {
  const shots = { limpia: { deg: 0, scale: 1, blur: 0, gamma: 1, noise: 0 }, normal: { deg: 2, scale: 0.95, blur: 1, gamma: 0.85, noise: 14 }, dificil: { deg: -5, scale: 0.86, blur: 1.6, gamma: 1.25, noise: 26 } };
  const canons = Object.fromEntries(Object.keys(shots).map(k => [k, {}])), proven = {}, out = {};
  for (let f = 0; f < 6; f++) {
    stage.showFace(f);
    await new Promise(r => setTimeout(r, 1500));
    const el = stage.renderAt(7), r = el.getBoundingClientRect(), px = el.width / r.width;
    const pxPerCm = Math.min(r.width, r.height) / 10.2 * px;
    const src = { el, cx: el.width / 2, cy: el.height / 2, face: 7.38 * pxPerCm };
    for (const [name, o] of Object.entries(shots)) {
      const data = camera(src, o);
      let det = detectFromCenter(data, N, N, guide); if (!det.ok) det = detectTile(data, N, N, guide);
      if (!det.ok) { (out[name] ??= []).push(`cara ${f + 1}: no detectada`); continue; }
      const { canon } = straightenTile(data, N, N, det, guide);
      canons[name][f] = canon; if (checkCapturedFace([canon], f, TIERS).ok) proven[name] = (proven[name] || 0) + 1;
    }
  }
  stage.showFace(null);
  for (const name of Object.keys(shots)) {
    try {
      const { payload } = decodeCanonicalFaces(canons[name], TIERS);
      const a = await tryDecryptPayload(payload, demo.fraseReal), b = await tryDecryptPayload(payload, demo.fraseSenuelo);
      out[name] = { carasDemostradas: proven[name] || 0, real: a.text, senuelo: b.text };
    } catch (e) { out[name] = { carasDemostradas: proven[name] || 0, error: e.message, notas: out[name] }; }
  }
  return out;
}
