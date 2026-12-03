import { expect, test } from 'bun:test';
import { scheduleMusicSearch } from '../client/src/music-search.ts';
test('typing bursts reach search once after a full pause; cancelled and old requests cannot complete', () => {
  let now = 0; let id = 0; const timers = new Map<number, { at: number; run: () => void }>();
  const clock = { later: (run: () => void, ms: number) => { const key = ++id; timers.set(key, { at: now + ms, run }); return key; }, cancel: (key: number) => { timers.delete(key); } };
  const advance = (ms: number) => { now += ms; for (const [key, t] of timers) if (t.at <= now) { timers.delete(key); t.run(); } };
  const calls: { query: string; signal: AbortSignal }[] = []; const search = (query: string, signal: AbortSignal) => { calls.push({ query, signal }); };
  let dispose = () => {};
  for (const query of ['z', 'za', 'zac', 'zach']) { dispose(); dispose = scheduleMusicSearch(query, search, clock); advance(300); }
  expect(calls).toEqual([]); advance(700); expect(calls.map(c => c.query)).toEqual(['zach']);
  dispose(); expect(calls[0]!.signal.aborted).toBe(true);
  const cancel = scheduleMusicSearch('next', search, clock); cancel(); advance(2000); expect(calls).toHaveLength(1);
});
