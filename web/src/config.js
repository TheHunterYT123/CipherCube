/* Direcciones y datos del negocio. Lo que cambia al desplegar va en variables de entorno. */
const env = import.meta.env;
export const APP_URL = env.PUBLIC_APP_URL || 'https://thehunteryt123.github.io/CipherCube/';
/* null = publicada sin servidor: la web se ve completa, pero sin cuentas ni compras. */
export const API_URL = env.PUBLIC_API_URL ? env.PUBLIC_API_URL.replace(/\/$/, '') : env.DEV ? 'http://localhost:4000' : null;

/* La ley pide decir quién vende y cómo contactarlo. Sin estos datos la web NO compila para
   publicarse (ver Base.astro); en local aparecen marcados como pendientes. */
export const NEGOCIO = {
  nombre: env.PUBLIC_NEGOCIO_NOMBRE || '',        // nombre completo o razón social
  domicilio: env.PUBLIC_NEGOCIO_DOMICILIO || '',
  correo: env.PUBLIC_NEGOCIO_CORREO || '',
  telefono: env.PUBLIC_NEGOCIO_TELEFONO || '',
};
export const FALTAN = Object.entries(NEGOCIO).filter(([, v]) => !v).map(([k]) => k);

/* Se ve mientras responde la tienda. El precio que se cobra es siempre el del servidor. */
export const PRECIO_REFERENCIA = 150000;
