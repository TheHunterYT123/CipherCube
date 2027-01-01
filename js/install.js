'use strict';
/* =========================================================
   INSTALL — botón "Instalar". Android y computadora: abre el diálogo del navegador.
   iPhone: no existe ese diálogo, así que se explican los dos pasos.
   ========================================================= */
import { openSheet, closeSheet, showToast } from './ui.js';

const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function initInstall(){
  const btn = document.getElementById('installBtn'), sheet = document.getElementById('installSheet');
  let ask = null;
  const refresh = () => { btn.hidden = standalone() || !(ask || isIOS); };
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); ask = e; refresh(); });
  addEventListener('appinstalled', () => { ask = null; refresh(); showToast('CipherCube quedó instalada.'); });
  btn.addEventListener('click', async () => {
    if (!ask){ openSheet(sheet); return; }
    const e = ask; ask = null; e.prompt(); await e.userChoice; refresh();
  });
  sheet.addEventListener('click', e => { if (e.target === sheet || e.target.closest('button')) closeSheet(sheet); });
  refresh();
}
