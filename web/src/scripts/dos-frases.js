/* La frase señuelo se descifra de verdad, aquí mismo, con el código de la app y el cubo del
   inicio. La real no: esa se descubre escaneando. */
import demo from '../data/cubo-demo.json';
import { bytes } from './mosaico.js';

export function initDosFrases(root) {
  const out = root.querySelector('.salida'), phrase = root.querySelector('.escrita');
  let turn = 0, note = null;
  async function show(which) {
    const mine = ++turn, real = which === 'real';
    root.querySelectorAll('[data-caso]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.caso === which)));
    phrase.textContent = real ? demo.fraseReal : demo.fraseSenuelo;
    if (real) { out.textContent = 'Otra cosa. Escanea el cubo del inicio con la aplicación y descúbrela.'; return; }
    if (note === null) {
      out.textContent = 'Descifrando…';
      try {
        const { tryDecryptPayload } = await import('../../../js/crypto.js');
        note = (await tryDecryptPayload(bytes(demo.cifrado), demo.fraseSenuelo)).text;
      } catch { if (mine === turn) out.textContent = 'Este navegador no pudo descifrarlo. Pruébalo en la aplicación.'; return; }
    }
    if (mine === turn) out.textContent = note;
  }
  root.querySelectorAll('[data-caso]').forEach(b => b.addEventListener('click', () => show(b.dataset.caso)));
  // Descifrar cuesta ~0.3 s de procesador: se espera a que esté cerca.
  new IntersectionObserver((e, io) => { if (e.some(x => x.isIntersecting)) { io.disconnect(); show('senuelo'); } }, { rootMargin: '200px' }).observe(root);
}
