'use strict';
/* =========================================================
   CAMERA-LIVE — escaneo de cubo 3D cara por cara, en vivo.

   La cámara queda activa dentro del recuadro negro. El usuario coloca una
   cara dentro de la guía; cuando se detecta de forma estable, se captura
   sola, se muestra una animación para girar el cubo y se repite hasta tener
   las 6 caras.

   `createLiveScanner(config)` es una fábrica: cada instancia tiene su
   propio estado (cámara, caras capturadas, etc.), así pueden coexistir el
   escáner del cubo principal y el escáner de partes de la Bóveda sin
   pisarse. `config.onAction` recibe las 6 caras enderezadas y decide qué
   hacer (descifrar el cubo, o convertir una parte Shamir).
   ========================================================= */
import {
  FACE_LABELS, FACE_ORDER, TIERS, tryDecryptPayload, parseDecodedPayload, dataUrlForFileEntry,
} from './crypto.js';
import { detectTile, straightenTile, faceScanQuality, canonsLookSame, checkCapturedFace, decodeCanonicalFaces, diagnoseCanonicalFaces, dataSampleBoxes, FACE_COUNT } from './cube3d.js';
import { showToast, showError } from './ui.js';

const SAMPLE_SIZE = 720;        // lado del lienzo cuadrado de muestreo (más px/celda en Pro)
const GUIDE_INSET = 0.09;       // margen de la guía (coincide con el CSS .scan-frame)
const STABLE_NEEDED = 3;        // detecciones estables antes de capturar (~210 ms; el re-armado ya evita el spam, no hace falta más freno)
const DETECT_EVERY_MS = 70;     // periodicidad de detección (rápida: que "agarre" al instante)
const STABLE_MAX_MISS = 5;      // cuadros sin detección tolerados sin reiniciar la cuenta (mal pulso)
const ROTATE_PAUSE_MS = 1300;   // pausa con animación "gira el cubo"
// Anti-ametralladora SIN estados de espera: el re-armado por "detectar que el cubo
// se movió" se QUITÓ (el usuario giraba el cubo DURANTE la animación de captura —
// con el escáner pausado — y al reanudar el re-armado creía que nunca lo movió y se
// quedaba esperando). Lo que evita el spam ahora es la comparación por CONTENIDO:
// la misma cara física nunca se captura dos veces, y una cara nueva entra al instante.
const ID_CONFIRM = 2;           // lecturas de identidad IGUALES sobre la baldosa enderezada antes de capturar

// Comprobación al capturar (solo el escáner del cubo): si una cara no se puede leer
// —velo de luz sobre el acrílico, sombra— se le suman tomas de la misma cara, porque
// el reflejo cambia de sitio y el patrón no. Acotado: tras FACE_MAX_TRIES tomas la cara
// se acepta igual y decide la verificación final, así nunca deja al usuario atascado.
const FACE_MAX_TRIES = 4;
const FACE_RETRY_MS = 380;      // entre tomas: da tiempo a que el reflejo se mueva
const POOL_MAX = 16;            // tomas guardadas como máximo (memoria del teléfono)

function guideCorners(){
  const m = Math.round(SAMPLE_SIZE * GUIDE_INSET);
  const e = SAMPLE_SIZE - m;
  return [[m, m], [e, m], [e, e], [m, e]];
}

// Pistas que rotan cuando no se detecta cara. El cubo FÍSICO (cara borde a borde,
// sin margen blanco de papel) engancha peor que papel/pantalla; estas guías ayudan
// a encuadrarlo (punto 1). Rotan ~cada 1.6 s para que se lean sin agobiar.
const DETECT_HINTS = [
  'Centra una cara del cubo en el recuadro.',
  'Acércate hasta llenar el recuadro con la cara.',
  'Endereza la cara: bordes paralelos al recuadro.',
  'Evita sombras y reflejos en el borde del cubo.',
  '¿Tiene acrílico? Inclínalo un poco: que no refleje lámparas ni ventanas.',
];
function detectHint(){ return DETECT_HINTS[Math.floor(Date.now() / 1600) % DETECT_HINTS.length]; }

/**
 * Crea un escáner en vivo independiente.
 * config: {
 *   ids: { viewfinder, canvas, status, flash, rotate, completeBadge, progress, count,
 *          captureBtn, resetBtn, actionBtn, pass?, output?, reveal? },
 *   requiresPass: boolean (default true),
 *   busyLabel: string,
 *   labelComplete: string,
 *   labelIncomplete: (faltan) => string,
 *   resetAfterAction: boolean (default false),
 *   checkFace?: (canons, slotHint) => { ok, slot },   // ¿la cara ya se lee por sí sola?
 *   onAction: async (canonByFace, { pass, extras }) => void,   // lanza Error en caso de fallo
 * }
 */
export function createLiveScanner(config){
  const requiresPass = config.requiresPass !== false;

  let els = null;
  let stream = null;
  let video = null;
  let cleanCanvas = null, cleanCtx = null;
  let rafId = null;
  let running = false;
  let paused = false;
  let lastDetect = 0;
  // Seguimiento de estabilidad para captura de UN solo cuadro (lo fiable). La
  // detección barata (detectTile) cuenta estabilidad; al alcanzarla se endereza el
  // cuadro y solo se captura si pasa la COMPUERTA de calidad (readCanonicalFaceId
  // sobre la baldosa ya enderezada): así un encuadre torcido o borroso no se
  // captura como basura. Tolera cuadros perdidos para no desesperar con mal pulso.
  let stableFace = -1, stableCount = 0, stableMiss = 0;
  // Confirmación de identidad (ID_CONFIRM lecturas iguales antes de capturar).
  let pendingId = -1, pendingCount = 0;
  let lockBar = null;
  let captured = {};
  // Tomas adicionales por hueco (misma cara, otro reflejo) y reserva de tomas aún sin
  // hueco: intentos de la cara actual y caras retiradas por no leerse bien.
  let extras = {};
  let verified = {};      // huecos cuya cara ya validó sola con Reed-Solomon
  let pool = [];          // [{ canon, retired }]
  let nextTryAt = 0;
  // Caras de la parte recién agregada (resetAfterAction): siguen delante de la cámara
  // y sin esto entraban en la parte SIGUIENTE, mezclando dos partes sin aviso.
  let finished = [];
  let lastDiagnosticUrl = null;
  // Auto-verificación: apenas hay 6 caras se reconstruye el cubo (SIN frase) para
  // saber si el escaneo es bueno. `scanVersion` sube en cada captura/descarte, así
  // que la reconstrucción cacheada solo se reutiliza si las caras no cambiaron.
  let scanVersion = 0;
  let verifying = false, verifyCycles = 0;
  let lastReconstruction = null, lastVerifiedVersion = -1;

  function setStatus(text){ if (els.status) els.status.textContent = text; }

  function renderProgress(){
    els.progress.innerHTML = '';
    for (let f = 0; f < FACE_COUNT; f++){
      const dot = document.createElement('div');
      dot.className = 'face-dot' + (captured[f] ? ' done' : '');
      dot.textContent = captured[f] ? '✓' : (f + 1);
      dot.title = FACE_LABELS[FACE_ORDER[f]];
      els.progress.appendChild(dot);
    }
    const n = Object.keys(captured).length;
    els.count.textContent = `${n} / ${FACE_COUNT}`;
    const complete = n === FACE_COUNT;
    els.actionBtn.disabled = !complete;
    els.actionBtn.textContent = complete
      ? (config.labelComplete || 'Continuar')
      : (config.labelIncomplete ? config.labelIncomplete(FACE_COUNT - n) : `Continuar (faltan ${FACE_COUNT - n})`);
    els.viewfinder.classList.toggle('scan-done', complete);
    els.completeBadge.classList.toggle('show', complete);
  }

  function flash(){
    els.flash.classList.remove('show');
    void els.flash.offsetWidth; // reinicia la animación
    els.flash.classList.add('show');
  }
  /* Animación "tipo foto": congela lo que hay dentro de la guía, lo encoge y lo
     manda a una esquina del visor antes de desvanecerse. */
  function playCaptureAnimation(){
    const vf = els.viewfinder;
    if (!vf) return;
    const rect = vf.getBoundingClientRect();
    if (!rect.width) return;
    const inset = GUIDE_INSET;
    const gx = rect.width * inset, gy = rect.height * inset;
    const gw = rect.width * (1 - 2 * inset), gh = rect.height * (1 - 2 * inset);
    // Instantánea de la región dentro de la guía (del lienzo de muestreo, ya recortado).
    const m = Math.round(SAMPLE_SIZE * inset);
    const snap = document.createElement('canvas');
    snap.width = SAMPLE_SIZE - 2 * m; snap.height = SAMPLE_SIZE - 2 * m;
    snap.getContext('2d').drawImage(cleanCanvas, m, m, snap.width, snap.height, 0, 0, snap.width, snap.height);
    const fx = document.createElement('div');
    fx.className = 'capture-fx';
    fx.style.left = gx + 'px'; fx.style.top = gy + 'px';
    fx.style.width = gw + 'px'; fx.style.height = gh + 'px';
    fx.appendChild(snap);
    vf.appendChild(fx);
    // Destino: esquina superior derecha del visor, encogido.
    const scale = 0.16;
    const tx = (rect.width - 6 - (gw * scale) / 2) - (gx + gw / 2);
    const ty = (6 + (gh * scale) / 2) - (gy + gh / 2);
    requestAnimationFrame(() => {
      fx.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
      fx.classList.add('fly');
    });
    setTimeout(() => fx.remove(), 720);
  }
  function showRotateHint(){
    els.rotate.classList.add('show');
    setStatus('Capturada. Gira el cubo y muestra otra cara.');
    setTimeout(() => { els.rotate.classList.remove('show'); paused = false; if (running) setStatus('Buscando una cara…'); }, ROTATE_PAUSE_MS);
  }

  function setLock(active, frac){
    if (els.viewfinder) els.viewfinder.classList.toggle('scan-locking', !!active);
    if (lockBar) lockBar.style.width = `${Math.round(Math.min(1, frac || 0) * 100)}%`;
  }

  /** Endereza el cuadro ACTUAL del lienzo a un cuadrado canónico → { canon, id }. Afina las
   * esquinas reales del marco antes de enderezar: la detección es tolerante a
   * desalineación pero la rejilla de datos no, así que sin esto la lectura sale
   * corrida aunque la cara se haya "detectado bien". */
  function warpCurrentFrame(detection){
    const img = cleanCtx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    // Si la detección localizó la baldosa (escala + corrimiento — clave con el cubo
    // físico de margen de corte desigual), el afinado parte de ESE cuadro y activa
    // la ventana que ignora la transición falsa fondo→margen. Con la guía cruda
    // (compatibilidad) se comporta como siempre.
    return straightenTile(img.data, SAMPLE_SIZE, SAMPLE_SIZE, detection, guideCorners());
  }

  function resetStable(){ stableFace = -1; stableCount = 0; stableMiss = 0; pendingId = -1; pendingCount = 0; }

  /** Guarda UN cuadro ya enderezado como una cara. La identidad se lee de la propia
   * baldosa enderezada (readCanonicalFaceId), fiable porque las marcas caen en su
   * sitio; si no se ve el patrón, se conserva la cara que dio la detección. El
   * descifrado final reordena las caras por Reed-Solomon, así que una etiqueta
   * equivocada no es fatal. */
  /** Guarda la baldosa en el hueco `slot` (puede diferir de la etiqueta leída si
   * su lugar estaba ocupado: el descifrado no depende de la etiqueta, la
   * asignación real la resuelve Reed-Solomon). */
  function finalizeCapture(canon, slot, more = [], ok = false){
    setLock(false, 0);
    resetStable();
    extras[slot] = more;
    verified[slot] = ok;
    pool = pool.filter(p => !more.includes(p.canon));
    const isNew = !captured[slot];
    captured[slot] = canon;
    scanVersion++; lastReconstruction = null; // las caras cambiaron: invalida la cache
    flash();
    playCaptureAnimation();
    renderProgress();
    if (Object.keys(captured).length === FACE_COUNT){
      showToast('6 / 6 caras capturadas.');
      autoVerifyScan();
      return;
    }
    paused = true;
    showRotateHint();
    if (!isNew) showToast('Esa cara ya estaba: se reemplazó con la nueva captura.');
  }

  /** Con 6 caras, reconstruye el cubo SIN frase para verificar el escaneo (punto:
   * "que al momento avise"). Éxito → cachea la reconstrucción y, si ya hay frase,
   * descifra solo; si no, pide la frase. Fallo → aísla la cara peor y la re-pide
   * (bucle) sin que el usuario tenga que pulsar nada. Diferido para no congelar la
   * UI durante el decode. Solo actúa si el escáner declara `verifyReconstruction`
   * (el del cubo); el de partes Shamir conserva el flujo simple. */
  function autoVerifyScan(){
    if (!config.verifyReconstruction){ setStatus('¡Listo! 6 caras capturadas.'); return; }
    if (Object.keys(captured).length < FACE_COUNT || verifying) return;
    verifying = true; paused = true;
    setStatus('Leyendo el cubo…');
    els.actionBtn.disabled = true;
    els.actionBtn.innerHTML = '<span class="spinner"></span> Leyendo el cubo…';
    const version = scanVersion;
    setTimeout(() => {
      let reconstruction = null;
      try{ reconstruction = config.verifyReconstruction({ ...captured }, { ...extras }); } catch(_){ reconstruction = null; }
      verifying = false;
      // Si el usuario cambió algo mientras verificábamos, recalcula.
      if (version !== scanVersion){
        paused = false; renderProgress();
        if (Object.keys(captured).length === FACE_COUNT) autoVerifyScan();
        return;
      }
      if (reconstruction){
        lastReconstruction = reconstruction; lastVerifiedVersion = version; verifyCycles = 0;
        onScanVerified();
        return;
      }
      // Reconstrucción fallida: culpa a la cara peor y pídela otra vez (bucle acotado).
      verifyCycles++;
      if (verifyCycles <= 3 && dropWorstFaceAndGuide()) return; // deja status + reanuda
      paused = false; renderProgress();
      setStatus('No se pudo leer el cubo. Reescanea con más luz y sin reflejos (mira el detalle técnico si sigue fallando).');
      if (config.diagnostic) showDiagnostic();
    }, 30);
  }

  /** El escaneo verificó: reactiva el botón y, si la frase ya está, descifra solo. */
  function onScanVerified(){
    paused = false;
    renderProgress();
    if (els.viewfinder) els.viewfinder.classList.add('scan-verified');
    const pass = els.pass ? els.pass.value : null;
    if (requiresPass && pass){ setStatus('Cubo leído ✓ Descifrando…'); runAction(); }
    else if (requiresPass){ setStatus('Cubo leído ✓ Escribe tu frase y pulsa Descifrar.'); }
    else { setStatus('Cubo leído ✓'); }
  }

  function tryDetectFrame(){
    const corners = guideCorners();
    const img = cleanCtx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    return detectTile(img.data, SAMPLE_SIZE, SAMPLE_SIZE, corners);
  }

  function loop(ts){
    if (!running) return;
    rafId = requestAnimationFrame(loop);
    if (!video || video.readyState < 2) return;
    // Recorte cuadrado centrado del video al lienzo de muestreo.
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return;
    const s = Math.min(vw, vh);
    const sx = (vw - s) / 2, sy = (vh - s) / 2;
    cleanCtx.drawImage(video, sx, sy, s, s, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);

    if (paused) return;
    if (ts - lastDetect < DETECT_EVERY_MS) return;
    lastDetect = ts;
    if (Object.keys(captured).length >= FACE_COUNT) return;

    const det = tryDetectFrame();
    if (!det.ok){
      // No se ve cara. Tolera varios cuadros perdidos sin reiniciar la cuenta (mal
      // pulso / desenfoque momentáneo): así no se "desespera" el usuario.
      if (stableCount > 0 && ++stableMiss <= STABLE_MAX_MISS){
        setStatus(`Fijando cara… mantén firme (${Math.min(stableCount, STABLE_NEEDED)}/${STABLE_NEEDED})`);
      } else {
        // Pistas rotativas: el cubo FÍSICO (borde a borde, sin margen blanco) cuesta
        // más de enganchar que papel/pantalla; guiar el encuadre ayuda (punto 1).
        resetStable(); setLock(false, 0); setStatus(detectHint());
      }
      return;
    }
    stableMiss = 0;
    if (det.faceIndex === stableFace) stableCount++; else { stableFace = det.faceIndex; stableCount = 1; }
    setLock(true, stableCount / STABLE_NEEDED);
    setStatus(`Fijando cara… mantén firme (${Math.min(stableCount, STABLE_NEEDED)}/${STABLE_NEEDED})`);
    if (stableCount < STABLE_NEEDED) return;

    // Estable: endereza ESTE cuadro y solo captura si la baldosa enderezada se lee
    // limpia (COMPUERTA de calidad). Esto evita capturar encuadres torcidos/borrosos
    // como basura — la causa de que "ya no descifre".
    const { canon, id: idInfo } = warpCurrentFrame(det);
    if (!idInfo.ok){
      // El cuadro entró torcido/borroso: no captura, pide enderezar y reintenta.
      stableCount = Math.max(1, STABLE_NEEDED - 1);
      pendingId = -1; pendingCount = 0;
      setStatus('Mantén la cara recta y bien centrada…');
      return;
    }
    // COMPUERTA de reflejo (punto 4 "al momento"): un brillo especular sobre esta
    // cara reventaría celdas y tumbaría el descifrado. No la captures: pide quitar el
    // reflejo y reintenta sola. El botón "Capturar ahora" sí puede forzarla.
    if (!faceScanQuality(canon).ok){
      stableCount = Math.max(1, STABLE_NEEDED - 1);
      pendingId = -1; pendingCount = 0;
      setStatus('Reflejo en la cara — inclínala para quitar el brillo y muéstrala otra vez.');
      return;
    }
    // Confirmación de IDENTIDAD: en el cubo físico una lectura suelta puede salir
    // con la cara equivocada (marcas diminutas + margen de corte). Solo captura
    // cuando la MISMA identidad se lee ID_CONFIRM veces seguidas sobre la baldosa
    // ya enderezada; una lectura que fluctúa jamás captura.
    if (idInfo.faceIndex === pendingId) pendingCount++;
    else { pendingId = idInfo.faceIndex; pendingCount = 1; }
    if (pendingCount < ID_CONFIRM){
      setStatus('Confirmando la cara… mantén firme.');
      return;
    }
    // ¿Ya guardamos ESTA cara física? Se compara el CONTENIDO contra todas las
    // capturadas, no la etiqueta: una etiqueta mal leída apuntando a un hueco
    // ocupado dejaba al usuario ATASCADO ("dice que ya está la anterior" cuando
    // mostraba la cara correcta). Duplicado real → avisar; cara NUEVA → entra
    // siempre (en su etiqueta si está libre, o en el primer hueco libre — el
    // descifrado reasigna por Reed-Solomon, la etiqueta no importa).
    let isDup = false;
    for (const k of Object.keys(captured)){
      if (canonsLookSame(canon, captured[k])){ isDup = true; break; }
    }
    if (isDup){
      stableCount = Math.max(1, STABLE_NEEDED - 1);
      pendingCount = 1;
      setLock(false, 0);
      setStatus('Esa cara ya está capturada ✓ — muestra OTRA cara.');
      return;
    }
    if (finished.some(c => canonsLookSame(canon, c))){
      stableCount = Math.max(1, STABLE_NEEDED - 1);
      setLock(false, 0);
      setStatus('Esa cara es de la parte que ya agregaste — muestra la siguiente parte.');
      return;
    }
    let slot = idInfo.faceIndex, more = [], ok = false;
    if (config.checkFace){
      if (ts < nextTryAt) return;
      const verdict = assessFace(canon, slot, ts);
      if (!verdict) return; // aún no se lee: se guardó la toma y se pide inclinar
      ({ slot, more, ok } = verdict);
    }
    if (captured[slot]){
      slot = -1;
      for (let f = 0; f < FACE_COUNT; f++){ if (!captured[f]){ slot = f; break; } }
      if (slot < 0) return; // sin huecos (no debería pasar: 6/6 corta antes)
    }
    finalizeCapture(canon, slot, more, ok);
  }

  /** ¿La cara se puede leer ya con las tomas que hay de ella? Sí → { slot, more } para
   * guardarla (con la posición que confirma Reed-Solomon, más fiable que las marcas).
   * No → guarda la toma, pide mover el reflejo y devuelve null. */
  function assessFace(canon, slotHint, ts){
    const same = pool.filter(p => canonsLookSame(canon, p.canon));
    const more = same.map(p => p.canon).slice(-5);
    let check = null;
    try{ check = config.checkFace([canon, ...more], slotHint); } catch(_){ /* sin veredicto: se acepta */ }
    if (!check || check.ok) return { slot: check ? check.slot : slotHint, more, ok: !!check };
    const tries = same.filter(p => !p.retired).length + 1;
    if (tries >= FACE_MAX_TRIES) return { slot: slotHint, more, ok: false };
    pool.push({ canon, retired: false });
    if (pool.length > POOL_MAX) pool.shift();
    nextTryAt = ts + FACE_RETRY_MS;
    pendingCount = 1;
    setLock(true, tries / FACE_MAX_TRIES);
    setStatus(`Hay un reflejo suave sobre la cara — inclina un poco el cubo… (${tries}/${FACE_MAX_TRIES})`);
    return null;
  }

  async function start(){
    if (running) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
      setStatus('Tu navegador no permite cámara aquí. Usa la opción de subir imagen.');
      els.viewfinder.classList.add('scan-error');
      return;
    }
    setStatus('Iniciando cámara…');
    try{
      // Pide buena resolución para que las celdas tengan suficientes píxeles al acercar.
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
    } catch(e){
      els.viewfinder.classList.add('scan-error');
      setStatus('No se pudo abrir la cámara (permiso denegado o sin cámara). Usa la opción de subir imagen.');
      return;
    }
    els.viewfinder.classList.remove('scan-error');
    // El <video> se muestra en el visor (algunos navegadores móviles, p. ej. iOS
    // Safari, no entregan frames si el video está fuera del DOM). El muestreo se
    // hace en un canvas oculto.
    video = document.createElement('video');
    video.className = 'live-video';
    video.setAttribute('playsinline', '');
    video.setAttribute('autoplay', '');
    video.muted = true; video.playsInline = true;
    video.srcObject = stream;
    els.viewfinder.insertBefore(video, els.canvas);
    await video.play().catch(() => {});
    // Autoenfoque continuo donde el dispositivo lo permita: al acercar la cámara a
    // la cara del cubo, evita el desenfoque que hacía casi imposible la detección.
    try{
      const track = stream.getVideoTracks()[0];
      const caps = track.getCapabilities ? track.getCapabilities() : {};
      const adv = [];
      if (caps.focusMode && caps.focusMode.includes('continuous')) adv.push({ focusMode: 'continuous' });
      if (adv.length) await track.applyConstraints({ advanced: adv });
    } catch(_){ /* el dispositivo no expone control de enfoque; se usa el automático */ }
    running = true; paused = false;
    setStatus('Centra una cara del cubo en el recuadro.');
    rafId = requestAnimationFrame(loop);
  }

  function stop(){
    running = false;
    if (rafId){ cancelAnimationFrame(rafId); rafId = null; }
    if (stream){ stream.getTracks().forEach(t => t.stop()); stream = null; }
    if (video){ video.srcObject = null; if (video.parentNode) video.parentNode.removeChild(video); video = null; }
  }

  function resetScan(){
    captured = {}; extras = {}; verified = {}; pool = []; nextTryAt = 0; finished = [];
    resetStable(); paused = false;
    verifying = false; verifyCycles = 0;
    scanVersion++; lastReconstruction = null; lastVerifiedVersion = -1;
    setLock(false, 0);
    if (els.viewfinder) els.viewfinder.classList.remove('scan-verified');
    if (els.output) els.output.classList.add('hidden');
    if (els.diag) els.diag.classList.add('hidden');
    if (els.pass) els.pass.value = '';
    renderProgress();
    setStatus(running ? 'Centra una cara del cubo en el recuadro.' : 'Cámara detenida.');
  }

  /** Imagen de diagnóstico: las 6 caras ENDEREZADAS (lo que ve el decodificador)
   * con la rejilla de muestreo magenta encima y, por cara, cuántos bloques
   * Reed-Solomon quedaron irrecuperables. Mirando esta imagen se distingue al
   * instante la causa real: si las cajas magenta NO caen centradas en cada cuadro
   * de color = desalineación; si caen centradas pero los colores se ven apagados o
   * cambiados = color/luz; si una cara sale torcida o recortada = captura. */
  function buildDiagnosticDataURL(){
    let report = null;
    try{ report = diagnoseCanonicalFaces({ ...captured }, TIERS, extras); } catch(_){ /* sin reporte */ }
    const grid = report ? report.grid : 24;
    const boxes = dataSampleBoxes(grid);
    // Dos secciones: arriba las caras en pequeño CON la rejilla magenta (para ojos
    // humanos) y abajo las 6 caras a RESOLUCIÓN COMPLETA y SIN dibujar nada encima
    // (para análisis a máquina: test/analyze-diagnostic.mjs relee estas baldosas y
    // re-ejecuta el decodificador real fuera del teléfono). El layout DEBE coincidir
    // con las constantes de ese script.
    const TILE = 240, PAD = 12, COLS = 3, ROWS = 2, HEAD = 64, FOOT = 22, RAW = 600, LABEL = 20;
    const humanH = ROWS * (TILE + PAD + FOOT);
    const rawY0 = HEAD + humanH + LABEL;
    const W = PAD + COLS * (RAW + PAD), H = rawY0 + ROWS * (RAW + PAD);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#111'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fff'; ctx.textBaseline = 'top'; ctx.font = '600 15px sans-serif';
    ctx.fillText(`Diagnóstico — capacidad ${report ? report.tier : '?'} (grid ${grid}) · bloques mal: ${report ? report.failedBlocks + '/' + report.numBlocks : '?'}`, PAD, 12);
    ctx.font = '12px sans-serif'; ctx.fillStyle = '#bbb';
    ctx.fillText('Magenta = dónde se lee el color de cada celda. Si NO cae centrado en cada cuadro → desalineación.', PAD, 34);
    for (let f = 0; f < FACE_COUNT; f++){
      const col = f % COLS, row = (f / COLS) | 0;
      const x = PAD + col * (TILE + PAD), y = HEAD + row * (TILE + PAD + FOOT);
      const canon = captured[f];
      let tc = null;
      if (canon){
        tc = document.createElement('canvas'); tc.width = canon.size; tc.height = canon.size;
        tc.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(canon.data), canon.size, canon.size), 0, 0);
        ctx.drawImage(tc, x, y, TILE, TILE);
        ctx.strokeStyle = 'rgba(255,0,255,0.55)'; ctx.lineWidth = 1;
        ctx.beginPath();
        for (const b of boxes){ ctx.rect(x + b.x * TILE, y + b.y * TILE, b.w * TILE, b.h * TILE); }
        ctx.stroke();
      } else { ctx.fillStyle = '#400'; ctx.fillRect(x, y, TILE, TILE); }
      ctx.fillStyle = '#fff'; ctx.font = '600 12px sans-serif';
      const fail = report ? report.perFaceFailed[f] : '?', tot = report ? report.perFaceTotal[f] : '?';
      ctx.fillText(`cara ${f + 1}: ${fail}/${tot} bloques mal`, x, y + TILE + 4);
      // Sección a máquina: baldosa a resolución completa, sin rejilla encima.
      const rx = PAD + col * (RAW + PAD), ry = rawY0 + row * (RAW + PAD);
      if (tc) ctx.drawImage(tc, rx, ry, RAW, RAW);
      else { ctx.fillStyle = '#400'; ctx.fillRect(rx, ry, RAW, RAW); }
    }
    ctx.fillStyle = '#bbb'; ctx.font = '12px sans-serif';
    ctx.fillText('Abajo: caras a resolución completa (para análisis del desarrollador). Envía el PNG como ARCHIVO, sin comprimir.', PAD, HEAD + humanH + 4);
    return cv.toDataURL('image/png');
  }

  /** Quita caras para que se vuelvan a mostrar. Sus tomas no se tiran: suman
   * evidencia cuando la misma cara vuelva a pasar. */
  function dropFaces(list){
    for (const f of list){
      if (captured[f]) for (const c of [captured[f], ...(extras[f] || [])]) pool.push({ canon: c, retired: true });
      delete captured[f]; delete extras[f]; delete verified[f];
    }
    while (pool.length > POOL_MAX) pool.shift();
    scanVersion++; lastReconstruction = null;
    resetStable(); paused = false;
    if (els.viewfinder) els.viewfinder.classList.remove('scan-verified');
    renderProgress();
  }

  /** Tras un fallo de RECONSTRUCCIÓN, encuentra la cara con más bloques dañados
   * (un reflejo localizado suele dañar una sola), la QUITA y pide re-mostrarla.
   * Como la captura en vivo es instantánea, el usuario solo vuelve a enseñar esa
   * cara (inclinada para evitar el brillo) y el escáner la recaptura solo → 6/6 →
   * Descifrar otra vez. Es el arreglo fiable: el daño por reflejo no se recupera a
   * nivel Reed-Solomon, pero re-capturar la cara sin luz sí. */
  function dropWorstFaceAndGuide(){
    let rep = null;
    try{ rep = diagnoseCanonicalFaces({ ...captured }, TIERS, extras); } catch(_){ return false; }
    if (!rep) return false;
    let worst = -1, worstN = 0;
    for (let f = 0; f < FACE_COUNT; f++){ if (rep.perFaceFailed[f] > worstN){ worstN = rep.perFaceFailed[f]; worst = f; } }
    if (worst < 0 || worstN === 0) return false;
    // Si el diagnóstico señala pocas caras, se piden todas de una vez (con acrílico es
    // normal que fallen dos); si las culpa a casi todas no es fiable: solo la peor.
    // Una cara que ya validó por sí sola no se vuelve a pedir mientras haya otra
    // sospechosa: el bloque que comparte con su vecina es el que falla.
    const flagged = rep.perFaceFailed.map((n, f) => n > 0 ? f : -1).filter(f => f >= 0);
    const unproven = flagged.filter(f => !verified[f]);
    const bad = unproven.length ? unproven : flagged;
    const drop = bad.length <= 3 ? bad : [worst];
    dropFaces(drop);
    // Ojo: `worst` es el HUECO, no necesariamente el número físico de la cara (las
    // etiquetas pueden venir revueltas). El usuario no sabe cuál es: que muestre las
    // caras una por una — las ya capturadas se reconocen por CONTENIDO y se rechazan,
    // así que solo la que falta se recaptura.
    setStatus(`${drop.length === 1 ? 'Una cara salió' : drop.length + ' caras salieron'} con reflejo o sombra. Muestra las caras una por una, inclinándolas para que no les dé la luz: solo ${drop.length === 1 ? 'la dañada se recaptura' : 'las dañadas se recapturan'}, y se descifra solo.`);
    return true;
  }

  function showDiagnostic(){
    if (!els.diag) return;
    let url; try{ url = buildDiagnosticDataURL(); } catch(_){ return; }
    lastDiagnosticUrl = url;
    els.diag.innerHTML = '';
    const p = document.createElement('div'); p.className = 'scan-diag-note';
    p.textContent = 'No se pudo leer el cubo. Descarga esta imagen y hazla llegar al desarrollador COMO ARCHIVO (no como foto: WhatsApp/etc. la recomprimen y destruyen los datos): muestra exactamente lo que ve el escáner.';
    const img = document.createElement('img'); img.src = url; img.className = 'scan-diag-img';
    const a = document.createElement('a'); a.href = url; a.download = 'ciphercube-diagnostico.png';
    a.textContent = '⬇ Descargar diagnóstico'; a.className = 'btn-secondary scan-diag-dl';
    els.diag.appendChild(p); els.diag.appendChild(img); els.diag.appendChild(a);
    els.diag.classList.remove('hidden');
  }

  async function runAction(){
    if (Object.keys(captured).length < FACE_COUNT){ showError('Faltan caras por capturar.'); return; }
    const pass = els.pass ? els.pass.value : null;
    if (requiresPass && !pass){ showError('Escribe tu frase.'); return; }
    const btn = els.actionBtn;
    if (els.diag) els.diag.classList.add('hidden');
    btn.disabled = true; btn.innerHTML = `<span class="spinner"></span> ${config.busyLabel || 'Procesando…'}`;
    // Si la auto-verificación ya reconstruyó ESTAS caras, reutiliza el payload:
    // el descifrado es casi instantáneo (no repite el decode pesado).
    const reconstruction = (lastReconstruction && lastVerifiedVersion === scanVersion) ? lastReconstruction : null;
    try{
      await config.onAction({ ...captured }, { pass, reconstruction, extras: { ...extras } });
      if (config.resetAfterAction){ const done = Object.values(captured); resetScan(); finished = done; }
    } catch(e){
      showError(e.message);
      // Solo si falló la RECONSTRUCCIÓN del cubo (no por frase incorrecta): muestra
      // el diagnóstico visual y deja lista la re-captura de la cara más dañada.
      if (config.diagnostic && e.scanFailed){ showDiagnostic(); dropWorstFaceAndGuide(); }
      if (e.badFaces) dropFaces(e.badFaces); // el lector señaló exactamente cuáles repetir
    } finally {
      btn.disabled = false;
      renderProgress();
    }
  }

  function init(){
    els = {
      viewfinder: document.getElementById(config.ids.viewfinder),
      canvas: document.getElementById(config.ids.canvas),
      status: document.getElementById(config.ids.status),
      flash: document.getElementById(config.ids.flash),
      rotate: document.getElementById(config.ids.rotate),
      completeBadge: document.getElementById(config.ids.completeBadge),
      progress: document.getElementById(config.ids.progress),
      count: document.getElementById(config.ids.count),
      captureBtn: document.getElementById(config.ids.captureBtn),
      resetBtn: document.getElementById(config.ids.resetBtn),
      actionBtn: document.getElementById(config.ids.actionBtn),
      pass: config.ids.pass ? document.getElementById(config.ids.pass) : null,
      output: config.ids.output ? document.getElementById(config.ids.output) : null,
      reveal: config.ids.reveal ? document.getElementById(config.ids.reveal) : null,
    };
    // Lienzo visible = lienzo de muestreo (sin overlay encima; las guías son DOM).
    els.canvas.width = SAMPLE_SIZE; els.canvas.height = SAMPLE_SIZE;
    cleanCanvas = els.canvas;
    cleanCtx = cleanCanvas.getContext('2d', { willReadFrequently: true });
    // Barra de progreso del "fijado" (ráfaga multi-frame), creada en JS para no
    // tocar el HTML de ambos escáneres.
    if (els.viewfinder && !els.viewfinder.querySelector('.scan-lockbar')){
      lockBar = document.createElement('i');
      const wrap = document.createElement('div');
      wrap.className = 'scan-lockbar'; wrap.appendChild(lockBar);
      els.viewfinder.appendChild(wrap);
    }
    // Contenedor del diagnóstico (solo se llena/visualiza al fallar el descifrado).
    if (config.diagnostic && els.actionBtn){
      els.diag = document.createElement('div');
      els.diag.className = 'scan-diag hidden';
      els.actionBtn.parentNode.insertBefore(els.diag, els.actionBtn.nextSibling);
    }

    els.captureBtn.addEventListener('click', () => {
      if (!running){ showError('La cámara no está activa.'); return; }
      const det = tryDetectFrame();
      if (!det.ok){ showToast('No veo una cara válida; acércala y céntrala.'); return; }
      // Captura forzada del cuadro actual (escape para impacientes), sin compuertas:
      // guarda en la etiqueta leída (sobrescribiendo si hace falta).
      paused = false;
      const { canon, id: idInfo } = warpCurrentFrame(det);
      const face = idInfo.ok ? idInfo.faceIndex : det.faceIndex;
      finalizeCapture(canon, face);
    });
    els.resetBtn.addEventListener('click', resetScan);
    els.actionBtn.addEventListener('click', runAction);
    renderProgress();
  }

  return {
    init, start, stop, reset: resetScan,
    isRunning: () => running,
    /** Para pruebas e integración: inyecta una cara ya enderezada. */
    injectCanonicalFace(faceIndex, canon){ captured[faceIndex] = canon; if (els) renderProgress(); },
    /** Para pruebas: genera la imagen de diagnóstico con las caras actuales. */
    diagnosticDataURL: buildDiagnosticDataURL,
  };
}

/* ---- Instancia lista para el escáner del cubo principal (pantalla Descifrar) ---- */

function renderCubeReveal(rawText){
  const reveal = document.getElementById('liveDecodeReveal');
  const decoded = parseDecodedPayload(rawText);
  reveal.innerHTML = '';
  const textBlock = document.createElement('div');
  textBlock.textContent = decoded.text || (decoded.files.length ? '(sin texto, solo archivos adjuntos)' : '');
  reveal.appendChild(textBlock);
  if (decoded.files.length){
    const list = document.createElement('div');
    list.className = 'file-list';
    decoded.files.forEach(file => {
      const row = document.createElement('div'); row.className = 'file-item';
      const sizeKb = Math.max(1, Math.round((file.size || 0) / 1024));
      const name = document.createElement('span'); name.textContent = `${file.name || 'archivo'} · ${sizeKb} KB`;
      const link = document.createElement('a'); link.className = 'file-download';
      link.href = dataUrlForFileEntry(file); link.download = file.name || 'ciphercube-archivo'; link.textContent = 'Descargar';
      row.appendChild(name); row.appendChild(link); list.appendChild(row);
    });
    reveal.appendChild(list);
  }
}

const cubeScanner = createLiveScanner({
  ids: {
    viewfinder: 'liveViewfinder', canvas: 'liveCanvas', status: 'scanStatus',
    flash: 'scanFlash', rotate: 'scanRotate', completeBadge: 'scanComplete',
    progress: 'faceProgress', count: 'faceCount',
    captureBtn: 'liveCaptureBtn', resetBtn: 'liveResetBtn', actionBtn: 'liveDecodeBtn',
    pass: 'liveDecodePass', output: 'liveDecodeOutput',
  },
  requiresPass: true,
  busyLabel: 'Descifrando…',
  labelComplete: 'Descifrar',
  labelIncomplete: n => `Descifrar (faltan ${n})`,
  resetAfterAction: false,
  diagnostic: true,
  checkFace: (canons, slotHint) => checkCapturedFace(canons, slotHint, TIERS),
  // Verificación del escaneo SIN frase (se corre solo al completar las 6 caras). Dos
  // etapas: primero la rápida 'identity' (la identidad de cara se lee fiable → un cubo
  // bien capturado verifica casi al instante); si esa falla, el decode COMPLETO con
  // fallback por permutación, para NO culpar a una cara sana solo por una etiqueta de
  // cara mal leída. Solo si ambas fallan hay daño real y se re-pide una cara.
  verifyReconstruction: (canonByFace, extras) => {
    try{ return decodeCanonicalFaces(canonByFace, TIERS, { phases: ['identity'], extras }); }
    catch(_){ return decodeCanonicalFaces(canonByFace, TIERS, { phases: ['permute'], field: false }); }
  },
  onAction: async (canonByFace, { pass, reconstruction, extras }) => {
    let payload = reconstruction && reconstruction.payload;
    if (!payload){
      // Sin reconstrucción cacheada: decode completo (permite el fallback por
      // permutación). Marca el fallo de RECONSTRUCCIÓN (escaneo) para distinguirlo de
      // una frase incorrecta: solo el primero justifica re-escanear una cara.
      try{ ({ payload } = decodeCanonicalFaces(canonByFace, TIERS, { extras })); }
      catch(e){ e.scanFailed = true; throw e; }
    }
    let result;
    try{ result = await tryDecryptPayload(payload, pass); }
    catch(e){
      // El cubo ya se RECONSTRUYÓ (Reed-Solomon validó): el escaneo está bien y
      // el fallo es SOLO de frase. Decirlo explícito — durante mucho tiempo este
      // error culpaba al escáner y mandaba al usuario a re-escanear en balde.
      if (e && e.code === 'bad-phrase'){
        throw new Error('El cubo se LEYÓ correctamente — el escaneo está bien. Lo que no coincide es la FRASE: debe ser exacta a la de creación (ya probé también variantes sin mayúscula inicial ni espacios extra del teclado). Cópiala tal cual la guardaste.');
      }
      throw e;
    }
    if (result.phraseAdjusted) showToast('Tu teclado había alterado la frase (mayúscula o espacio de más); se corrigió sola.');
    renderCubeReveal(result.text);
    document.getElementById('liveDecodeOutput').classList.remove('hidden');
  },
});

export function initLiveScanner(){ cubeScanner.init(); }
export function startLiveScanner(){ cubeScanner.start(); }
export function stopLiveScanner(){ cubeScanner.stop(); }
/** Solo depuración/pruebas: acceso a la instancia del escáner del cubo. */
export function debugCubeScanner(){ return cubeScanner; }
