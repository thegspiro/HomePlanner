/**
 * The family's note board on the wall, its store, ink and pad (run ISA
 * wall-kit F6: ISC-53, ISC-54, ISC-55, ISC-115, ISC-116).
 * Made-up lines only; no family data.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OwleryNote } from '../client/src/api.ts';
import { applyOp, opRequest, readOwed, UNDO_CLEAR_FOR, type NoteOp } from '../client/src/wall/note/board.ts';
import {
  growLine,
  lineWidthOn,
  MAX_NOTE_BYTES,
  MAX_NOTE_STROKES,
  MAX_STROKE_POINTS,
  newNoteId,
  NOTE_INKS,
  NOTE_SHEET,
  noteHasRoom,
  paintLine,
  paintNote,
  readNote,
  startLine,
  strokeBytes,
} from '../client/src/wall/note/ink.ts';
import { createNotePad } from '../client/src/wall/note/pad.ts';
import { HOLD_AFTER_LINE, noteHolds, savingWords, undoWords } from '../client/src/wall/note/words.ts';
import { createApp } from '../server/app.ts';
import { rid } from '../server/lib/ids.ts';
import * as server from '../server/modules/owlery/note.ts';
import { seedUsers } from '../server/seed.ts';
import { colour, drained, line, note, recorder, rig, settle, source } from './wall-note-rig.ts';

describe('the note\'s ink: the Owlery\'s points, a named pen, and the server\'s own limits (ISC-53)', () => {
  test('the wall holds the note to exactly the size the server states', () => {
    expect([MAX_NOTE_STROKES, MAX_STROKE_POINTS, MAX_NOTE_BYTES]).toEqual([server.MAX_NOTE_STROKES, server.MAX_STROKE_POINTS, server.MAX_NOTE_BYTES]);
    expect(NOTE_INKS.map((ink) => ink.id)).toEqual([...server.NOTE_INKS]);
    // A line's size as the wall counts it is the server's stored text, byte for byte.
    const db = { stroke: JSON.stringify({ p: [[1, 2], [300, 400]], c: 'gold', w: 3 }) };
    expect(strokeBytes({ p: [[1, 2], [300, 400]], c: 'gold', w: 3 })).toBe(new TextEncoder().encode(db.stroke).byteLength);
  });

  test('five inks, each with its name and its token; no colour is written in the wall\'s source', () => {
    expect(NOTE_INKS.map((ink) => `${ink.label}:${ink.token}`)).toEqual([
      'Black:--kit-note-black', 'Blue:--kit-note-blue', 'Red:--kit-note-red', 'Green:--kit-note-green', 'Gold:--kit-note-gold',
    ]);
    const tokens = source('design/tokens.css');
    for (const ink of NOTE_INKS) expect(tokens).toContain(`${ink.token}:`);
    for (const file of ['ink.ts', 'board.ts', 'pad.ts', 'words.ts', 'NoteSheet.tsx', 'NoteSlip.tsx', 'WallNote.tsx', 'marks.tsx']) {
      expect(source(`client/src/wall/note/${file}`), file).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    }
  });

  test('a line from the panel is read with its id and pen; anything that is not a line is left out', () => {
    const read = readNote(note([line('lineAAAA1', 'erase'), { id: 'x', p: [[1, 2000]], c: 'blue', w: 2 } as never, { id: 'y', p: [[1, 1]], c: 'purple', w: 2 } as never], 7));
    expect(read).toEqual({ strokes: [line('lineAAAA1', 'erase')], rev: 7, updated_at: '2026-11-22T15:14:00.000Z' });
    expect(readNote(null)).toBeNull();
  });

  test('a line grows only by new points, stops at its point limit, and stops before the note passes its size', () => {
    const grown = startLine('red', 1, [5, 5]);
    expect(growLine(grown, [5, 5], MAX_NOTE_BYTES)).toBe(false);
    expect(growLine(grown, [6, 5], MAX_NOTE_BYTES)).toBe(true);
    expect(grown.p).toEqual([[5, 5], [6, 5]]);
    const long = startLine('red', 1, [0, 0]);
    for (let i = 1; i < MAX_STROKE_POINTS + 50; i++) growLine(long, [i % 1000, (i * 7) % 1000], MAX_NOTE_BYTES);
    expect(long.p.length).toBe(MAX_STROKE_POINTS);
    expect(long.full).toBe(true);
    const tight = startLine('red', 1, [0, 0]);
    const room = strokeBytes({ p: tight.p, c: 'red', w: 1 }) + 30;
    for (let i = 1; i < 50; i++) growLine(tight, [i * 10, i * 10], room);
    expect(strokeBytes({ p: tight.p, c: 'red', w: 1 })).toBeLessThanOrEqual(room);
    expect(tight.full).toBe(true);
    const full = Array.from({ length: MAX_NOTE_STROKES }, (_, i) => line(`l${i}xxxxxx`));
    expect(noteHasRoom(full)).toBe(false);
    expect(noteHasRoom(full.slice(1))).toBe(true);
  });

  test('a new line\'s id is the wall\'s own: random, and one the server takes', () => {
    const a = newNoteId(() => new Uint8Array(12).fill(171));
    expect(a).toBe(`n${'ab'.repeat(12)}`);
    expect(newNoteId()).toMatch(/^n[0-9a-f]{24}$/);
    expect(newNoteId()).not.toBe(newNoteId());
  });

  test('painting: a pen paints in its token, the eraser takes ink away, a dot is a dot, and a growing line paints only its new piece', () => {
    const size = { width: NOTE_SHEET.width, height: NOTE_SHEET.height };
    const pen = recorder();
    paintLine(pen.ctx, line('a', 'green', [[0, 0], [500, 500], [1000, 1000]]), size, colour);
    expect(pen.ops).toContain(`stroke source-over token:green ${lineWidthOn(size, 'green', 2)}`);
    expect(pen.ops.filter((op) => op.startsWith('line '))).toHaveLength(2);
    const rub = recorder();
    paintLine(rub.ctx, line('b', 'erase', [[0, 0], [10, 10]]), size, colour);
    expect(rub.ops.find((op) => op.startsWith('stroke'))).toStartWith('stroke destination-out');
    const dot = recorder();
    paintLine(dot.ctx, line('c', 'blue', [[500, 500]]), size, colour);
    expect(dot.ops).toContain(`dot ${size.width / 2},${size.height / 2} r${lineWidthOn(size, 'blue', 2) / 2}`);
    const piece = recorder();
    paintLine(piece.ctx, line('d', 'blue', [[0, 0], [100, 0], [200, 0], [300, 0]]), size, colour, 3);
    // From the point before the new one: one segment, not the whole line again.
    expect(piece.ops.filter((op) => op.startsWith('move ') || op.startsWith('line '))).toEqual([`move ${0.2 * size.width},0`, `line ${0.3 * size.width},0`]);
    const whole = recorder();
    paintNote(whole.ctx, [line('a', 'black'), line('b', 'erase'), line('c', 'red')], size, colour);
    expect(whole.ops[0]).toBe('clear');
    expect(whole.ops.filter((op) => op.startsWith('stroke')).map((op) => op.split(' ')[1])).toEqual(['source-over', 'destination-out', 'source-over']);
    // On the slip the same line is drawn in proportion.
    expect(lineWidthOn({ width: 200, height: 122 }, 'blue', 3)).toBeCloseTo((20 * 200) / NOTE_SHEET.width);
  });
});

describe('the note store: every finished line reaches the house, once (ISC-54, ISC-115)', () => {
  test('lines are owed the moment they are drawn, sent one at a time in order, and kept until the house has them', async () => {
    const answers: ((value: OwleryNote | null) => void)[] = [];
    const r = rig(() => new Promise((resolve) => answers.push(resolve)));
    r.board.draw(line('lineAAAA1'));
    r.board.draw(line('lineBBBB2'));
    expect(r.board.state().strokes.map((s) => s.id)).toEqual(['lineAAAA1', 'lineBBBB2']);
    expect(r.board.state().saving).toBe('saving');
    expect(r.sent.map((op) => op.id)).toEqual(['lineAAAA1']);
    expect(r.stored().map((op) => op.id)).toEqual(['lineAAAA1', 'lineBBBB2']);
    answers[0]!(note([line('lineAAAA1')], 3));
    await settle();
    expect(r.sent.map((op) => op.id)).toEqual(['lineAAAA1', 'lineBBBB2']);
    answers[1]!(note([line('lineAAAA1'), line('lineBBBB2')], 4));
    await settle();
    expect(r.board.state()).toMatchObject({ owed: 0, saving: 'saved', savedAt: '2026-11-22T15:14:00.000Z' });
    expect(r.stored()).toEqual([]);
  });

  test('a lost link keeps the line, says so, and sends it again until the house has it', async () => {
    let up = false;
    const r = rig(async (op) => {
      if (!up) throw new TypeError('Failed to fetch');
      return note([op.kind === 'stroke' ? op.stroke : line('x')], 2);
    });
    r.board.draw(line('lineAAAA1'));
    await settle();
    expect(r.board.state().saving).toBe('waiting');
    expect(r.board.state().strokes.map((s) => s.id)).toEqual(['lineAAAA1']);
    await r.clock.advance(2_000);
    expect(r.sent.length).toBeGreaterThanOrEqual(2);
    up = true;
    await r.clock.advance(40_000);
    expect(r.board.state()).toMatchObject({ owed: 0, saving: 'saved' });
  });

  test('a screen the house will not let write keeps every line and says so in words', async () => {
    const r = rig(async () => { throw { status: 403, message: 'the note is written only at the kitchen wall' }; });
    r.board.draw(line('lineAAAA1'));
    await settle();
    expect(r.board.state()).toMatchObject({ saving: 'not-here', owed: 1 });
    expect(savingWords(r.board.state())).toEqual({ line: 'Not saved', sub: "this screen isn't allowed to change it", saved: false });
    expect(r.stored().map((op) => op.id)).toEqual(['lineAAAA1']);
  });

  test('a line the house can never keep (a full note) is dropped, said in words, and the house\'s note read again', async () => {
    let reads = 0;
    const r = rig(async () => { throw { status: 400, message: 'the note is full: clear it to write more' }; });
    (r.board as unknown as { refresh: () => Promise<void> }).refresh = async () => { reads++; };
    r.board.draw(line('lineAAAA1'));
    await settle();
    expect(r.board.state()).toMatchObject({ saving: 'full', owed: 0, strokes: [] });
    expect(savingWords(r.board.state()).line).toBe('The note is full');
  });

  test('an older answer never puts back an older note; a newer one does, with owed lines still on top', async () => {
    const r = rig(() => new Promise(() => {}));
    r.board.adopt(note([line('lineAAAA1')], 5));
    r.board.adopt(note([], 4));
    expect(r.board.state().strokes.map((s) => s.id)).toEqual(['lineAAAA1']);
    r.board.draw(line('lineCCCC3'));
    r.board.adopt(note([line('lineAAAA1'), line('lineBBBB2')], 6));
    expect(r.board.state().strokes.map((s) => s.id)).toEqual(['lineAAAA1', 'lineBBBB2', 'lineCCCC3']);
    // The owed line has landed by the time a read brings it: it is shown once.
    r.board.adopt(note([line('lineAAAA1'), line('lineBBBB2'), line('lineCCCC3')], 7));
    expect(r.board.state().strokes.map((s) => s.id)).toEqual(['lineAAAA1', 'lineBBBB2', 'lineCCCC3']);
  });

  test('a reload with lines still owed sends them from the page\'s storage; what is kept is checked first', async () => {
    const first = rig(async () => { throw new TypeError('offline'); });
    first.board.draw(line('lineAAAA1'));
    first.board.draw(line('lineBBBB2', 'erase'));
    await settle();
    first.board.stop();
    const kept = JSON.parse(JSON.stringify(first.stored()));
    expect(readOwed([...kept, { kind: 'stroke', id: 'bad', stroke: { id: 'other', p: [], c: 'blue', w: 2 } }, 'junk', { kind: 'nope', id: 'x' }])).toEqual(kept);
    const second = rig(async (op) => note([op.kind === 'stroke' ? op.stroke : line('x')], 9), kept);
    expect(second.board.state().strokes.map((s) => s.id)).toEqual(['lineAAAA1', 'lineBBBB2']);
    await settle();
    expect(second.sent.map((op) => op.id)).toEqual(['lineAAAA1', 'lineBBBB2']);
  });

  test('Clear offers Undo for 10 seconds; an Undo before the clear left the wall sends nothing', async () => {
    const answers: ((value: OwleryNote | null) => void)[] = [];
    const r = rig(() => new Promise((resolve) => answers.push(resolve)));
    r.board.adopt(note([line('lineAAAA1'), line('lineBBBB2')], 3));
    r.board.draw(line('lineCCCC3'));
    r.board.clear();
    expect(r.board.state().strokes).toEqual([]);
    expect(r.board.state().cleared).toMatchObject({ until: r.clock.now() + UNDO_CLEAR_FOR });
    expect(undoWords(r.board.state())).toEqual({ sub: 'bring the note back', can: true });
    r.board.undo();
    expect(r.board.state().strokes.map((s) => s.id)).toEqual(['lineAAAA1', 'lineBBBB2', 'lineCCCC3']);
    expect(r.board.state().cleared).toBeNull();
    answers[0]!(note([line('lineAAAA1'), line('lineBBBB2'), line('lineCCCC3')], 4));
    await settle();
    expect(r.sent.map((op) => op.kind)).toEqual(['stroke']);
  });

  test('an Undo of a clear that was sent and is waiting to be sent again asks the house for it back (#46)', async () => {
    // The clear's first answer is lost; the house may already have cleared the note.
    let rev = 4;
    let lose = true;
    const r = rig(async (op) => {
      if (op.kind === 'clear' && lose) { lose = false; throw new Error('the answer was lost'); }
      return op.kind === 'unclear' ? note(op.was, ++rev) : note([], ++rev);
    });
    r.board.adopt(note([line('lineAAAA1')], 4));
    r.board.clear();
    await settle();
    expect(r.board.state().saving).toBe('waiting');
    r.board.undo();
    await r.clock.advance(60_000);
    // The clear is sent again (the house answers it once), then its Undo: the note comes back from the house.
    expect(r.sent.map((op) => op.kind)).toEqual(['clear', 'clear', 'unclear']);
    expect((r.sent[2] as Extract<NoteOp, { kind: 'unclear' }>).clear).toBe(r.sent[0]!.id);
    expect(r.board.state().strokes.map((s) => s.id)).toEqual(['lineAAAA1']);
    expect(r.board.state().saving).toBe('saved');
  });

  test('an Undo after the clear was sent asks the house for that clear back; after 10 seconds Undo takes back the last line', async () => {
    // The house's revision grows with every answer, as the server's does.
    let rev = 4;
    const r = rig(async (op) => (op.kind === 'clear' ? note([], ++rev) : op.kind === 'unclear' ? note(op.was, ++rev) : note([], ++rev)));
    r.board.adopt(note([line('lineAAAA1')], 4));
    r.board.clear();
    await settle();
    r.board.undo();
    await settle();
    const unclear = r.sent.find((op) => op.kind === 'unclear') as Extract<NoteOp, { kind: 'unclear' }>;
    expect(unclear.clear).toBe(r.sent[0]!.id);
    expect(r.board.state().strokes.map((s) => s.id)).toEqual(['lineAAAA1']);
    r.board.clear();
    await settle();
    await r.clock.advance(UNDO_CLEAR_FOR);
    expect(r.board.state().cleared).toBeNull();
    expect(undoWords(r.board.state())).toEqual({ sub: 'nothing to undo', can: false });
    r.board.adopt(note([line('lineDDDD4'), line('lineEEEE5')], 99));
    r.board.undo();
    expect(r.board.state().strokes.map((s) => s.id)).toEqual(['lineDDDD4']);
    expect((r.sent.at(-1) as Extract<NoteOp, { kind: 'undo' }>).stroke).toBe('lineEEEE5');
  });

  test('every owed change is laid on the note as the house will make it, and laying one twice changes nothing more', () => {
    const base = [line('a1234567'), line('b1234567')];
    const add: NoteOp = { kind: 'stroke', id: 'c1234567', stroke: line('c1234567') };
    expect(applyOp(applyOp(base, add), add).map((s) => s.id)).toEqual(['a1234567', 'b1234567', 'c1234567']);
    expect(applyOp(base, { kind: 'undo', id: 'u', stroke: 'a1234567' }).map((s) => s.id)).toEqual(['b1234567']);
    expect(applyOp(base, { kind: 'clear', id: 'x' })).toEqual([]);
    expect(applyOp([], { kind: 'unclear', id: 'y', clear: 'x', was: base })).toEqual(base);
  });
});

describe('the store against the real house: lines, a lost answer, a clear and its Undo', () => {
  let tmp: string;
  const before = process.env.BURROW_WALL_NETS;
  beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'burrow-wall-note-')); process.env.BURROW_WALL_NETS = '192.0.2.0/24'; });
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
    if (before === undefined) delete process.env.BURROW_WALL_NETS;
    else process.env.BURROW_WALL_NETS = before;
  });

  test('what the wall shows is what the house holds, even when an answer is lost after the house saved the line', async () => {
    const app = createApp(join(tmp, `${rid('wall-note')}.sqlite`));
    seedUsers(app.db);
    let loseNextAnswer = false;
    const r = rig(async (op) => {
      const { path, body } = opRequest(op);
      const response = await app.fetch(new Request(`http://burrow.local${path}`, {
        method: 'POST', headers: { host: 'burrow.local', 'content-type': 'application/json' }, body: JSON.stringify(body),
      }), '192.0.2.42');
      const answer = await response.json();
      if (!response.ok) throw { status: response.status, message: answer.message };
      if (loseNextAnswer) { loseNextAnswer = false; throw new TypeError('the answer never came'); }
      return answer.note;
    });
    const pad = createNotePad({ board: r.board, newId: () => newNoteId(), paint: () => {} });
    const bounds = { left: 100, top: 50, width: 1296, height: 792 };
    for (const [x, pen] of [[200, 'blue'], [600, 'erase'], [900, 'gold']] as const) {
      expect(pad.down(1, bounds, { clientX: x, clientY: 100 }, pen, 2)).toBe('started');
      pad.move(1, [{ clientX: x + 10, clientY: 120 }, { clientX: x + 20, clientY: 140 }]);
      if (pen === 'erase') loseNextAnswer = true;
      expect(pad.up(1)).not.toBeNull();
      // The house answers on its own time (it reads the request's body), so the test waits on a real clock here.
      await drained(r, () => !loseNextAnswer || r.board.state().owed === 0);
    }
    await drained(r, () => r.board.state().owed === 0);
    const house = server.noteView(app.db)!;
    expect(house.ink.strokes).toHaveLength(3);
    expect(r.board.state().strokes).toEqual(house.ink.strokes);
    expect(r.board.state()).toMatchObject({ owed: 0, saving: 'saved' });

    r.board.clear();
    await drained(r, () => r.board.state().owed === 0);
    expect(server.noteView(app.db)!.ink.strokes).toEqual([]);
    r.board.undo();
    await drained(r, () => r.board.state().owed === 0);
    expect(server.noteView(app.db)!.ink.strokes).toEqual(house.ink.strokes);
    expect(r.board.state().strokes).toEqual(house.ink.strokes);
    app.db.close();
  });
});

describe('the pad: a finger\'s line, from landing to lifting (ISC-53, ISC-115)', () => {
  const bounds = { left: 0, top: 0, width: 1296, height: 792 };
  function padRig() {
    const r = rig(() => new Promise(() => {}));
    const painted: [string, number, number][] = [];
    const pad = createNotePad({ board: r.board, newId: () => `pad${painted.length}xxxxx`, paint: (stroke, from) => painted.push([stroke.c, from, stroke.p.length]) });
    return { r, pad, painted };
  }

  test('each place the finger passes is painted as it comes, coalesced places included, before the line is saved', () => {
    const { r, pad, painted } = padRig();
    pad.down(7, bounds, { clientX: 129.6, clientY: 79.2 }, 'red', 3);
    expect(pad.live()!.p).toEqual([[100, 100]]);
    expect(pad.move(7, [{ clientX: 259.2, clientY: 79.2 }, { clientX: 388.8, clientY: 79.2 }])).toBe('grew');
    expect(pad.move(7, [{ clientX: 388.8, clientY: 79.2 }])).toBe('still');
    expect(pad.move(8, [{ clientX: 1000, clientY: 500 }])).toBe('still');
    expect(painted).toEqual([['red', 0, 1], ['red', 1, 3]]);
    expect(r.board.state().strokes).toEqual([]);
    const lifted = pad.up(7)!;
    expect(lifted).toMatchObject({ c: 'red', w: 3, p: [[100, 100], [200, 100], [300, 100]] });
    expect(r.board.state().strokes).toEqual([lifted]);
    expect(pad.up(7)).toBeNull();
  });

  test('a board closing under a finger, or a finger the browser lost, finishes the line as it stands: nothing is lost', () => {
    const { r, pad } = padRig();
    pad.down(1, bounds, { clientX: 10, clientY: 10 }, 'blue', 1);
    pad.move(1, [{ clientX: 20, clientY: 20 }]);
    expect(pad.finishAny()!.p.length).toBe(2);
    expect(r.board.state().strokes).toHaveLength(1);
    pad.down(2, bounds, { clientX: 30, clientY: 30 }, 'blue', 1);
    pad.down(3, bounds, { clientX: 40, clientY: 40 }, 'blue', 1);
    expect(r.board.state().strokes).toHaveLength(2);
    expect(pad.pointer()).toBe(3);
    expect(pad.finishAny()).not.toBeNull();
    expect(pad.finishAny()).toBeNull();
  });

  test('a full note starts no line', () => {
    const { r, pad } = padRig();
    r.board.adopt(note(Array.from({ length: MAX_NOTE_STROKES }, (_, i) => line(`full${String(i).padStart(4, '0')}`)), 2));
    expect(pad.down(1, bounds, { clientX: 10, clientY: 10 }, 'blue', 1)).toBe('full');
    expect(pad.live()).toBeNull();
  });

  test('a coalesced move batch that adds points and hits the per-stroke point limit paints the added points and returns full', () => {
    const { pad, painted } = padRig();
    pad.down(1, bounds, { clientX: 0, clientY: 0 }, 'blue', 2);
    // Add 1,997 points via move (1 + 1,997 = 1,998 points so 2 slots remain before MAX_STROKE_POINTS = 2,000).
    const firstBatch = Array.from({ length: MAX_STROKE_POINTS - 3 }, (_, i) => ({ clientX: (((i % 900) + 1) / 1000) * bounds.width, clientY: ((Math.floor(i / 900) + 1) / 10) * bounds.height }));
    expect(pad.move(1, firstBatch)).toBe('grew');
    expect(pad.live()!.p).toHaveLength(MAX_STROKE_POINTS - 2);
    // Next batch adds 2 points (reaching 2,000) and then hits the limit on the 3rd point.
    const countBefore = painted.length;
    const status = pad.move(1, [
      { clientX: 800, clientY: 700 },
      { clientX: 810, clientY: 700 },
      { clientX: 820, clientY: 700 },
      { clientX: 830, clientY: 700 },
    ]);
    expect(status).toBe('full');
    expect(painted.length).toBe(countBefore + 1);
    expect(pad.live()!.p).toHaveLength(MAX_STROKE_POINTS);
  });

  test('up includes lift coordinates when different from the last move (so a quick flick records both endpoints)', () => {
    const { pad } = padRig();
    pad.down(1, bounds, { clientX: 129.6, clientY: 79.2 }, 'black', 2);
    const flick = pad.up(1, { clientX: 388.8, clientY: 158.4 });
    expect(flick!.p).toEqual([[100, 100], [300, 200]]);
    // A stationary tap does not duplicate the single dot point.
    pad.down(2, bounds, { clientX: 129.6, clientY: 79.2 }, 'black', 2);
    const tap = pad.up(2, { clientX: 129.6, clientY: 79.2 });
    expect(tap!.p).toEqual([[100, 100]]);
  });
});

describe('the wall never leaves the note board by itself while it is written on (ISC-116)', () => {
  test('a finger down, a line within 90 seconds, a clear that can be undone, or a change owed holds the wall', () => {
    expect(HOLD_AFTER_LINE).toBe(90_000);
    const quiet = { fingerDown: false, lastLineAt: null, now: 1_000_000, offered: false, owed: 0 };
    expect(noteHolds(quiet)).toBe(false);
    expect(noteHolds({ ...quiet, fingerDown: true })).toBe(true);
    expect(noteHolds({ ...quiet, lastLineAt: quiet.now - 89_999 })).toBe(true);
    expect(noteHolds({ ...quiet, lastLineAt: quiet.now - 90_000 })).toBe(false);
    expect(noteHolds({ ...quiet, offered: true })).toBe(true);
    expect(noteHolds({ ...quiet, owed: 1 })).toBe(true);
  });
});
