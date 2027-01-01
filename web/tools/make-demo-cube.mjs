/* Genera el cubo de demostración de la web con el MISMO código de la app:
     npm run cubo-demo
   Lee ../cubo-demo.local.json (frases y textos; NO se sube: trae el código de descuento)
   y escribe:
     public/cubo/caras.png     las 6 caras, dibujadas por drawFaceTileV2
     src/data/cubo-demo.json   el contenido CIFRADO, para la demostración de la página */
import fs from 'node:fs';
import zlib from 'node:zlib';

const c = await import('../../js/crypto.js');
const { drawFaceTileV2, faceSliceFromColorIndices } = await import('../../js/cube3d.js');
const cfg = JSON.parse(fs.readFileSync(new URL('../cubo-demo.local.json', import.meta.url)));

const built = await c.buildPayload({
  tier: 'mini', hiddenEnabled: true,
  decoyPass: cfg.fraseSenuelo, decoyText: cfg.textoSenuelo,
  realPass: cfg.fraseReal, secretText: cfg.textoReal,
});
for (const [frase, texto] of [[cfg.fraseSenuelo, cfg.textoSenuelo], [cfg.fraseReal, cfg.textoReal]]) {
  if ((await c.tryDecryptPayload(built.payload, frase)).text !== texto) throw new Error('El cubo no abre con su propia frase.');
}
// La otra mitad de un cubo SIN volumen oculto: puro ruido. La página la enseña junto a la
// del cubo de arriba, que sí guarda un secreto, para que se vea que son indistinguibles.
const sinOculto = await c.buildPayload({ tier: 'mini', hiddenEnabled: false, realPass: cfg.fraseReal, secretText: 'x' });
const MITAD = c.HEADER_SIZE + Math.floor((built.payload.length - c.HEADER_SIZE) / 2);
const b64 = u => Buffer.from(u).toString('base64');
const indices = c.payloadToColorIndices(c.rsEncodePayloadToRaw(built.payload, built.grid, built.parity));

/* Lienzo mínimo: drawFaceTileV2 solo pinta rectángulos. El texto de la cara va en negro
   sobre el marco negro (no se ve), así que se omite. */
function fakeCanvas() {
  const cv = { width: 0, height: 0, px: null };
  const rgb = s => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));
  const ctx = {
    fillStyle: '', strokeStyle: '', lineWidth: 1,
    fillRect(x, y, w, h) {
      cv.px ??= new Uint8Array(cv.width * cv.height * 3);
      const col = rgb(ctx.fillStyle), S = cv.width;
      for (let j = Math.max(0, Math.round(y)); j < Math.min(S, Math.round(y + h)); j++)
        for (let i = Math.max(0, Math.round(x)); i < Math.min(S, Math.round(x + w)); i++) cv.px.set(col, (j * S + i) * 3);
    },
    strokeRect(x, y, w, h) {
      const f = ctx.fillStyle; ctx.fillStyle = ctx.strokeStyle;
      ctx.fillRect(x, y, w, 1); ctx.fillRect(x, y + h - 1, w, 1); ctx.fillRect(x, y, 1, h); ctx.fillRect(x + w - 1, y, 1, h);
      ctx.fillStyle = f;
    },
    fillText() {},
  };
  cv.getContext = () => ctx;
  return cv;
}

const UP = 2, COLS = 3, ROWS = 2; // ampliación por vecino más cercano: bordes de celda nítidos
const tiles = Array.from({ length: 6 }, (_, f) => { const cv = fakeCanvas(); drawFaceTileV2(cv, faceSliceFromColorIndices(indices, built.grid, f), built.grid, f); return cv; });
const T = tiles[0].width * UP, W = T * COLS, H = T * ROWS;
const pal = new Map(), rows = Buffer.alloc((W + 1) * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const t = tiles[Math.floor(y / T) * COLS + Math.floor(x / T)];
  const i = (Math.floor((y % T) / UP) * t.width + Math.floor((x % T) / UP)) * 3;
  const k = (t.px[i] << 16) | (t.px[i + 1] << 8) | t.px[i + 2];
  if (!pal.has(k)) pal.set(k, pal.size);
  rows[y * (W + 1) + 1 + x] = pal.get(k);
}
const chunk = (type, data) => {
  const b = Buffer.concat([Buffer.from(type), data]), o = Buffer.alloc(b.length + 8);
  o.writeUInt32BE(data.length, 0); b.copy(o, 4); o.writeUInt32BE(zlib.crc32(b), b.length + 4); return o;
};
const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head.set([8, 3, 0, 0, 0], 8);
const plte = Buffer.from([...pal.keys()].flatMap(k => [k >> 16, (k >> 8) & 255, k & 255]));
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('PLTE', plte), chunk('IDAT', zlib.deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
fs.writeFileSync(new URL('../public/cubo/caras.png', import.meta.url), png);
fs.writeFileSync(new URL('../src/data/cubo-demo.json', import.meta.url), JSON.stringify({
  cifrado: b64(built.payload), mitadRuido: b64(sinOculto.payload.slice(MITAD)), inicioMitad: MITAD, fraseSenuelo: cfg.fraseSenuelo, fraseReal: cfg.fraseReal,
}, null, 2) + '\n');
console.log(`caras.png ${W}×${H} · ${(png.length / 1024).toFixed(0)} KB · ${pal.size} colores`);
