'use strict';
/* =========================================================
   CAMERA — pantalla "Descifrar": abrir un cubo desde su archivo.
   El escaneo con cámara vive en camera-live.js. Las imágenes PNG exactas que
   exportaban versiones anteriores también se siguen abriendo.
   ========================================================= */
import {
  TIERS, capacityBytesForGrid, detectTierFromImageDimensions, readColorIndicesFromImage,
  colorIndicesToPayload, rsDecodeRawToPayload, tryDecryptPayload, parseDecodedPayload, dataUrlForFileEntry,
} from './crypto.js';
import { detectSheetTier, decodeSheetImage } from './cube3d.js';
import { parseCubeFile } from './cube-file.js';
import { showError } from './ui.js';

const $ = id => document.getElementById(id);
let chosen = null;

function loadImage(file){
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('No se pudo abrir la imagen.')); };
    img.src = url;
  });
}
async function payloadFrom(file){
  if (!file.type.startsWith('image/')){
    if (file.size > 100000) throw new Error('Ese no es un archivo de cubo CipherCube.');
    return parseCubeFile(await file.text());
  }
  const img = await loadImage(file);
  const sheet = detectSheetTier(img, TIERS);
  if (sheet) return decodeSheetImage(img, TIERS[sheet].grid).payload;
  const tier = detectTierFromImageDimensions(img);
  if (!tier) throw new Error('Esa imagen no es un cubo. Elige el archivo del cubo o escanéalo con la cámara.');
  const grid = TIERS[tier].grid;
  return rsDecodeRawToPayload(colorIndicesToPayload(readColorIndicesFromImage(img, grid), capacityBytesForGrid(grid)), grid).payload;
}

function renderDecodedSecret(rawText){
  const reveal = $('decodeReveal');
  const decoded = parseDecodedPayload(rawText);
  reveal.innerHTML = '';
  const textBlock = document.createElement('div');
  textBlock.textContent = decoded.text || (decoded.files.length ? '(sin texto, solo archivos adjuntos)' : '');
  reveal.appendChild(textBlock);
  if (decoded.files.length){
    const list = document.createElement('div');
    list.className = 'file-list';
    decoded.files.forEach(file => {
      const row = document.createElement('div');
      row.className = 'file-item';
      const name = document.createElement('span');
      name.textContent = `${file.name || 'archivo'} · ${Math.max(1, Math.round((file.size || 0) / 1024))} KB`;
      const link = document.createElement('a');
      link.className = 'file-download';
      link.href = dataUrlForFileEntry(file);
      link.download = file.name || 'ciphercube-archivo';
      link.textContent = 'Descargar';
      row.append(name, link);
      list.appendChild(row);
    });
    reveal.appendChild(list);
  }
}

function hideResult(){ $('decodeOutput').classList.add('hidden'); $('decodeReveal').innerHTML = ''; }

/** Al volver a entrar a Descifrar: sin archivo, sin frase y sin resultado previo. */
export function resetCameraScreen(){
  chosen = null;
  $('cubeFileInput').value = '';
  $('cubeFileName').textContent = '';
  $('decodePass').value = '';
  hideResult();
}

export function initCamera(){
  $('chooseFileBtn').addEventListener('click', () => $('cubeFileInput').click());
  $('cubeFileInput').addEventListener('change', e => {
    chosen = e.target.files[0] || null;
    $('cubeFileName').textContent = chosen ? chosen.name : '';
    hideResult();
  });
  $('uploadTrigger').addEventListener('click', () => {
    const body = $('uploadBody'); body.classList.toggle('show');
    $('uploadArrow').textContent = body.classList.contains('show') ? '▴' : '▾';
  });
  $('decodeBtn').addEventListener('click', async () => {
    const btn = $('decodeBtn'), pass = $('decodePass').value;
    hideResult();
    if (!chosen) { showError('Elige primero el archivo de tu cubo.'); return; }
    if (!pass) { showError('Escribe tu frase.'); return; }
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Descifrando…';
    try{
      const result = await tryDecryptPayload(await payloadFrom(chosen), pass);
      renderDecodedSecret(result.text);
      $('decodeOutput').classList.remove('hidden');
    } catch(e){ showError(e.message); }
    finally{ btn.disabled = false; btn.textContent = 'Descifrar archivo'; }
  });
}
