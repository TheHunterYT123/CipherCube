'use strict';
/* =========================================================
   APP — bootstrap + pantallas Crear y Perfil. Descifrar vive en camera.js.
   La app solo crea cubos Mini; los Estándar y Pro antiguos se siguen leyendo.
   ========================================================= */
import { TIERS, MAGIC, FACE_LABELS, FACE_ORDER, packText, maxSecretBytes, buildPayload, rsEncodePayloadToRaw, payloadToColorIndices } from './crypto.js';
import { appState, addCubeToHistory, resetHistory } from './storage.js';
import {
  initNavigation, onScreenChange, applyTheme, setTheme,
  showToast, showError, openSheet, closeSheet,
} from './ui.js';
import {
  initAuth, initAuthUI, setOnAuthChange, logout, changePassword,
} from './auth.js';
import { initAdmin, openAdmin, isAdminEmail } from './admin.js';
import { getCurrentUser } from './auth.js';
import { twoFactor as twoFactorApi, auth as authApi } from './api.js';
import { initCamera, resetCameraScreen } from './camera.js';
import { initLiveScanner, startLiveScanner, stopLiveScanner } from './camera-live.js';
import { renderAllFaceTilesV2 } from './cube3d.js';
import { loadArgon2 } from './argon2-loader.js';
import { renderCubePreview, closeCubePreview } from './cube-preview.js';
import { initBackdrop, drawMeter } from './mosaic.js';
import { initInstall } from './install.js';
import { downloadCubeFile } from './cube-file.js';

/* ---- Crear: capacidad ---- */
const TIER = 'mini';
function hiddenChecked(){ return document.getElementById('hiddenToggle').checked; }
function maxBytesNow(){ return maxSecretBytes(TIERS[TIER].grid, undefined, hiddenChecked()); }
let counterRun = 0;
async function updateSecretCounter(){
  const run = ++counterRun;
  const counterEl = document.getElementById('secretCounter');
  const packed = await packText(document.getElementById('secretText').value);
  if (run !== counterRun) return; // ya se escribió algo más nuevo
  const max = maxBytesNow();
  counterEl.textContent = packed.bytes.length > max ? `No cabe por ${packed.bytes.length - max} bytes` : `${packed.bytes.length} de ${max} bytes`;
  drawMeter(document.getElementById('secretMeter'), packed.bytes.length / max);
  counterEl.classList.toggle('over', packed.bytes.length > max);
}

/* ---- Crear: qué tan difícil es adivinar la frase (orientativo) ---- */
const STRENGTH = ['Si la olvidas, nadie puede recuperarla.', 'Fácil de adivinar. Agrega palabras.', 'Va bien. Una o dos palabras más.', 'Buena frase. Apréndetela.'];
function updateStrength(){
  const text = document.getElementById('realPass').value.trim(), words = new Set(text.toLowerCase().split(/\s+/).filter(w => w.length > 2)).size;
  const level = !text ? 0 : words >= 4 && text.length >= 18 ? 3 : words >= 3 || text.length >= 14 ? 2 : 1;
  const el = document.getElementById('passStrength');
  el.dataset.nivel = level; el.querySelector('span').textContent = STRENGTH[level];
}

/* ---- Crear > Cubo: volumen oculto ---- */
function initHiddenToggle(){
  const hiddenToggle = document.getElementById('hiddenToggle');
  hiddenToggle.addEventListener('change', () => {
    document.getElementById('hiddenFields').classList.toggle('show', hiddenToggle.checked);
    updateSecretCounter();
  });
  document.getElementById('secretText').addEventListener('input', updateSecretCounter);
  document.getElementById('realPass').addEventListener('input', updateStrength);
  document.addEventListener('cc:theme-changed', updateSecretCounter);
}

/* ---- Crear > Cubo: generar + vista de resultado ---- */
let lastGenerated = null;
let mpRevealed = false;

async function sha256Hex(bytes){
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2,'0')).join('');
}
function resetCreateForm(){
  document.getElementById('secretText').value = '';
  document.getElementById('realPass').value = '';
  document.getElementById('decoyPass').value = '';
  document.getElementById('decoyText').value = '';
  const hiddenToggle = document.getElementById('hiddenToggle');
  hiddenToggle.checked = false;
  document.getElementById('hiddenFields').classList.remove('show');
  updateSecretCounter(); updateStrength(); closeCubePreview();
  document.getElementById('crearFormFields').style.display = '';
  document.getElementById('resultView').classList.add('hidden');
  lastGenerated = null;
}
function showResultAfterGenerate(data){
  lastGenerated = data;
  mpRevealed = false;
  document.getElementById('mpValue').textContent = '••••••••••';
  document.getElementById('mpToggleBtn').textContent = 'Mostrar';
  document.getElementById('crearFormFields').style.display = 'none';
  document.getElementById('resultView').classList.remove('hidden');
  document.getElementById('screen-crear').scrollTop = 0;
}
function initGenerate(){
  document.getElementById('generateBtn').addEventListener('click', async () => {
    const btn = document.getElementById('generateBtn');
    const secretText = document.getElementById('secretText').value;
    const realPass = document.getElementById('realPass').value;
    const hiddenEnabled = hiddenChecked();
    const decoyPass = document.getElementById('decoyPass').value;
    const decoyText = document.getElementById('decoyText').value;
    if (!secretText.trim()) { showError('Escribe un secreto.'); return; }
    // Validación de capacidad clara ANTES de cifrar (también si se activó el volumen oculto después de escribir).
    const usedBytes = (await packText(secretText)).bytes.length;
    const maxBytes = maxBytesNow();
    if (usedBytes > maxBytes){ showError(`Tu texto ocupa ${usedBytes} de ${maxBytes} bytes disponibles. Acórtalo.`); return; }
    if (!realPass || realPass.length<6) { showError('Tu frase maestra debe tener al menos 6 caracteres.'); return; }
    if (hiddenEnabled && (!decoyPass || decoyPass.length<6)) { showError('Define una frase señuelo de al menos 6 caracteres.'); return; }
    if (hiddenEnabled && decoyPass===realPass) { showError('La frase señuelo debe ser distinta de la real.'); return; }
    btn.disabled=true; btn.innerHTML='<span class="spinner"></span> Cifrando…';
    try{
      const built = await buildPayload({ secretText, realPass, hiddenEnabled, decoyPass, decoyText, tier: TIER });
      const rawBytes = rsEncodePayloadToRaw(built.payload, built.grid, built.parity);
      const indices = payloadToColorIndices(rawBytes);
      const checksum = await sha256Hex(rawBytes);
      showResultAfterGenerate({ built, tier: TIER, hiddenEnabled, realPass, checksum, indices, rawBytes, grid: built.grid });
      renderCubePreview(document.getElementById('cubePreview'), indices, built.grid);
      addCubeToHistory({ tier: TIERS[TIER].label, ts: new Date() });
    } catch(e){ showError(e.message); }
    finally { btn.disabled=false; btn.textContent='Crear cubo'; }
  });
}
/** Abre una hoja lista para imprimir (A4 o Carta): 6 caras a tamaño físico exacto
 * (50 mm), con líneas de corte, etiqueta de cada cara e instrucciones de armado.
 * El usuario solo imprime al 100% y pega; no tiene que pelear con medidas. */
function openPrintSheet(colorIndices, grid, opts){
  opts = opts || {};
  const paperSize = opts.paperSize === 'letter' ? 'letter' : 'A4';
  const faceMm = 50;
  const tiles = renderAllFaceTilesV2(colorIndices, grid);
  const cells = tiles.map((t, i) => {
    const label = `Cara ${i + 1} · ${FACE_LABELS[FACE_ORDER[i]]}`;
    return `<div class="cell"><div class="cut"><img src="${t.toDataURL('image/png')}" alt="${label}"></div><div class="cap">${label}</div></div>`;
  }).join('');
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${opts.title || 'CipherCube'} — Imprimir y armar</title>
<style>
  :root{ color-scheme: light; }
  *{ box-sizing:border-box; }
  body{ font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif; color:#111; margin:0; padding:14mm; background:#fff; }
  h1{ font-size:15pt; margin:0 0 6pt; }
  ol{ font-size:9.5pt; line-height:1.55; margin:0 0 12pt; padding-left:16pt; }
  ol b{ color:#000; }
  .toolbar{ margin-bottom:12pt; }
  .toolbar button{ font:600 11pt/1 inherit; padding:9pt 16pt; border:0; border-radius:8pt; background:#111; color:#fff; cursor:pointer; }
  .grid{ display:grid; grid-template-columns:repeat(2, ${faceMm}mm); gap:9mm 12mm; justify-content:center; margin-top:4mm; }
  .cell{ display:flex; flex-direction:column; align-items:center; }
  .cut{ width:${faceMm}mm; height:${faceMm}mm; outline:0.3mm dashed #999; outline-offset:1.2mm; }
  .cut img{ width:100%; height:100%; display:block; image-rendering:pixelated; }
  .cap{ font-size:8pt; color:#333; margin-top:3.5mm; font-weight:600; }
  .note{ font-size:8.5pt; color:#666; margin-top:12pt; }
  @page{ size:${paperSize} portrait; margin:10mm; }
  @media print{ .screen-only{ display:none !important; } body{ padding:0; } }
</style></head>
<body>
  <div class="toolbar screen-only"><button onclick="window.print()">🖨️ Imprimir / Guardar PDF</button></div>
  <h1>CipherCube — ${opts.heading || 'Cubo para imprimir y armar'}</h1>
  <ol>
    <li><b>Imprime a tamaño real (100%).</b> En el diálogo de impresión elige escala <b>100%</b> y desactiva “Ajustar a la página”. Cada cara debe medir <b>${faceMm}×${faceMm} mm</b> (mídela con regla para confirmar).</li>
    <li>Usa <b>papel mate</b> si puedes: el brillo crea reflejos que dificultan el escaneo.</li>
    <li><b>Recorta</b> cada cara por su línea punteada.</li>
    <li><b>Pega</b> cada cara en tu CipherCube. No importa el orden, aunque puedes hacerlo coincidir con las caras del CipherCube: en el borde de cada cara hay un simbolito del 1 al 6, como en un dado.</li>
    <li><b>Escanea</b> en la app CipherCube: pon cada cara dentro del recuadro de la cámara y se captura sola. Repite las 6.</li>
  </ol>
  <div class="grid">${cells}</div>
  <p class="note">Consejo: con buena luz y la cámara enfocada, el escaneo es casi instantáneo. Si una cara cuesta, manténla firme un segundo dentro de la guía.</p>
</body></html>`;
  const w = window.open('', '_blank');
  if (!w){ showError('Permite las ventanas emergentes para abrir la hoja de impresión.'); return; }
  w.document.open(); w.document.write(html); w.document.close();
  showToast('Hoja lista. Imprime al 100% (tamaño real).');
}

function initResultView(){
  const downloadMenu = document.getElementById('downloadMenu');
  document.getElementById('downloadFileBtn').addEventListener('click', () => {
    if (!lastGenerated) return;
    downloadCubeFile(lastGenerated.rawBytes, lastGenerated.tier);
    downloadMenu.classList.add('hidden');
    showToast('Archivo descargado. Guárdalo en un lugar seguro.');
  });
  document.getElementById('downloadMenuBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    downloadMenu.classList.toggle('hidden');
  });
  document.addEventListener('click', (e) => {
    if (!downloadMenu.classList.contains('hidden') && !document.getElementById('downloadDropdown').contains(e.target)){
      downloadMenu.classList.add('hidden');
    }
  });
  document.getElementById('download3dA4Btn').addEventListener('click', () => {
    if (!lastGenerated) return;
    openPrintSheet(lastGenerated.indices, lastGenerated.grid, {
      title: `CipherCube ${TIERS[lastGenerated.tier] ? TIERS[lastGenerated.tier].label : ''}`.trim(),
      heading: 'Cubo para imprimir y armar',
      paperSize: 'a4',
    });
    downloadMenu.classList.add('hidden');
  });
  document.getElementById('download3dLetterBtn').addEventListener('click', () => {
    if (!lastGenerated) return;
    openPrintSheet(lastGenerated.indices, lastGenerated.grid, {
      title: `CipherCube ${TIERS[lastGenerated.tier] ? TIERS[lastGenerated.tier].label : ''}`.trim(),
      heading: 'Cubo para imprimir y armar',
      paperSize: 'letter',
    });
    downloadMenu.classList.add('hidden');
  });
  document.getElementById('viewInfoBtn').addEventListener('click', () => {
    if (!lastGenerated) return;
    document.getElementById('infoCapacity').textContent = `${lastGenerated.built.usableCapacity} bytes`;
    document.getElementById('infoGrid').textContent = `${lastGenerated.built.grid}×${lastGenerated.built.grid}`;
    document.getElementById('infoVersion').textContent = 'Formato ' + new TextDecoder().decode(MAGIC);
    document.getElementById('infoKdf').textContent = lastGenerated.built.kdf === 'argon2id' ? 'Argon2id' : 'PBKDF2-SHA256';
    document.getElementById('infoChecksum').textContent = lastGenerated.checksum;
    document.getElementById('infoMasterPhrase').textContent = lastGenerated.realPass;
    openSheet(document.getElementById('infoSheetBackdrop'));
  });
  document.getElementById('infoSheetClose').addEventListener('click', () => closeSheet(document.getElementById('infoSheetBackdrop')));
  document.getElementById('infoSheetBackdrop').addEventListener('click', (e) => {
    if (e.target.id==='infoSheetBackdrop') closeSheet(e.target);
  });
  document.getElementById('createAnotherBtn').addEventListener('click', resetCreateForm);

  document.getElementById('mpToggleBtn').addEventListener('click', () => {
    if (!lastGenerated) return;
    mpRevealed = !mpRevealed;
    document.getElementById('mpValue').textContent = mpRevealed ? lastGenerated.realPass : '••••••••••';
    document.getElementById('mpToggleBtn').textContent = mpRevealed ? 'Ocultar' : 'Mostrar';
  });
  document.getElementById('mpCopyBtn').addEventListener('click', async () => {
    if (!lastGenerated) return;
    try{
      await navigator.clipboard.writeText(lastGenerated.realPass);
      showToast('Frase copiada al portapapeles.');
    } catch(_){
      const ta = document.createElement('textarea');
      ta.value = lastGenerated.realPass; ta.style.position='fixed'; ta.style.opacity='0';
      document.body.appendChild(ta); ta.select();
      try{ document.execCommand('copy'); showToast('Frase copiada al portapapeles.'); }
      catch(_){ showError('No se pudo copiar automáticamente. Selecciónala manualmente.'); }
      ta.remove();
    }
  });
}

/* ---- Perfil ---- */
function renderPerfil(){
  if (!appState.userName) { document.getElementById('perfilOnboard').style.display='block'; document.getElementById('perfilMain').style.display='none'; return; }
  document.getElementById('perfilOnboard').style.display='none'; document.getElementById('perfilMain').style.display='block';
  document.getElementById('avatarCircle').textContent = appState.userName.trim()[0]?.toUpperCase() || '?';
  document.getElementById('profileName').textContent = appState.userName;
  document.getElementById('profileCubeCount').textContent = appState.myCubes.length;
  const themeToggle = document.getElementById('themeToggle');
  if (themeToggle) themeToggle.checked = appState.theme === 'dark';
  // Botón del panel de administración: pista visual basada en el flag is_admin
  // que firma el backend (con fallback al correo). El acceso real lo valida el
  // servidor: las rutas /api/admin/* responden 403 a cualquier no-admin.
  const adminBtn = document.getElementById('openAdminBtn');
  if (adminBtn){
    const user = getCurrentUser();
    const isAdmin = !!user && (user.isAdmin === true || isAdminEmail(user.email));
    adminBtn.style.display = isAdmin ? 'flex' : 'none';
  }
  // Aviso de correo sin verificar (solo con sesión iniciada y email no verificado).
  const verifyNotice = document.getElementById('emailVerifyNotice');
  if (verifyNotice){
    const user = getCurrentUser();
    verifyNotice.style.display = (user && user.emailVerified === false) ? 'flex' : 'none';
  }
  // La sección de 2FA solo tiene sentido con sesión iniciada.
  const twoFATrigger = document.getElementById('twoFATrigger');
  if (twoFATrigger) twoFATrigger.style.display = getCurrentUser() ? 'flex' : 'none';
  const cubesList = document.getElementById('myCubesList');
  cubesList.innerHTML = appState.myCubes.length ? '' : '<div class="hint">Aún no has creado ningún cubo.</div>';
  appState.myCubes.slice().reverse().forEach(c => {
    const item = document.createElement('div'); item.className='mycube-item';
    item.innerHTML = `<div><div class="mt">Cubo ${c.tier}</div></div><div class="mts">${c.ts.toLocaleTimeString()}</div>`;
    cubesList.appendChild(item);
  });
}
function initPerfil(){
  document.getElementById('openAdminBtn').addEventListener('click', () => openAdmin());
  document.getElementById('themeToggle').addEventListener('change', e => setTheme(e.target.checked ? 'dark' : 'light'));

  document.getElementById('changePassTrigger').addEventListener('click', (e) => {
    document.getElementById('changePassBody').classList.toggle('show');
    e.currentTarget.classList.toggle('open');
  });
  document.getElementById('changePassBtn').addEventListener('click', async () => {
    const current = document.getElementById('currentPass').value;
    const next = document.getElementById('newPass').value;
    if (!current || !next){ showError('Completa ambos campos.'); return; }
    const btn = document.getElementById('changePassBtn');
    btn.disabled = true; const prev = btn.textContent; btn.innerHTML='<span class="spinner"></span> Guardando…';
    try{
      await changePassword(current, next);
      document.getElementById('currentPass').value=''; document.getElementById('newPass').value='';
      document.getElementById('changePassBody').classList.remove('show');
      document.getElementById('changePassTrigger').classList.remove('open');
      renderPerfil();
    } catch(e){ showError(e.message); }
    finally { btn.disabled=false; btn.textContent=prev; }
  });

  // Reenviar correo de verificación.
  const resendBtn = document.getElementById('resendVerifyBtn');
  if (resendBtn) resendBtn.addEventListener('click', async () => {
    resendBtn.disabled = true; const prev = resendBtn.textContent;
    resendBtn.innerHTML = '<span class="spinner"></span> Enviando…';
    try{ await authApi.resendVerification(); showToast('Correo de verificación enviado. Revisa tu bandeja.'); }
    catch(e){ showError(e.message || 'No se pudo enviar el correo.'); }
    finally{ resendBtn.disabled = false; resendBtn.textContent = prev; }
  });

  // ---- 2FA ----
  initTwoFactorUI();

  document.getElementById('logoutBtn').addEventListener('click', async () => {
    await logout();
    renderPerfil();
  });
}

/* ---- Verificación en dos pasos (perfil) ---- */
function initTwoFactorUI(){
  const trigger = document.getElementById('twoFATrigger');
  if (!trigger) return;
  const body = document.getElementById('twoFABody');
  const statusEl = document.getElementById('twoFAStatus');
  const setupEl = document.getElementById('twoFASetup');
  const startBtn = document.getElementById('twoFAStartBtn');
  const recoveryEl = document.getElementById('twoFARecovery');
  const disableEl = document.getElementById('twoFADisable');

  async function refresh(){
    setupEl.style.display = 'none';
    recoveryEl.style.display = 'none';
    disableEl.style.display = 'none';
    startBtn.style.display = 'none';
    statusEl.textContent = 'Cargando…';
    try{
      const st = await twoFactorApi.status();
      if (st.enabled){
        statusEl.textContent = `Activado ✓ · ${st.recoveryCodesLeft} códigos de recuperación sin usar.`;
        disableEl.style.display = 'block';
      } else {
        statusEl.textContent = 'Añade una capa extra de seguridad con una app autenticadora (Google Authenticator, Authy…).';
        startBtn.style.display = 'block';
      }
    } catch(e){ statusEl.textContent = e.message || 'No se pudo cargar el estado del 2FA.'; }
  }

  trigger.addEventListener('click', () => {
    const open = body.classList.toggle('show');
    trigger.classList.toggle('open', open);
    if (open) refresh();
  });

  startBtn.addEventListener('click', async () => {
    startBtn.disabled = true; const prev = startBtn.textContent;
    startBtn.innerHTML = '<span class="spinner"></span> Generando…';
    try{
      const data = await twoFactorApi.setup();
      document.getElementById('twoFAQr').src = data.qrDataUrl;
      document.getElementById('twoFASecret').textContent = data.secret;
      setupEl.style.display = 'block';
      startBtn.style.display = 'none';
      statusEl.textContent = 'Escanea el QR y escribe el código que muestra tu app.';
    } catch(e){ showError(e.message || 'No se pudo iniciar el 2FA.'); }
    finally{ startBtn.disabled = false; startBtn.textContent = prev; }
  });

  document.getElementById('twoFAEnableBtn').addEventListener('click', async () => {
    const code = document.getElementById('twoFACode').value.trim();
    if (!code){ showError('Escribe el código de 6 dígitos.'); return; }
    const btn = document.getElementById('twoFAEnableBtn');
    btn.disabled = true; const prev = btn.textContent; btn.innerHTML = '<span class="spinner"></span> Activando…';
    try{
      const { recoveryCodes } = await twoFactorApi.enable(code);
      setupEl.style.display = 'none';
      document.getElementById('twoFACode').value = '';
      recoveryEl.style.display = 'block';
      recoveryEl.innerHTML = `
        <div class="hint" style="margin-bottom:6px;">✅ 2FA activado. Guarda estos códigos de recuperación en un lugar seguro (cada uno sirve una sola vez):</div>
        <div class="card" style="padding:12px 16px;font-family:monospace;line-height:1.9;">${recoveryCodes.map(c => `<div>${c}</div>`).join('')}</div>`;
      showToast('Verificación en dos pasos activada.');
      // Refresca la sesión para reflejar twoFactorEnabled.
      try{ await authApi.me(); }catch(_){ /* no crítico */ }
    } catch(e){ showError(e.message || 'Código incorrecto.'); }
    finally{ btn.disabled = false; btn.textContent = prev; }
  });

  document.getElementById('twoFADisableBtn').addEventListener('click', async () => {
    const pass = document.getElementById('twoFADisablePass').value;
    if (!pass){ showError('Confirma tu contraseña.'); return; }
    const btn = document.getElementById('twoFADisableBtn');
    btn.disabled = true; const prev = btn.textContent; btn.innerHTML = '<span class="spinner"></span> Desactivando…';
    try{
      await twoFactorApi.disable(pass);
      document.getElementById('twoFADisablePass').value = '';
      showToast('Verificación en dos pasos desactivada.');
      await refresh();
    } catch(e){ showError(e.message || 'No se pudo desactivar el 2FA.'); }
    finally{ btn.disabled = false; btn.textContent = prev; }
  });
}

/* ---- Service Worker (PWA) ---- */
function registerServiceWorker(){
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* sin SW la app sigue funcionando */ });
  });
}

/* ---- Bootstrap ----
   Cada paso se ejecuta aislado: si uno falla (p. ej. por un elemento ausente
   durante una transición de caché de la PWA), se registra y el resto sigue. Así
   un fallo puntual nunca vuelve a tumbar toda la app (navegación incluida). */
function safe(label, fn){
  try { fn(); } catch (e){ console.error(`[init] ${label} falló:`, e); }
}
function initApp(){
  safe('applyTheme', applyTheme);
  safe('backdrop', () => initBackdrop(document.getElementById('backdrop')));
  safe('initInstall', initInstall);
  safe('loadArgon2', loadArgon2); // en segundo plano: si falla o tarda, buildPayload usa PBKDF2
  safe('initNavigation', initNavigation);
  safe('initCamera', initCamera);
  safe('initLiveScanner', initLiveScanner);
  let prevScreen = 'crear';
  safe('onScreenChange', () => onScreenChange(name => {
    if (name==='perfil') renderPerfil();
    if (name==='camara'){ resetCameraScreen(); startLiveScanner(); }
    if (prevScreen==='camara' && name!=='camara') stopLiveScanner();
    prevScreen = name;
  }));

  safe('initHiddenToggle', initHiddenToggle);
  safe('initGenerate', initGenerate);
  safe('initResultView', initResultView);
  safe('counter', updateSecretCounter);

  safe('initPerfil', initPerfil);
  safe('initAdmin', initAdmin);
  safe('initAuthUI', initAuthUI);
  // Cuando cambia la sesión, refresca el perfil.
  safe('setOnAuthChange', () => setOnAuthChange(renderPerfil));
  safe('initAuth', initAuth); // restaura la sesión (async, no bloquea)

  safe('registerServiceWorker', registerServiceWorker);
}
initApp();
