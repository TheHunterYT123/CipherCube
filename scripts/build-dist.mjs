// Empaqueta el frontend (solo lo publicable) en dist/, listo para subir al
// servidor web o usar como webDir de Capacitor.
//
//   node scripts/build-dist.mjs                     → dist/ con API base por defecto
//   node scripts/build-dist.mjs https://api.midominio.com
//                                                   → además inyecta CIPHERCUBE_API_BASE en index.html
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const apiBase = process.argv[2] || null;

const INCLUDE = [
  'index.html', 'privacy.html', 'terms.html',
  'manifest.json', 'sw.js',
  'css', 'js', 'icons', 'assets', 'vendor', '.well-known',
];

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

for (const item of INCLUDE) {
  const src = path.join(root, item);
  if (!fs.existsSync(src)) { console.warn(`  (omitido, no existe: ${item})`); continue; }
  fs.cpSync(src, path.join(dist, item), { recursive: true });
}

if (apiBase) {
  const idx = path.join(dist, 'index.html');
  let html = fs.readFileSync(idx, 'utf8');
  const tag = `<script>window.CIPHERCUBE_API_BASE = '${apiBase}';</script>\n<script type="module" src="js/app.js"></script>`;
  html = html.replace('<script type="module" src="js/app.js"></script>', tag);
  fs.writeFileSync(idx, html);
  console.log(`API base inyectada: ${apiBase}`);
}

const count = fs.readdirSync(dist).length;
console.log(`dist/ generado con ${count} entradas en ${dist}`);
