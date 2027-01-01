/* Los 8 colores del cubo y cómo se sacan de los bytes: 3 bits por celda. */
export const PALETTE = ['#E69F00', '#56B4E9', '#009E73', '#F0E442', '#0072B2', '#D55E00', '#CC79A7', '#1A1A1A'];
export const bytes = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
export function cellAt(data, i) {
  const bit = i * 3, v = (data[bit >> 3] << 8) | (data[(bit >> 3) + 1] || 0);
  return (v >> (13 - (bit & 7))) & 7;
}
