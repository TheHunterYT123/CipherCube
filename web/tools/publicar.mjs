/* Genera la web para GitHub Pages en ../sitio (al lado de la app). npm run publicar
   Es una vista previa: sin servidor, sin compras y con noindex. */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const web = fileURLToPath(new URL('..', import.meta.url)), out = fileURLToPath(new URL('../../sitio', import.meta.url));
const REPO = '/CipherCube/';
execSync('npx astro build', { cwd: web, stdio: 'inherit', env: { ...process.env, PUBLIC_SITE_URL: '', PUBLIC_API_URL: '', PUBLIC_APP_URL: REPO, VISTA_ORIGEN: 'https://thehunteryt123.github.io', VISTA_BASE: `${REPO}sitio/` } });
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(`${web}/dist`, out, { recursive: true });
fs.copyFileSync(`${out}/404.html`, fileURLToPath(new URL('../../404.html', import.meta.url))); // GitHub solo usa el de la raíz
