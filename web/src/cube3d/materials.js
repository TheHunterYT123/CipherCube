/* =========================================================
   MATERIALS — plástico impreso, acrílico, papel y el estudio de luces.
   Todo se genera aquí: no se descargan texturas ni HDR.
   ========================================================= */
import {
  BackSide, BoxGeometry, Color, CustomBlending, DataTexture, FrontSide, LinearFilter, LinearMipmapLinearFilter, LineBasicMaterial,
  Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, PMREMGenerator, RepeatWrapping,
  OneFactor, RGBAFormat, Scene, SrcAlphaFactor, Vector2, ZeroFactor,
} from 'three';

/** Relieve de las líneas de impresión: 8 cordones redondeados por repetición. */
function layerNormals() {
  const H = 128, W = 4, LINES = 8, data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    const phase = ((y + 0.5) / H * LINES) % 1;
    const slope = Math.pow(Math.abs(phase * 2 - 1), 3) * Math.sign(phase * 2 - 1); // plano arriba, surco entre cordones
    const len = Math.hypot(slope, 1);
    for (let x = 0; x < W; x++) data.set([128, 128 + 127 * slope / len, 128 + 127 / len, 255], (y * W + x) * 4);
  }
  const t = new DataTexture(data, W, H, RGBAFormat);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter; t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}

export function createMaterials(facesTexture) {
  const normalMap = layerNormals();
  const pla = (roughness, n) => new MeshStandardMaterial({
    color: 0x1a1a1b, roughness, normalMap, normalScale: new Vector2(n, n),
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  return {
    pla_lados: pla(0.5, 0.6),
    pla_tapas: pla(0.58, 0.3),
    // Las aristas reales no son perfectas: atrapan una línea fina de luz.
    filo: new LineBasicMaterial({ color: 0xb9bdc4, transparent: true, opacity: 0.2, depthWrite: false }),
    puntos: new MeshStandardMaterial({ color: 0xf1f1ee, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    // emissive deja pasar los colores sin sombras cuando se muestra para escanear.
    sticker: new MeshStandardMaterial({ map: facesTexture, emissiveMap: facesTexture, emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.82, toneMapped: false }),
    papel: new MeshStandardMaterial({ color: 0xf4f4f2, roughness: 0.9 }),
    /* Acrílico: un tinte casi nulo + un reflejo que SUMA luz, que es lo que hace de verdad una
       placa lisa. Más barato que la refracción real (un pase menos) y no altera los colores. */
    acrilico: new MeshStandardMaterial({ color: 0xcfd8dc, roughness: 0.2, transparent: true, opacity: 0.07, depthWrite: false }),
    canto: new MeshStandardMaterial({ color: 0xdfe8ea, roughness: 0.25, transparent: true, opacity: 0.5, depthWrite: false }),
    reflejo: new MeshPhysicalMaterial({ color: 0x000000, roughness: 0.04, ior: 1.49, transparent: true, depthWrite: false,
      // Suma luz sin tocar la transparencia del lienzo: con AdditiveBlending la placa saldría negra.
      blending: CustomBlending, blendSrc: SrcAlphaFactor, blendDst: OneFactor, blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor }),
  };
}

/** Estudio fotográfico: techo difuso, dos tiras laterales que dibujan los cantos y un relleno. */
export function studioEnvironment(renderer, dark) {
  const scene = new Scene(), box = new BoxGeometry();
  const add = (color, k, p, s, side = FrontSide) => {
    const m = new Mesh(box, new MeshBasicMaterial({ color: new Color(color).multiplyScalar(k), side }));
    m.position.set(...p); m.scale.set(...s); scene.add(m);
  };
  add(0xffffff, dark ? 0.3 : 0.22, [0, 0, 0], [40, 40, 40], BackSide);
  add(0xffffff, dark ? 7 : 8, [-3, 15, 2], [13, 0.2, 7]);
  add(0xf4f8ff, dark ? 11 : 10, [-15, 3, 2], [0.2, 15, 3]);
  add(0xfff8ef, dark ? 9 : 8, [15, 2, -5], [0.2, 15, 3.5]);
  add(0xffffff, dark ? 2.5 : 2.6, [7, 3, 17], [3, 11, 0.2]);
  add(0xffffff, dark ? 0.5 : 1, [0, -15, 0], [22, 0.2, 22]);
  add(0xffffff, dark ? 1.9 : 1.1, [-6, 2, 18], [16, 14, 0.2]);
  const pmrem = new PMREMGenerator(renderer);
  const target = pmrem.fromScene(scene, 0.015);
  pmrem.dispose(); box.dispose();
  scene.traverse(o => o.material?.dispose());
  return target;
}
