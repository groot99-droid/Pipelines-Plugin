// One frame loop for every surface on the page.
//
// It runs only while something has to move: no loop when everything is paused, off screen or the tab is hidden. At
// most maxActive surfaces move in one frame; with more, they take turns, and each is told how much time has passed
// since its own last turn, so all of them keep the same speed.

const page = () => ({
  raf: (fn) => requestAnimationFrame(fn),
  caf: (id) => cancelAnimationFrame(id),
  hidden: () => document.hidden,
  onVisibility: (fn) => document.addEventListener('visibilitychange', fn),
});

export function createScheduler(env) {
  const items = new Map();                       // step function -> time of its last turn
  let host = env || null;
  let frame = 0;
  let paused = false;
  let max = Infinity;
  let turn = 0;

  const idle = () => paused || items.size === 0 || host.hidden();
  function tick(now) {
    frame = 0;
    if (idle()) return;
    const list = [...items.keys()];
    const count = Math.min(max, list.length);
    if (turn >= list.length) turn = 0;
    for (let i = 0; i < count; i += 1) {
      const step = list[(turn + i) % list.length];
      const last = items.get(step);
      if (last === undefined) continue;          // removed by an earlier step of this frame
      items.set(step, now);
      step(last === null ? 0 : Math.min(250, now - last));
    }
    turn = list.length ? (turn + count) % list.length : 0;
    wake();
  }
  function wake() {
    if (!host) { host = page(); }
    if (!host.watched) { host.watched = true; host.onVisibility(rest); }
    if (!frame && !idle()) frame = host.raf(tick);
  }
  // After a rest nobody has lost time.
  function rest() {
    for (const step of items.keys()) items.set(step, null);
    if (idle()) { if (frame) host.caf(frame); frame = 0; } else wake();
  }
  return {
    add(step) { if (!items.has(step)) { items.set(step, null); wake(); } },
    remove(step) { items.delete(step); if (!items.size && frame) { host.caf(frame); frame = 0; } },
    pauseAll() { paused = true; if (host) rest(); },
    resumeAll() { paused = false; if (items.size) { wake(); rest(); } },
    setMaxActive(n) { max = Number.isFinite(n) ? Math.max(1, Math.floor(n)) : Infinity; },
    get paused() { return paused; },
    get size() { return items.size; },
    get running() { return frame !== 0; },
  };
}

export const scheduler = createScheduler();
