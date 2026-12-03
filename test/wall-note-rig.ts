/**
 * Made-up stands-ins for the note board's tests (run ISA
 * wall-kit F6): a board on a hand-moved clock, a recorder in
 * place of a canvas, and made-up lines. Not a test file; the note's tests import it.
 */
import { expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OwleryNote } from '../client/src/api.ts';
import { createNoteBoard, type NoteBoardDeps, type NoteOp } from '../client/src/wall/note/board.ts';
import type { InkContext, NoteStroke } from '../client/src/wall/note/ink.ts';

export const ROOT = join(import.meta.dir, '..');
export const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
export const line = (id: string, c: NoteStroke['c'] = 'blue', p: [number, number][] = [[10, 10], [20, 20]]): NoteStroke => ({ id, p, c, w: 2 });
export const note = (strokes: NoteStroke[], rev: number, updated_at = '2026-11-22T15:14:00.000Z'): OwleryNote =>
  ({ ink: { strokes }, updated_at, rev }) as unknown as OwleryNote;

/** A clock and timers the test moves by hand. */
export function fakeClock() {
  let at = Date.now();
  let next = 1;
  const timers = new Map<number, { when: number; run: () => void }>();
  return {
    now: () => at,
    schedule: (run: () => void, ms: number) => { const id = next++; timers.set(id, { when: at + ms, run }); return id; },
    cancel: (id: number) => { timers.delete(id); },
    async advance(ms: number) {
      const until = at + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.when <= until).sort((a, b) => a[1].when - b[1].when)[0];
        if (!due) break;
        timers.delete(due[0]);
        at = due[1].when;
        due[1].run();
        await settle();
      }
      at = until;
    },
    pending: () => timers.size,
  };
}
export const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
/** Move the board's clock and let real time pass until `done`, for a board talking to the real app. */
export async function drained(r: { clock: { advance: (ms: number) => Promise<void> } }, done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    await r.clock.advance(1_000);
  }
  expect(done()).toBe(true);
}

/** A board on made-up deps: `answer` decides each send. */
export function rig(answer: (op: NoteOp) => Promise<OwleryNote | null>, kept: unknown = []) {
  const clock = fakeClock();
  const sent: NoteOp[] = [];
  let stored: readonly NoteOp[] = [];
  let ids = 0;
  const deps: NoteBoardDeps = {
    send: (op) => { sent.push(op); return answer(op); },
    read: async () => null,
    keep: (ops) => { stored = ops; },
    kept: () => kept,
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
    newId: () => `op${String(++ids).padStart(6, '0')}`,
  };
  const board = createNoteBoard(deps);
  return { board, clock, sent, stored: () => stored };
}

/** A recorder standing in for a canvas's 2D context. */
export function recorder() {
  const ops: string[] = [];
  const ctx: InkContext = {
    globalCompositeOperation: 'source-over', strokeStyle: '', fillStyle: '', lineWidth: 0, lineCap: '', lineJoin: '',
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    beginPath: () => ops.push('begin'),
    moveTo: (x, y) => ops.push(`move ${x},${y}`),
    lineTo: (x, y) => ops.push(`line ${x},${y}`),
    arc: (x, y, r) => ops.push(`dot ${x},${y} r${r}`),
    stroke: () => ops.push(`stroke ${ctx.globalCompositeOperation} ${ctx.strokeStyle} ${ctx.lineWidth}`),
    fill: () => ops.push(`fill ${ctx.globalCompositeOperation} ${ctx.fillStyle}`),
    clearRect: () => ops.push('clear'),
  };
  return { ctx, ops };
}
export const colour = (ink: string) => `token:${ink}`;
