import { defineConfig } from 'astro/config';

// PUBLIC_SITE_URL se define al desplegar; hasta entonces la web no se publica.
export default defineConfig({
  site: process.env.PUBLIC_SITE_URL || process.env.VISTA_ORIGEN || 'http://localhost:4321',
  base: process.env.VISTA_BASE || '/',
  devToolbar: { enabled: false },
  vite: {
    // La web reutiliza tokens, logos y el descifrado de la app (../css, ../assets, ../js).
    server: { fs: { allow: ['..'] } },
    build: { chunkSizeWarningLimit: 700 },
  },
});
