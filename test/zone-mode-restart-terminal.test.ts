// Review round 2 (2026-11-02): a terminal cue cut off by a restart must still put the house back.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zoneSettled } from '../server/modules/tasks/zone.ts';
import { cleanupZone, zoneHouse } from './fixtures/zone.ts';

afterEach(cleanupZone);

for (const ending of ['stop', 'sweep', 'buzzer'] as const) {
  test(`C15: a ${ending} cue still pending at a restart is sent again once, silently, so the house is restored`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zone-terminal-'));
    try {
      const h = zoneHouse({ path: join(dir, 'burrow.sqlite') });
      const id = (await (await h.control('start')).json() as any).view.session.id;
      await (await h.control('stop')).json();
      await zoneSettled(h.app.db);
      // The process died after the session ended and before this cue reached the house.
      h.app.db.query(`UPDATE tasks_zone_moments SET cue=?, result='pending' WHERE session_id=? AND cue='stop'`).run(ending, id);
      const before = h.cues().length;
      h.down(); h.up();
      await zoneSettled(h.app.db);
      const sent = h.cues().slice(before);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.variables).toEqual({ cue: ending, message: '' });
      const moment = h.moments(id).find(m => m.cue === ending)!;
      expect(moment.result).not.toBe('failed');
      expect(moment.result).not.toBe('pending');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

test("C15: an older session's pending stop is never replayed over a newer session; the newer one's pending start is (review round 3)", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zone-terminal-'));
  try {
    const h = zoneHouse({ path: join(dir, 'burrow.sqlite') });
    const a = (await (await h.control('start')).json() as any).view.session.id;
    await (await h.control('stop')).json();
    h.setNow(h.now() + 60_000);
    const b = (await (await h.control('start')).json() as any).view.session.id;
    expect(b).not.toBe(a);
    await zoneSettled(h.app.db);
    // The house was slow: A's stop and B's start were both still in flight when the process died.
    h.app.db.query(`UPDATE tasks_zone_moments SET result='pending' WHERE (session_id=? AND cue='stop') OR (session_id=? AND cue='start')`).run(a, b);
    const before = h.cues().length;
    h.down(); h.up();
    await zoneSettled(h.app.db);
    const sent = h.cues().slice(before).map(c => c.variables as { cue: string; message: string });
    expect(sent.filter(c => c.cue === 'stop')).toHaveLength(0);
    expect(sent.filter(c => c.cue === 'start')).toEqual([{ cue: 'start', message: '' }]);
    expect(h.moments(a).find(m => m.cue === 'stop')!.result).toBe('failed');
    expect((await h.view()).session.id).toBe(b);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C15: a non-terminal cue still pending at a restart is marked failed and never replayed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zone-terminal-'));
  try {
    const h = zoneHouse({ path: join(dir, 'burrow.sqlite') });
    const id = (await (await h.control('start')).json() as any).view.session.id;
    await (await h.control('stop')).json();
    await zoneSettled(h.app.db);
    // The session has ended: its start, still pending, belongs to the past.
    h.app.db.query(`UPDATE tasks_zone_moments SET result='pending' WHERE session_id=? AND cue='start'`).run(id);
    const before = h.cues().length;
    h.down(); h.up();
    await zoneSettled(h.app.db);
    expect(h.cues().slice(before)).toHaveLength(0);
    expect(h.moments(id).find(m => m.cue === 'start')!.result).toBe('failed');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
