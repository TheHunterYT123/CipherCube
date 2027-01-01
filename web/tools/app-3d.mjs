/* Empaqueta la escena del cubo para la app (que no usa npm): vendor/cubo3d.js + assets/ciphercube.glb */
import { build } from 'vite';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const at = p => fileURLToPath(new URL(p, import.meta.url));
await build({
  root: at('..'), configFile: false, publicDir: false, logLevel: 'warn',
  build: { outDir: at('../../vendor'), emptyOutDir: false, lib: { entry: at('../src/cube3d/stage.js'), formats: ['es'], fileName: () => 'cubo3d.js' } },
});
fs.copyFileSync(at('../public/cubo/ciphercube.glb'), at('../../assets/ciphercube.glb'));
console.log('vendor/cubo3d.js', Math.round(fs.statSync(at('../../vendor/cubo3d.js')).size / 1024), 'KB');
