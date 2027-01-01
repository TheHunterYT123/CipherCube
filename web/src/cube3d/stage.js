/* =========================================================
   STAGE — escena del cubo: cámara, luces, armado, arrastre y modo escaneo.

   const stage = await createStage(host, { base, reducedMotion, onState });
   stage.play() / takeApart() / setSpin(bool) / showFace(n|null) / refreshTheme() / destroy()
   Solo dibuja mientras el lienzo está a la vista.
   ========================================================= */
import {
  CanvasTexture, Color, DirectionalLight, Group, MathUtils, Mesh, MeshBasicMaterial, NeutralToneMapping,
  PCFShadowMap, PerspectiveCamera, PlaneGeometry, Quaternion, Scene, Vector3, WebGLRenderer,
} from 'three';
import { loadModel } from './model.js';
import { studioEnvironment } from './materials.js';
import { closeness, DURATION, faceQuaternion, poseAt } from './assembly.js';

const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0);
const REST = new Quaternion().setFromAxisAngle(X, 0.5).multiply(new Quaternion().setFromAxisAngle(Y, -0.66));
const TABLE = Y.clone().applyQuaternion(REST); // eje del giro de exhibición: el cubo derecho, visto un poco desde arriba
const FOV = 24;

function softShadow() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const c = cv.getContext('2d'), g = c.createRadialGradient(64, 64, 4, 64, 64, 64);
  g.addColorStop(0, 'rgba(0,0,0,.55)'); g.addColorStop(0.45, 'rgba(0,0,0,.2)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = g; c.fillRect(0, 0, 128, 128);
  const m = new Mesh(new PlaneGeometry(13, 13), new MeshBasicMaterial({ map: new CanvasTexture(cv), transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.y = -6.1;
  return m;
}

export async function createStage(host, { base = '/', model: modelUrl = `${base}cubo/ciphercube.glb`, faces = null, assembled = false, reducedMotion = false, onState = () => {} } = {}) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = PCFShadowMap;
  let model;
  try { model = await loadModel({ model: modelUrl, faces, demo: `${base}cubo/caras.png` }); } catch (e) { renderer.dispose(); throw e; }
  const { centro, pieces, mats } = model;

  const scene = new Scene(), cube = new Group(), camera = new PerspectiveCamera(FOV, 1, 1, 200);
  const key = new DirectionalLight(0xffffff, 1.6);
  key.position.set(-7, 15, 11); key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024); key.shadow.bias = -0.0006; key.shadow.normalBias = 0.03; key.shadow.radius = 4;
  Object.assign(key.shadow.camera, { left: -13, right: 13, top: 13, bottom: -13, near: 1, far: 45 });
  const ground = softShadow();
  cube.add(centro, ...pieces.sticker, ...pieces.acrilico, ...pieces.marco);
  scene.add(cube, key, ground);

  /* ---- Tema ---- */
  let env = null, dark = false;
  function refreshTheme() {
    const css = getComputedStyle(host);
    const l = {}; new Color(css.getPropertyValue('--color-bg').trim() || '#FFFFFF').getHSL(l); dark = l.l < 0.5;
    env?.dispose(); env = studioEnvironment(renderer, dark);
    scene.environment = env.texture;
    key.intensity = dark ? 1.3 : 1.6;
    mats.filo.opacity = dark ? 0.1 : 0.14;
    wake();
  }

  /* ---- Encuadre: el cubo cabe siempre en la zona libre que deja el texto ---- */
  let w = 0, h = 0, dpr = Math.min(window.devicePixelRatio || 1, 2);
  function resize() {
    const r = host.getBoundingClientRect();
    if (!r.width || !r.height) return;
    w = r.width; h = r.height;
    renderer.setPixelRatio(dpr); renderer.setSize(w, h, false);
    camera.aspect = w / h;
    wake();
  }
  let scanK = 0;
  function frameCamera(k) {
    const css = getComputedStyle(host), num = n => parseFloat(css.getPropertyValue(n)) || 0;
    // --hueco-x / --hueco-y: fracción del lienzo que ocupa el texto (izquierda / arriba)
    const gx = num('--hueco-x') * (1 - scanK), gy = num('--hueco-y') * (1 - scanK);
    const halfH = MathUtils.lerp(MathUtils.lerp(13, 7.1, k), 5.1, scanK);
    const halfW = MathUtils.lerp(MathUtils.lerp(16.5, 6.9, k), 5.1, scanK);
    const freeW = w * (1 - gx), freeH = h * (1 - gy);
    const pxPerCm = Math.min(freeW / (2 * halfW), freeH / (2 * halfH));
    camera.position.set(0, 0, (h / pxPerCm / 2) / Math.tan(MathUtils.degToRad(FOV / 2)) + 3.7 * scanK);
    camera.setViewOffset(w, h, -gx * w / 2, -gy * h / 2, w, h);
  }

  /* ---- Estado ---- */
  let t = reducedMotion || assembled ? DURATION : 0, dir = 0, clock = 0;
  let spinOn = !reducedMotion, face = null, touched = -1e9;
  const turn = REST.clone(), vel = { x: 0, y: 0 }, dq = new Quaternion(), goal = new Quaternion();
  const pos = new Vector3(), quat = new Quaternion();

  function place() {
    for (const kind of ['sticker', 'acrilico', 'marco']) {
      pieces[kind].forEach((obj, f) => {
        const { appear } = poseAt(kind, f, t, clock, pos, quat);
        obj.position.copy(pos); obj.quaternion.copy(quat); obj.scale.setScalar(Math.max(0.001, appear));
      });
    }
  }
  /** Tras soltarlo, el cubo se asienta sobre la cara que quedó más cerca del suelo. */
  const axis = new Vector3(), best = new Vector3();
  function settle(amount) {
    let top = -2;
    for (const f of [0, 1, 2, 3, 4, 5]) {
      axis.set(0, 0, 1).applyQuaternion(faceQuaternion(f)).applyQuaternion(turn);
      const d = axis.dot(TABLE); if (d > top) { top = d; best.copy(axis); }
    }
    goal.setFromUnitVectors(best, TABLE).multiply(turn);
    turn.slerp(goal, amount);
  }
  function rotate(ax, ay) {
    turn.premultiply(dq.setFromAxisAngle(Y, ay)).premultiply(dq.setFromAxisAngle(X, ax)).normalize();
  }

  function step(dt) {
    clock += dt;
    if (dir) {
      const prev = t;
      t = MathUtils.clamp(t + dir * dt, 0, DURATION);
      if (t === prev || t === 0 || t === DURATION) { dir = 0; onState(state()); }
    }
    const k = closeness(t);
    scanK = MathUtils.damp(scanK, face === null ? 0 : 1, 6, dt);
    if (scanK < 0.001) scanK = 0; else if (scanK > 0.999) scanK = 1;

    if (face !== null) {
      goal.copy(faceQuaternion(face)).invert();
      turn.slerp(goal, 1 - Math.exp(-7 * dt));
      if (turn.angleTo(goal) < 0.002) turn.copy(goal);
    } else if (!drag) {
      vel.x *= Math.exp(-2.6 * dt); vel.y *= Math.exp(-2.6 * dt);
      const idle = spinOn ? MathUtils.smoothstep(clock - touched, 1.2, 3) : 0;
      const arriving = dir > 0 ? 0.1 + 0.55 * k * (1 - k) * 4 : 0; // giro que acompaña al cierre
      rotate(vel.x * dt, vel.y * dt);
      if (idle && k > 0.5) settle(1 - Math.exp(-1.8 * idle * dt));
      turn.premultiply(dq.setFromAxisAngle(TABLE, Math.max(arriving, 0.2 * idle * k) * dt)).normalize();
    }
    cube.quaternion.copy(turn);
    cube.position.y = (1 - scanK) * k * Math.sin(clock * 0.8) * (spinOn ? 0.12 : 0);
    place();
    frameCamera(k);

    // Para escanear: color plano y sin brillos, como una foto bien iluminada.
    mats.sticker.emissiveIntensity = MathUtils.lerp(0.22, 1, scanK); mats.sticker.color.setScalar(0.85 * (1 - scanK));
    mats.reflejo.opacity = 1 - scanK;
    mats.acrilico.opacity = 0.07 * (1 - scanK);
    ground.material.opacity = (dark ? 0.5 : 0.75) * k * (1 - scanK);
  }

  /* ---- Bucle: se detiene fuera de pantalla o cuando no hay nada que mover ---- */
  let raf = 0, last = 0, visible = true, slow = 0, frames = 0;
  const busy = () => dir || drag || spinOn || t < DURATION || Math.abs(vel.x) + Math.abs(vel.y) > 0.01
    || (face === null ? scanK > 0 : scanK < 1 || turn.angleTo(goal) > 0);
  function tick(now) {
    raf = 0;
    const raw = (now - last) / 1000; last = now;
    step(Math.min(raw || 0.016, 0.05));
    renderer.render(scene, camera);
    traceGrip(closeness(t));
    // Equipo modesto: si no llega a ~40 fps baja la resolución, nunca la geometría.
    if (raw > 0.001 && raw < 0.25) { frames++; if (raw > 0.026) slow++; }
    if (frames === 45) { if (slow > 24 && dpr > 1) { dpr = Math.max(1, dpr - 0.5); resize(); } frames = slow = 0; }
    if (visible && !document.hidden && busy()) raf = requestAnimationFrame(tick);
  }
  function wake() { if (!raf && visible && !document.hidden && w) { last = performance.now(); raf = requestAnimationFrame(tick); } }

  /* ---- Arrastre: solo sobre el cubo ----
     El lienzo ocupa todo el inicio, así que no recibe el puntero: lo hace un "asa" invisible
     recortada a la silueta del cubo. Fuera de ella se selecciona texto y se desplaza la página.
     En táctil, sobre el cubo, el gesto vertical también desplaza; el horizontal lo gira. */
  const el = renderer.domElement, grip = document.createElement('div');
  el.style.pointerEvents = 'none'; grip.className = 'asa';
  let drag = null, outline = '';
  const corner = new Vector3();
  function traceGrip(k) {
    const half = MathUtils.lerp(5.6, 3.75, k), pts = [];
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? half : -half, i & 2 ? half : -half, i & 4 ? half : -half).applyMatrix4(cube.matrixWorld).project(camera);
      pts.push([Math.round((corner.x + 1) * w / 2), Math.round((1 - corner.y) * h / 2)]);
    }
    // Envolvente convexa (cadena monótona): la silueta exacta de un cubo.
    pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const half2 = list => { const s = []; for (const p of list) { while (s.length > 1 && (s.at(-1)[0] - s.at(-2)[0]) * (p[1] - s.at(-2)[1]) - (s.at(-1)[1] - s.at(-2)[1]) * (p[0] - s.at(-2)[0]) <= 0) s.pop(); s.push(p); } s.pop(); return s; };
    const next = face !== null ? 'polygon(0 0)' : `polygon(${[...half2(pts), ...half2(pts.slice().reverse())].map(p => p[0] + 'px ' + p[1] + 'px').join(',')})`;
    if (next !== outline) grip.style.clipPath = outline = next;
  }
  const down = e => {
    if (face !== null || e.button) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now() };
    vel.x = vel.y = 0; grip.setPointerCapture(e.pointerId); host.classList.add('arrastrando'); wake();
  };
  const move = e => {
    if (!drag || e.pointerId !== drag.id) return;
    const now = performance.now(), dt = Math.max(8, now - drag.at) / 1000, k = 0.0085;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    // Con el dedo, hasta saber si va de lado no se gira: podría estar desplazando la página.
    if (e.pointerType === 'touch' && !drag.going) { if (Math.abs(dx) < 6 || Math.abs(dx) < Math.abs(dy)) return; drag.going = true; }
    const ay = dx * k, ax = dy * k;
    rotate(ax, ay);
    vel.x = MathUtils.lerp(vel.x, ax / dt, 0.35); vel.y = MathUtils.lerp(vel.y, ay / dt, 0.35);
    Object.assign(drag, { x: e.clientX, y: e.clientY, at: now }); wake();
  };
  const up = e => {
    if (!drag || e.pointerId !== drag.id) return;
    if (performance.now() - drag.at > 90) vel.x = vel.y = 0;
    drag = null; touched = clock; host.classList.remove('arrastrando'); wake();
  };
  const keys = e => {
    const d = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
    if (!d || face !== null) return;
    e.preventDefault(); vel.x = d[0] * 2.2; vel.y = d[1] * 2.2; touched = clock; wake();
  };
  grip.addEventListener('pointerdown', down); grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
  grip.tabIndex = 0; grip.setAttribute('role', 'img');
  grip.setAttribute('aria-label', 'Modelo 3D del CipherCube. Arrástralo o usa las flechas para girarlo.');
  grip.addEventListener('keydown', keys);
  const lost = e => { e.preventDefault(); onState({ ...state(), lost: true }); };
  el.addEventListener('webglcontextlost', lost);

  const ro = new ResizeObserver(resize); ro.observe(host);
  const io = new IntersectionObserver(([x]) => { visible = x.isIntersecting; wake(); }); io.observe(host);
  document.addEventListener('visibilitychange', wake);

  const state = () => ({ assembled: t === DURATION, moving: dir !== 0, spin: spinOn, face });
  host.append(el, grip);
  resize(); refreshTheme();
  await renderer.compileAsync(scene, camera);

  return {
    play() { if (reducedMotion) t = DURATION; else dir = 1; wake(); onState(state()); },
    takeApart() { face = null; if (reducedMotion) t = 0; else dir = -1; wake(); onState(state()); },
    setSpin(on) { spinOn = on; wake(); onState(state()); },
    /** Pone una cara de frente (0…5) o vuelve al modo normal (null). */
    showFace(f) {
      if (f !== null) { t = DURATION; dir = 0; goal.copy(faceQuaternion(f)).invert(); }
      else { goal.copy(REST); turn.copy(REST); touched = clock; vel.x = vel.y = 0; }
      face = f; wake(); onState(state());
    },
    refreshTheme,
    /** Instante exacto y un cuadro dibujado: para las pruebas y la imagen de respaldo. */
    renderAt(sec, shadow = true) { t = sec; dir = 0; step(0); if (!shadow) ground.material.opacity = 0; renderer.render(scene, camera); return el; },
    destroy() {
      cancelAnimationFrame(raf); raf = 0; visible = false; ro.disconnect(); io.disconnect();
      document.removeEventListener('visibilitychange', wake);
      env?.dispose(); renderer.dispose(); el.remove(); grip.remove();
    },
  };
}
