'use strict';
/* =========================================================
   CUBE-PREVIEW — el cubo recién creado, armado y en 3D, con sus caras reales.
   Es la misma escena de la web (vendor/cubo3d.js, generado en web/ con
   `npm run app-3d`); se carga solo al crear un cubo.
   ========================================================= */
import { renderAllFaceTilesV2 } from './cube3d.js';

const SIDE = 720, COLS = 3;
let stage = null, run = 0;

function atlas(tiles){
  const cv = document.createElement('canvas'); cv.width = SIDE * COLS; cv.height = SIDE * 2;
  const ctx = cv.getContext('2d'); ctx.imageSmoothingEnabled = false;
  tiles.forEach((t, i) => ctx.drawImage(t, (i % COLS) * SIDE, Math.floor(i / COLS) * SIDE, SIDE, SIDE));
  return cv;
}
/** Sin 3D en este equipo: las seis caras, tal como se imprimen. */
function flat(host, tiles){
  stage?.destroy(); stage = null;
  host.classList.add('plano'); host.replaceChildren(...tiles);
}

export async function renderCubePreview(host, colorIndices, grid){
  const mine = ++run, tiles = renderAllFaceTilesV2(colorIndices, grid);
  closeCubePreview(); run = mine;
  host.classList.remove('plano'); host.replaceChildren(); host.classList.add('cargando');
  try{
    const { createStage } = await import('../vendor/cubo3d.js');
    const made = await createStage(host, {
      model: './assets/ciphercube.glb', faces: atlas(tiles), assembled: true,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      onState: s => { if (s.lost) flat(host, tiles); },
    });
    if (mine !== run){ made.destroy(); return; }
    stage = made;
  } catch(e){ console.warn('[cubo 3D]', e); if (mine === run) flat(host, tiles); }
  finally{ if (mine === run) host.classList.remove('cargando'); }
}
export function closeCubePreview(){ run++; stage?.destroy(); stage = null; }
document.addEventListener('cc:theme-changed', () => stage?.refreshTheme());
