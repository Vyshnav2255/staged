// ---------- live reload ----------
// When staged's own files change (or it restarts after an update), refresh without losing your place.
// If you're typing or have a dialog open, wait until you're done.
export function liveReload() {
  if (!('EventSource' in window)) return;
  let boot = null, pending = false;
  const busy = () => document.querySelector('.modal-wrap, .pal-wrap, .upv.is-busy') || (document.activeElement?.matches('input, textarea') && document.activeElement.value);
  // Never loop: after 3 automatic reloads in 20 seconds, stop and wait for a manual refresh.
  const looping = () => {
    try {
      const now = Date.now(), recent = JSON.parse(sessionStorage.getItem('staged-reloads') || '[]').filter((t) => now - t < 20000);
      if (recent.length >= 3) { console.warn('staged: skipped an automatic reload (too many in a row)'); return true; }
      sessionStorage.setItem('staged-reloads', JSON.stringify([...recent, now]));
    } catch {}
    return false;
  };
  const reload = () => {
    if (looping()) return;
    if (busy()) { if (!pending) { pending = true; const t = setInterval(() => { if (!busy()) { clearInterval(t); location.reload(); } }, 1500); } return; }
    location.reload();
  };
  const es = new EventSource('/api/live');
  es.addEventListener('hello', (e) => { const id = JSON.parse(e.data); if (boot && boot !== id) reload(); boot = id; });
  es.addEventListener('change', (e) => {
    const { file } = JSON.parse(e.data);
    // An update is under way: its files are changing and staged is about to restart. The update screen
    // reloads the page itself when the new staged is up, so nothing here should be swapped in between.
    if (document.querySelector('.upv.is-busy')) return;
    if (/\.css$/.test(file)) {
      // The new sheet loads beside the old one and replaces it only once it has arrived. If staged is
      // down at that moment the old one simply stays, so the page can never be left without its styles.
      for (const l of document.querySelectorAll('link[rel="stylesheet"]:not([data-next])')) {
        const next = l.cloneNode();
        next.dataset.next = '1'; next.href = l.href.replace(/(\?.*)?$/, `?v=${Date.now()}`);
        next.onload = () => { delete next.dataset.next; l.remove(); };
        next.onerror = () => next.remove();
        l.after(next);
      }
      return;
    }
    reload();
  });
}
