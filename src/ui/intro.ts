/** The 3D load's 15 s of visible time. Self contained: Base emits it into the first-paint script. */
export function visibleDeadline() {
  const owner = visibleDeadline as typeof visibleDeadline & { stop?: () => void };
  owner.stop?.();
  let left = 15000, since = Date.now(), hidden = document.hidden;
  let timer = 0;
  const elapsed = () => {
    const now = Date.now();
    if (!hidden) left -= now - since;
    since = now; hidden = document.hidden;
  };
  const stop = () => { clearTimeout(timer); document.removeEventListener('visibilitychange', elapsed); };
  const tick = () => {
    elapsed();
    if (document.documentElement.dataset.boot !== '3d' || document.body?.dataset.scene === 'ready') { stop(); return; }
    if (left <= 0) { stop(); document.documentElement.dataset.boot = 'failed'; dispatchEvent(new Event('scene:failed')); return; }
    timer = window.setTimeout(tick, Math.min(1000, left));
  };
  owner.stop = stop;
  document.addEventListener('visibilitychange', elapsed);
  tick();
  return stop;
}
