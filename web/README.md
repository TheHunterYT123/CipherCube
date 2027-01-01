# Web comercial de CipherCube

    npm install
    npm run dev          # http://localhost:4321
    npm run build        # dist/, HTML estático

La tienda y las cuentas necesitan el servidor: `cd backend && npm run migrate && npm run dev` (http://localhost:4000).

- Videos: `src/data/videos.js`. Kit: `src/data/kit.js`. Preguntas: `src/data/preguntas.js`. Datos del negocio: variables `PUBLIC_NEGOCIO_*` (ver `src/config.js`); sin ellas no se puede compilar para publicar.
- Panel de la tienda: `/admin/`, solo para administradores.
- `src/cube3d/` escena 3D. `assembly.js` decide dónde va cada pieza en cada instante; `materials.js`, cómo se ve.
- `npm run modelo -- "carpeta/con/los/STEP"` regenera `public/cubo/ciphercube.glb`. Los STEP no se guardan aquí.
- `npm run cubo-demo` vuelve a cifrar el cubo del inicio a partir de `cubo-demo.local.json` (trae el código de descuento; no se sube).
- `tests/escaneo-pantalla.js` comprueba en el navegador que el escáner de la app lee el cubo de la página.
- `PUBLIC_APP_URL`, `PUBLIC_API_URL` y `PUBLIC_SITE_URL` se definen al desplegar. Sin `PUBLIC_SITE_URL` la página lleva `noindex`.


## Publicar
    npm run publicar     # genera ../sitio (la web) y ../404.html para GitHub Pages
    npm run app-3d       # lleva la escena del cubo a la app (vendor/cubo3d.js)

`sitio/` y `vendor/cubo3d.js` se generan: no se editan a mano.

## El modelo 3D publicado es un señuelo
Por fuera se ve igual, pero sus piezas no encajan. El real y la receta (`*.local.*`) y los STEP se quedan solo en local.
