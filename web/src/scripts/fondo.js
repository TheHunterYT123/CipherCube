import demo from '../data/cubo-demo.json';
import { bytes, cellAt, PALETTE } from './mosaico.js';

const CELL = 34;

export function initFondo(canvas) {
  const data = bytes(demo.cifrado), ctx = canvas.getContext('2d'), total = Math.floor(data.length * 8 / 3);
  let w = 0, h = 0, dark = false, queued = false, lastRow = -1;

  function draw() {
    queued = false;
    const shift = scrollY * 0.22, first = Math.floor(shift / CELL);
    if (first !== lastRow) { // las celdas solo se repintan al cambiar de fila; entre medio, se desliza el lienzo
      lastRow = first;
      ctx.clearRect(0, 0, w, h + CELL);
      const cols = Math.ceil(w / CELL), rows = Math.ceil(h / CELL) + 1, line = dark ? 255 : 10;
      ctx.fillStyle = `rgba(${line},${line},${line},${dark ? 0.035 : 0.04})`;
      for (let c = 0; c <= cols; c++) ctx.fillRect(c * CELL, 0, 1, h + CELL);
      for (let r = 0; r <= rows; r++) ctx.fillRect(0, r * CELL, w, 1);
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const row = first + r, i = (row * 61 + c * 7) % total, v = cellAt(data, i), n = cellAt(data, (i * 5 + row) % total);
        // Denso en los bordes y vacío donde se lee; una onda lenta decide qué borde se llena.
        const x = c / cols, edge = Math.max(Math.pow(Math.abs(x - 0.5) * 2, 4.6), 0) * (0.55 + 0.45 * Math.sin(row * 0.21 + (x > 0.5 ? 0 : 2.6)));
        if (n / 8 + 0.12 > edge * 1.15) continue;
        ctx.globalAlpha = (dark ? 0.2 : 0.19) * edge;
        ctx.fillStyle = v === 7 ? (dark ? '#8d929c' : PALETTE[7]) : PALETTE[v];
        ctx.fillRect(c * CELL + 1, r * CELL + 1, CELL - 1, CELL - 1);
      }
      ctx.globalAlpha = 1;
    }
    canvas.style.transform = `translate3d(0,${-(shift - first * CELL)}px,0)`;
  }
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  function resize() {
    const d = Math.min(devicePixelRatio || 1, 2); w = innerWidth; h = innerHeight;
    canvas.width = w * d; canvas.height = (h + CELL) * d; canvas.style.height = `${h + CELL}px`;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    dark = document.documentElement.dataset.theme === 'dark'; lastRow = -1; queue();
  }
  addEventListener('resize', resize); addEventListener('scroll', queue, { passive: true });
  document.addEventListener('tema', resize);
  resize();
}
