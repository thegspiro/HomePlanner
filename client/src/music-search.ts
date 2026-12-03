type SearchClock = { later: (run: () => void, ms: number) => number; cancel: (id: number) => void };
export function scheduleMusicSearch(query: string, search: (query: string, signal: AbortSignal) => void,
  clock: SearchClock = { later: (run, ms) => window.setTimeout(run, ms), cancel: id => window.clearTimeout(id) }) {
  const controller = new AbortController();
  const timer = clock.later(() => { if (!controller.signal.aborted) search(query, controller.signal); }, 900);
  return () => { controller.abort(); clock.cancel(timer); };
}
