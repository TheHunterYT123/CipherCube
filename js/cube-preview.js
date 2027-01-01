'use strict';
/* =========================================================
   CUBE-PREVIEW — el cubo recién creado tal como queda armado: marco negro, los
   stickers reales (los mismos que se imprimen) y los puntos del 1 al 6.
   Solo CSS 3D: sin librerías y funciona sin conexión.
   ========================================================= */
import { renderAllFaceTilesV2 } from './cube3d.js';

// En el orden de FACE_ORDER: arriba, izquierda, frente, derecha, atrás, abajo.
const FACES = ['rotateX(90deg)', 'rotateY(-90deg)', '', 'rotateY(90deg)', 'rotateY(180deg)', 'rotateX(-90deg)'];

const el = (tag, className) => Object.assign(document.createElement(tag), { className });
let stop = () => {};

export function renderCubePreview(host, colorIndices, grid){
  stop(); // el cubo anterior deja de girar
  const spin = el('div', 'cubo3d-giro');
  renderAllFaceTilesV2(colorIndices, grid).forEach((tile, i) => {
    const face = el('div', 'cubo3d-cara'), pane = el('div', 'cubo3d-ventana'), dots = el('div', 'cubo3d-puntos');
    face.style.transform = `${FACES[i]} translateZ(calc(var(--lado) / 2))`;
    for (let d = 0; d <= i; d++) dots.appendChild(document.createElement('i'));
    pane.appendChild(tile); face.append(pane, dots); spin.appendChild(face);
  });
  host.replaceChildren(spin);

  let x = -26, y = -34, drag = null, raf = 0, auto = !matchMedia('(prefers-reduced-motion: reduce)').matches, last = 0;
  const draw = () => { spin.style.transform = `translateZ(calc(var(--lado) / -2)) rotateX(${x}deg) rotateY(${y}deg)`; };
  const tick = now => {
    if (!auto || !host.isConnected) return;
    if (last) y += (now - last) * 0.012;
    last = now; draw(); raf = requestAnimationFrame(tick);
  };
  host.onpointerdown = e => { drag = { x: e.clientX, y: e.clientY }; auto = false; host.setPointerCapture(e.pointerId); };
  host.onpointermove = e => {
    if (!drag) return;
    y += (e.clientX - drag.x) * 0.5;
    x = Math.max(-89, Math.min(89, x - (e.clientY - drag.y) * 0.5));
    drag = { x: e.clientX, y: e.clientY }; draw();
  };
  host.onpointerup = host.onpointercancel = () => { drag = null; };
  stop = () => cancelAnimationFrame(raf);
  draw(); if (auto) raf = requestAnimationFrame(tick);
}
