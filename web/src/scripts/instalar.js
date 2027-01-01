/* "Abrir aplicación": si el navegador puede instalarla, ofrece instalarla; si no (ya está
   instalada, iPhone, Firefox…), la abre. Cancelar la instalación también la abre. */
let ask = null;
const links = () => document.querySelectorAll('[data-app]');
addEventListener('beforeinstallprompt', e => { e.preventDefault(); ask = e; });
addEventListener('appinstalled', () => { ask = null; });
links().forEach(a => a.addEventListener('click', async e => {
  if (!ask || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  const p = ask; ask = null;
  try { await p.prompt(); if ((await p.userChoice).outcome === 'accepted') return; } catch { /* se abre en el navegador */ }
  location.href = a.href;
}));
