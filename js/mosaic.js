'use strict';
/* Mosaicos decorativos con los colores del cubo: el fondo de la app y el medidor de espacio. */
import { PALETTE } from './crypto.js';

const noise = (x, y) => { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return n - Math.floor(n); };
const isDark = () => document.documentElement.dataset.theme === 'dark';

export function initBackdrop(canvas){
  const CELL = 30;
  const draw = () => {
    const d = Math.min(devicePixelRatio || 1, 2), w = innerWidth, h = innerHeight, dark = isDark(), ctx = canvas.getContext('2d');
    canvas.width = w * d; canvas.height = h * d; ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.fillStyle = dark ? 'rgba(255,255,255,.035)' : 'rgba(10,10,10,.04)';
    for (let x = 0; x < w; x += CELL) ctx.fillRect(x, 0, 1, h);
    for (let y = 0; y < h; y += CELL) ctx.fillRect(0, y, w, 1);
    // Denso en la esquina de arriba a la derecha y abajo a la izquierda; vacío donde se lee.
    const cols = Math.ceil(w / CELL), rows = Math.ceil(h / CELL);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++){
      const u = c / cols, v = r / rows, k = Math.max(0, 1 - Math.hypot((1 - u) * 1.3, v * 2.4)) + Math.max(0, 1 - Math.hypot(u * 1.3, (1 - v) * 1.9));
      if (noise(c, r) > k * 1.05) continue;
      const i = Math.floor(noise(c + 40, r + 7) * 8);
      ctx.globalAlpha = (dark ? 0.2 : 0.22) * Math.min(1, k + 0.15);
      ctx.fillStyle = i === 7 && dark ? '#8d929c' : PALETTE[i];
      ctx.fillRect(c * CELL + 1, r * CELL + 1, CELL - 1, CELL - 1);
    }
    ctx.globalAlpha = 1;
  };
  addEventListener('resize', draw); document.addEventListener('cc:theme-changed', draw); draw();
}

/** Tira de celdas que se llena de color según el espacio usado (0…1, o más si no cabe). */
export function drawMeter(canvas, ratio){
  const W = canvas.width, H = canvas.height, ctx = canvas.getContext('2d'), full = Math.ceil(Math.min(1, ratio) * W * H), dark = isDark();
  for (let i = 0; i < W * H; i++){
    const x = Math.floor(i / H), y = i % H;
    ctx.fillStyle = i < full ? PALETTE[Math.floor(noise(x + 3, y + 9) * 8)] : ((x + y) % 2 ? (dark ? '#2b2d33' : '#dfe1e6') : (dark ? '#25272c' : '#e7e9ed'));
    ctx.fillRect(x, y, 1, 1);
  }
}
