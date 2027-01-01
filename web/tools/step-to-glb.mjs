/* Convierte los STEP reales del cubo (Onshape) en public/cubo/ciphercube.glb.
     npm run modelo -- "C:/ruta/a/los/step"
   1 unidad = 1 cm. El GLB que se publica es un SEÑUELO: por fuera mide lo mismo, pero las
   piezas no encajan entre sí (ver `senuelo`). Con --real sale la geometría exacta, en
   ciphercube-real.local.glb, que no se sube.
   Los STEP son los planos de fabricación: no se guardan en el repositorio.

   Cada pieza sale con dos materiales, que es como se ve una pieza impresa en 3D:
     pla_lados  superficies donde se notan las capas apiladas (0.2 mm)
     pla_tapas  superficies planas, con las pasadas de la boquilla en diagonal */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Document, NodeIO } from '@gltf-transform/core';
import { KHRONOS_EXTENSIONS } from '@gltf-transform/extensions';
import { weld, quantize, prune } from '@gltf-transform/functions';

const real = process.argv.includes('--real');
const dir = process.argv.slice(2).find(a => !a.startsWith('--'));
if (!dir) { console.error('Falta la carpeta con los STEP.'); process.exit(1); }
const occt = await createRequire(import.meta.url)('occt-import-js')();

const CM = 0.1, LAYER_MM = 0.2, LINE_MM = 0.42;
const LINES_PER_TILE = 8;                 // la textura de relieve trae 8 líneas
const PARTS = [
  { file: 'Center cube', node: 'centro', center: [0, 0, 'mid'] },
  ...['I', 'II', 'III', 'IV', 'V', 'VI'].map((file, i) => ({ file, node: `marco_${i + 1}`, center: ['mid', 'mid', 0] })),
];

// La receta del señuelo vive en un archivo local: con ella se podría recuperar la pieza real.
const { senuelo } = real ? {} : await import('./senuelo.local.mjs');

const doc = new Document();
const buffer = doc.createBuffer();
const scene = doc.createScene('ciphercube');
const mats = { lados: doc.createMaterial('pla_lados'), tapas: doc.createMaterial('pla_tapas') };

for (const part of PARTS) {
  const res = occt.ReadStepFile(new Uint8Array(fs.readFileSync(path.join(dir, part.file + '.step'))), {
    linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.35,
  });
  if (!res.success || res.meshes.length !== 1) throw new Error(`No se pudo leer ${part.file}`);
  const m = res.meshes[0], P = m.attributes.position.array, N = m.attributes.normal.array, I = m.index.array;
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (let i = 0; i < P.length; i++) { lo[i % 3] = Math.min(lo[i % 3], P[i]); hi[i % 3] = Math.max(hi[i % 3], P[i]); }
  const c = part.center.map((v, k) => (v === 'mid' ? (lo[k] + hi[k]) / 2 : v));

  const out = { lados: { p: [], n: [], t: [] }, tapas: { p: [], n: [], t: [] } };
  for (let i = 0; i < I.length; i += 3) {
    const nz = Math.abs(N[I[i] * 3 + 2] + N[I[i + 1] * 3 + 2] + N[I[i + 2] * 3 + 2]) / 3;
    const o = nz > 0.98 ? out.tapas : out.lados;
    const tri = [0, 1, 2].map(k => { const v = I[i + k] * 3, q = [P[v] - c[0], P[v + 1] - c[1], P[v + 2] - c[2]]; return real ? q : senuelo(part, ...q); });
    const [A, B, C] = tri, e1 = B.map((q, k) => q - A[k]), e2 = C.map((q, k) => q - A[k]);
    const fn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], fl = Math.hypot(...fn) || 1;
    for (let k = 0; k < 3; k++) {
      const v = I[i + k] * 3, [x, y, z] = tri[k];
      o.p.push(x * CM, y * CM, z * CM);
      if (real) o.n.push(N[v], N[v + 1], N[v + 2]); else o.n.push(fn[0] / fl, fn[1] / fl, fn[2] / fl); // las caras movidas cambian de orientación
      if (o === out.tapas) o.t.push((x + y) / 20, (x - y) * Math.SQRT1_2 / (LINE_MM * LINES_PER_TILE));
      else o.t.push((Math.abs(N[v]) > Math.abs(N[v + 1]) ? y : x) / 20, z / (LAYER_MM * LINES_PER_TILE));
    }
  }
  const mesh = doc.createMesh(part.node);
  for (const k of ['tapas', 'lados']) {
    if (!out[k].p.length) continue;
    const acc = (type, arr) => doc.createAccessor().setType(type).setArray(new Float32Array(arr)).setBuffer(buffer);
    mesh.addPrimitive(doc.createPrimitive().setMaterial(mats[k])
      .setAttribute('POSITION', acc('VEC3', out[k].p)).setAttribute('NORMAL', acc('VEC3', out[k].n)).setAttribute('TEXCOORD_0', acc('VEC2', out[k].t)));
  }
  scene.addChild(doc.createNode(part.node).setMesh(mesh));
  console.log(part.node.padEnd(8), hi.map((v, k) => (v - lo[k]).toFixed(2)).join(' × '), 'mm ·', I.length / 3, 'triángulos');
}

// Las UV se salen de 0..1 a propósito (textura repetida): se dejan en coma flotante.
await doc.transform(weld(), quantize({ pattern: /^(POSITION|NORMAL)$/, quantizePosition: 16, quantizeNormal: 10 }), prune());
const file = new URL(real ? '../ciphercube-real.local.glb' : '../public/cubo/ciphercube.glb', import.meta.url);
fs.writeFileSync(file, await new NodeIO().registerExtensions(KHRONOS_EXTENSIONS).writeBinary(doc));
console.log(real ? 'REAL' : 'señuelo', (fs.statSync(file).size / 1024).toFixed(0), 'KB');
