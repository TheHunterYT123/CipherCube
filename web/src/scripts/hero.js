/* Une la escena 3D con los botones del inicio. La escena se carga aparte: el texto y los
   enlaces funcionan antes, y también si el equipo no puede mostrar 3D. */
const FACE_MS = 3600;

export function initHero(hero) {
  const $ = s => hero.querySelector(s), host = $('.escena'), status = $('.estado');
  const btn = name => $(`[data-accion=${name}]`);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let stage = null, face = 0, auto = !reducedMotion, timer = 0;

  function fail() {
    hero.dataset.estado = 'sin3d';
    if (hero.dataset.modo) stopScan();
    stage?.destroy(); stage = null;
    $('.respaldo').hidden = false; $('.mandos').hidden = true;
    btn('escanear').hidden = true;
  }

  function onState(s) {
    if (s.lost) { fail(); return; }
    btn('armar').textContent = apart ? 'Armar' : 'Desarmar';
    btn('girar').textContent = s.spin ? 'Pausar giro' : 'Girar solo';
    btn('girar').setAttribute('aria-pressed', String(s.spin));
  }
  let apart = false;
  btn('armar').addEventListener('click', () => {
    apart = !apart;
    if (apart) stage.takeApart(); else stage.play();
    status.textContent = apart ? 'El cubo se separa en sus piezas.' : 'El cubo se arma.';
  });
  let spin = !reducedMotion;
  btn('girar').addEventListener('click', () => stage.setSpin(spin = !spin));

  /* ---- Modo escaneo ---- */
  function show(f) {
    face = (f + 6) % 6;
    stage.showFace(face);
    $('.cual').textContent = `Cara ${face + 1} de 6`;
    clearTimeout(timer);
    if (auto) timer = setTimeout(() => show(face + 1), FACE_MS);
  }
  function setAuto(on) { auto = on; btn('auto').textContent = on ? 'Pausar' : 'Pasar solas'; if (stage) show(face); }
  function startScan() {
    apart = false; hero.dataset.modo = 'escaneo'; $('.escaner').hidden = false;
    hero.scrollIntoView({ block: 'end' });
    setAuto(!reducedMotion); show(0); btn('salir').focus({ preventScroll: true });
  }
  function stopScan() {
    clearTimeout(timer); delete hero.dataset.modo; $('.escaner').hidden = true;
    if (stage) { stage.showFace(null); btn('escanear').focus({ preventScroll: true }); }
  }
  btn('escanear').addEventListener('click', startScan);
  btn('salir').addEventListener('click', stopScan);
  btn('anterior').addEventListener('click', () => { if (auto) setAuto(false); show(face - 1); });
  btn('siguiente').addEventListener('click', () => { if (auto) setAuto(false); show(face + 1); });
  btn('auto').addEventListener('click', () => setAuto(!auto));
  hero.addEventListener('keydown', e => { if (e.key === 'Escape' && hero.dataset.modo) stopScan(); });
  document.addEventListener('tema', () => stage?.refreshTheme());

  import('../cube3d/stage.js')
    .then(m => m.createStage(host, { base: host.dataset.base, reducedMotion, onState }))
    .then(s => {
      stage = s; hero.dataset.estado = 'listo';
      $('.mandos').hidden = false; btn('escanear').disabled = false;
      if (import.meta.env.DEV) window.__stage = s;
      s.play();
    })
    .catch(err => { console.warn('[cubo 3D]', err); fail(); });
}
