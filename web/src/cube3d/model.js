/* =========================================================
   MODEL — carga las piezas reales (GLB sacado de los STEP) y monta las que no tienen STEP
   porque no se imprimen: stickers de 50 mm, acrílicos de 52 × 52 × 3 mm y los puntos blancos.
   ========================================================= */
import { BoxGeometry, CanvasTexture, CircleGeometry, EdgesGeometry, Group, LineSegments, Mesh, PlaneGeometry, SRGBColorSpace, TextureLoader } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createMaterials } from './materials.js';

/* Centros (cm) de los puntos de cada marco, tal como están en los STEP. Radio 0.75 mm. */
const a = -3.05, b = -2.8, c = -2.55, d = 2.55, e = 2.8, g = 3.05;
const DOTS = [
  [[b, e]],
  [[c, d], [a, g]],
  [[b, e], [a, d], [c, g]],
  [[a, g], [c, d], [a, d], [c, g]],
  [[a, g], [b, e], [c, d], [a, d], [c, g]],
  [[a, g], [c, e], [c, g], [a, d], [c, d], [a, e]],
];
const COLS = 3, ROWS = 2;

/** faces: lienzo con las 6 caras (3 × 2); sin él se usa el cubo de demostración. */
export async function loadModel({ model, faces: own, demo }) {
  const [gltf, faces] = await Promise.all([
    new GLTFLoader().loadAsync(model),
    own ? new CanvasTexture(own) : new TextureLoader().loadAsync(demo),
  ]);
  faces.colorSpace = SRGBColorSpace; faces.anisotropy = 8;
  const mats = createMaterials(faces);

  const shadows = o => { o.castShadow = o.receiveShadow = true; return o; };
  // El GLB guarda su propia escala en cada nodo: va dentro de un grupo y se mueve el grupo.
  const part = name => {
    const node = gltf.scene.getObjectByName(name);
    const meshes = [];
    node.traverse(o => { if (o.isMesh) meshes.push(o); });
    for (const o of meshes) { o.material = mats[o.material.name]; shadows(o); o.add(new LineSegments(new EdgesGeometry(o.geometry, 20), mats.filo)); }
    const grp = new Group(); grp.add(node); return grp;
  };

  const dot = new CircleGeometry(0.075, 24);
  const plate = new BoxGeometry(5.2, 5.2, 0.3);
  const centro = part('centro'), pieces = { sticker: [], acrilico: [], marco: [] };
  for (let f = 0; f < 6; f++) {
    const marco = part(`marco_${f + 1}`);
    for (const [x, y] of DOTS[f]) { const m = new Mesh(dot, mats.puntos); m.position.set(x, y, 0.3005); marco.add(m); }
    pieces.marco.push(marco);

    const geo = new PlaneGeometry(5, 5), uv = geo.attributes.uv, col = f % COLS, row = Math.floor(f / COLS);
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) + col) / COLS, (uv.getY(i) + ROWS - 1 - row) / ROWS);
    const sticker = new Group(), front = new Mesh(geo, mats.sticker), back = new Mesh(new PlaneGeometry(5, 5), mats.papel);
    front.receiveShadow = true; front.castShadow = true;
    back.rotation.y = Math.PI; back.position.z = -0.004;
    sticker.add(front, back); pieces.sticker.push(sticker);

    // Orden de BoxGeometry: +x, -x, +y, -y (cantos), +z, -z (caras).
    const acrilico = new Group();
    const body = new Mesh(plate, [mats.canto, mats.canto, mats.canto, mats.canto, mats.acrilico, mats.acrilico]);
    const shine = new Mesh(plate, mats.reflejo);
    body.renderOrder = 1; shine.renderOrder = 2;
    acrilico.add(body, shine); pieces.acrilico.push(acrilico);
  }
  return { centro, pieces, mats };
}
