/* Medidor de capacidad: usa las mismas funciones con las que la app decide si un texto cabe. */
import { packText, maxSecretBytes, TIERS } from '../../../js/crypto.js';
import demo from '../data/cubo-demo.json';
import { bytes, cellAt, PALETTE } from './mosaico.js';

const EJEMPLOS = {
  codigos: 'Correo principal\n4821-9037  7719-2046  3358-6102  9904-1187\n6642-5390  1275-8863  5081-4429  2936-7705\n\nBanco\n8H2K-QP4M  T7XC-93VN  LW5R-6DJA  M3ZB-Y8EF\n\nGestor de contraseñas\nA3-9F2KD7-Q8MXPL-4TZ6W-C2HNV-7RJBE-5YGUS',
  cuentas: Array.from({ length: 12 }, (_, i) => {
    const s = ['correo', 'banco', 'nube', 'fotos', 'trabajo', 'escuela', 'tienda', 'seguro', 'luz', 'teléfono', 'música', 'router'][i];
    const k = ['Lirio7!cobre', 'Tren#48niebla', 'Pino_rojo92', 'Faro*azul31', 'Mesa+trigo05', 'Nube=sal77', 'Roca?menta64', 'Vela%gris18', 'Arco&limon83', 'Duna$uva29', 'Lago~cedro50', 'Hilo^coral46'][i];
    return `${s}: ana.r${i + 1} / ${k}`;
  }).join('\n'),
  carta: 'Querida Inés:\n\nSi estás leyendo esto es porque encontraste el cubo y recordaste la frase que repetíamos en la cocina de la abuela. Sabía que lo lograrías.\n\nEn el cajón de abajo de mi escritorio hay un sobre con las escrituras y la lista de los recibos que siguen a mi nombre. La llave pequeña abre la caja del clóset. Ahí está lo demás.\n\nNo corras. Nada de eso es urgente. Lo único urgente es que sepas que cada tarde que pasamos arreglando el jardín valió más que todo lo que hay en esa caja.\n\nCuida las bugambilias.\n\nTu papá',
};

export function initCapacidad(root) {
  const $ = s => root.querySelector(s), area = $('textarea'), dual = $('.doble'), canvas = $('canvas'), ctx = canvas.getContext('2d');
  const data = bytes(demo.cifrado), N = canvas.width, ALL = N * N;
  let shown = 0, goal = 0, raf = 0, run = 0;

  function paint(ratio) {
    const full = Math.round(Math.min(1, ratio) * ALL), dark = document.documentElement.dataset.theme === 'dark';
    for (let i = 0; i < ALL; i++) {
      ctx.fillStyle = i < full ? PALETTE[cellAt(data, i)] : ((i + Math.floor(i / N)) % 2 ? (dark ? '#2c2f37' : '#d9dce2') : (dark ? '#272a31' : '#e0e3e8'));
      ctx.fillRect(i % N, Math.floor(i / N), 1, 1);
    }
  }
  function animate() {
    raf = 0; shown += (goal - shown) * 0.2;
    if (Math.abs(goal - shown) < 0.002 || matchMedia('(prefers-reduced-motion: reduce)').matches) shown = goal;
    paint(shown); if (shown !== goal) raf = requestAnimationFrame(animate);
  }
  async function measure() {
    const mine = ++run, max = maxSecretBytes(TIERS.mini.grid, undefined, dual.checked), used = area.value ? (await packText(area.value)).bytes.length : 0;
    if (mine !== run) return;
    $('.lectura strong').textContent = used; $('.lectura span').textContent = `de ${max} bytes`;
    root.classList.toggle('pasado', used > max);
    $('.veredicto').textContent = !used ? 'Empieza a escribir y mira cómo se llena.'
      : used > max ? `No cabe por ${used - max} bytes. Acórtalo${dual.checked ? ' o usa una sola frase' : ' o repártelo en dos cubos'}.`
      : `Cabe. Tu texto tiene ${area.value.length} caracteres y ocupa el ${Math.max(1, Math.round(used / max * 100))} % del espacio.`;
    goal = used / max; if (!raf) raf = requestAnimationFrame(animate);
  }
  area.addEventListener('input', measure); dual.addEventListener('change', measure);
  root.querySelectorAll('[data-ejemplo]').forEach(b => b.addEventListener('click', () => { area.value = EJEMPLOS[b.dataset.ejemplo]; measure(); }));
  document.addEventListener('tema', () => paint(shown));
  area.value = EJEMPLOS.codigos; paint(0);
  new IntersectionObserver((e, io) => { if (e.some(x => x.isIntersecting)) { io.disconnect(); measure(); } }, { threshold: 0.3 }).observe(canvas);
}
