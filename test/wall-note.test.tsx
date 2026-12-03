/**
 * The family's note board on the wall, its client half (run ISA
 * wall-kit F6: ISC-52 to ISC-58, ISC-115, ISC-116).
 * Made-up lines only; no family data.
 */
import { describe, expect, setSystemTime, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { OwleryNote } from '../client/src/api.ts';
import { NOTE_INKS, NOTE_SHEET, type NoteStroke } from '../client/src/wall/note/ink.ts';
import { NoteSlip } from '../client/src/wall/note/NoteSlip.tsx';
import { WallNote } from '../client/src/wall/note/WallNote.tsx';
import { undoLeftWords } from '../client/src/wall/note/words.ts';
import { NoteSection, whenWords } from '../client/src/screens/wall-settings/NoteSection.tsx';
import { WALL_PLACES } from '../client/src/wall/home/places.ts';
import * as server from '../server/modules/owlery/note.ts';
import { line, note, rig, source } from './wall-note-rig.ts';
import { STAMP, freshDocument, json, openAs } from './fixtures/smooth-document.ts';
import { installTinyDom } from './fixtures/tiny-dom.ts';

describe('the wall never leaves the note board by itself while it is written on (ISC-116)', () => {
  test('the board and the slip hold the wall through the one hold, and the board finishes a line when it closes', () => {
    const board = source('client/src/wall/note/WallNote.tsx');
    // Joined: the hold is touched with each renewal of the note-in-use (test/wall-note-idle.test.ts drives the clock).
    expect(board).toContain("useWallHold(holding, 'the note board is being written on', renewal);");
    expect(board).toContain('useEffect(() => () => { pad.finishAny(); }, [pad]);');
    expect(source('client/src/wall/note/NoteSlip.tsx')).toContain("useWallHold(state.owed > 0, 'the note has changes not yet saved');");
  });
});

describe('the board on the stage: its controls, its words, and nothing drawn over a control (ISC-53, ISC-55, ISC-58)', () => {
  const panel = { today: '2026-11-22T15:00:00.000Z', blocks: {} } as never;
  const html = (strokes: NoteStroke[], clear = false) => {
    const r = rig(() => new Promise(() => {}));
    r.board.adopt(note(strokes, 2));
    if (clear) r.board.clear();
    return renderToStaticMarkup(createElement(WallNote, { panel, reload: async () => {}, onHome: () => {}, board: r.board }));
  };

  test('Close, Undo and Clear in the bar; five named inks, three widths and the eraser in their panel; the pen in hand said in words', () => {
    const page = html([line('lineAAAA1')]);
    expect(page).toContain('data-wall-home=""');
    expect(page).toContain('<span>CLOSE</span>');
    expect(page).toMatch(/data-note-undo=""><svg[^]*?<b>UNDO<\/b><small>the last line<\/small>/);
    expect(page).toMatch(/data-note-clear=""><svg[^]*?<b>CLEAR<\/b><small>undo for 10 seconds<\/small>/);
    for (const ink of NOTE_INKS) expect(page).toContain(`<b>${ink.label}</b>`);
    expect([...page.matchAll(/data-note-pen="(\w+)"/g)].map((m) => m[1])).toEqual(['black', 'blue', 'red', 'green', 'gold', 'erase']);
    expect([...page.matchAll(/data-note-width="(\d)"[^>]*>[^]*?<b>(\w+)<\/b>/g)].map((m) => m[2])).toEqual(['Fine', 'Medium', 'Bold']);
    // Blue and medium in hand: pressed, a tick, and the words "in hand", never colour alone.
    expect(page).toMatch(/data-note-pen="blue" aria-pressed="true"[^]*?<b>Blue<\/b><small>in hand<\/small>[^]*?wall-note-mark-tick/);
    expect([...page.matchAll(/aria-pressed="true"/g)]).toHaveLength(2);
    expect(page).toContain('<b>Eraser</b><small>rubs out ink</small>');
    expect(page).not.toContain('A clean sheet.');
  });

  test('an empty board says so and invites a line; Undo and Clear say there is nothing to take', () => {
    const page = html([]);
    expect(page).toContain('A clean sheet.');
    expect(page).toContain('Write with a finger. It stays until someone clears it.');
    expect(page).toMatch(/data-note-undo="" disabled=""[^]*?nothing to undo/);
    expect(page).toMatch(/data-note-clear="" disabled=""[^]*?nothing to clear/);
  });

  test('after a clear: Undo with its seconds in words, and the way back from a phone', () => {
    const page = html([line('lineAAAA1')], true);
    expect(page).toContain('The note was cleared.');
    expect(page).toMatch(/Undo for (10|9) more seconds\./);
    expect(page).toContain('After that, a parent can bring it back from a phone today.');
    expect(page).toContain('data-note-unclear=""');
    expect(page).toMatch(/data-note-undo=""[^]*?bring the note back/);
    expect(undoLeftWords(1_000, 0)).toBe('Undo for 1 more second.');
    expect(undoLeftWords(0, 5)).toBe('Undo for 0 more seconds.');
  });

  test('the writing surface is HTML; the canvas only shows; no handler hands an event or a ref to a state updater', () => {
    const board = source('client/src/wall/note/WallNote.tsx');
    expect(board).toMatch(/<div\s+className="wall-note-pad"\s+data-note-pad=""\s+onPointerDown=\{down\}/);
    expect(board).not.toMatch(/<(svg|canvas)[^>]*onPointer/);
    // A state setter is only ever handed a value, never an updater function (timers' callbacks are not setters).
    expect(board).not.toMatch(/\bset(?!Timeout|Interval)[A-Z]\w*\(\s*\(/);
    expect(board).toMatch(/\bsetFingerDown\(true\)/);
    expect(source('client/src/wall/note/pad.ts')).not.toMatch(/Event\b|\.current\b/);
    const css = source('client/src/wall/note/wall-note.css');
    expect(css).toMatch(/\.wall-note-ink \{[^}]*pointer-events: none;/);
    expect(css).toMatch(/\.wall-note-pad \{[^}]*touch-action: none;/);
    // The Clear's Undo card lies over the sheet's lower part for its 10 s: a finger starting a line there reaches the
    // sheet (the line ends the offer), and only its Undo button takes a tap.
    expect(css).toMatch(/\.wall-note-cleared \{[^}]*pointer-events: none;/);
    expect(css).toMatch(/\.wall-note-unclear \{[^}]*pointer-events: auto;/);
    expect(css).not.toMatch(/:hover|:active/);
  });

  test('the stage is filled to the pixel, the sheet lies inside the paper, and every control lies outside the sheet', () => {
    const css = source('client/src/wall/note/wall-note.css');
    const rule = (selector: string) => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`))![1]!;
    const px = (text: string, prop: string) => Number(text.match(new RegExp(`(?:^|[;\\s])${prop}:\\s*(-?\\d+(?:\\.\\d+)?)px`))![1]);
    const bar = rule('.wall-note-bar');
    const body = rule('.wall-note-body');
    expect(px(bar, 'height')).toBe(104);
    expect(bar).toContain('margin: 26px 44px 0;');
    expect(body).toContain('margin: 30px 44px 40px;');
    expect(body).toContain('grid-template-columns: 1376px 424px;');
    expect(26 + 104 + 30 + px(body, 'height') + 40).toBe(1080);
    expect(44 + 1376 + px(body, 'gap') + 424 + 44).toBe(1920);
    const pad = rule('.wall-note-pad');
    expect([px(pad, 'width'), px(pad, 'height')]).toEqual([NOTE_SHEET.width, NOTE_SHEET.height]);
    // Inside the paper's 12 px keyline on every side.
    expect(px(pad, 'left')).toBeGreaterThanOrEqual(12);
    expect(px(pad, 'left') + px(pad, 'width')).toBeLessThanOrEqual(1376 - 12);
    expect(px(pad, 'top') + px(pad, 'height')).toBeLessThanOrEqual(px(body, 'height') - 12);
    // Every control is at least 64 by 64 px.
    expect(px(rule('.wall-note-act'), 'min-height')).toBeGreaterThanOrEqual(64);
    expect(px(rule('.wall-note-act'), 'min-width')).toBeGreaterThanOrEqual(64);
    expect(px(rule('.wall-note-pen'), 'min-height')).toBeGreaterThanOrEqual(64);
    expect(px(rule('.wall-note-width'), 'min-height')).toBeGreaterThanOrEqual(64);
    expect((424 - 2 * 24 - 2 * 12) / 3).toBeGreaterThanOrEqual(64);
    expect(px(rule('.wall-note-unclear'), 'min-height')).toBeGreaterThanOrEqual(64);
    expect(source('client/src/wall/wall-views.css')).toMatch(/\.wall-home-btn \{[^}]*min-width: 232px/);
    // The pens' panel holds its five pens, three widths, the eraser and the saving line inside 880 px.
    const panel = 22 * 2 + 25 * 2 + (5 * 76 + 4 * 10) + 100 + (86 + 6) + 70 + 10 * 5;
    expect(panel).toBeLessThanOrEqual(px(body, 'height'));
  });

  test('the sheet the wall writes on is the sheet the slip shows in proportion', () => {
    const css = source('client/src/wall/note/wall-note.css');
    const slip = css.match(/\.wall-note-slip-sheet \{([^}]*)\}/)![1]!;
    const w = Number(slip.match(/width: (\d+)px/)![1]);
    const h = Number(slip.match(/height: (\d+)px/)![1]);
    expect(Math.abs(w / h - NOTE_SHEET.width / NOTE_SHEET.height)).toBeLessThan(0.01);
    expect(w).toBeLessThanOrEqual(WALL_PLACES.note.width - 28);
    // Its pin, label, sheet, foot and padding stay inside the place's 270 px.
    expect(30 + 24 + 10 + h + 28 + 12).toBeLessThanOrEqual(WALL_PLACES.note.height);
  });
});

describe('the note small on the home board (ISC-52, ISC-56)', () => {
  const slip = (raw: OwleryNote | null) => {
    const r = rig(() => new Promise(() => {}));
    return renderToStaticMarkup(createElement(NoteSlip, { note: raw, onOpen: () => {}, board: r.board }));
  };

  test('with no note it says so in words and invites one; it is never an empty box', () => {
    for (const raw of [null, note([], 3)]) {
      const page = slip(raw);
      expect(page).toContain('<b>No note yet</b>');
      expect(page).toContain('Leave a note');
      expect(page).toContain('data-note="none"');
      expect(page).not.toContain('<canvas');
    }
  });

  test('with a note it shows the note itself, and the whole slip is one control that opens the board', () => {
    const page = slip(note([line('lineAAAA1')], 3));
    expect(page).toMatch(/^<button type="button" class="wall-note-slip" data-note-open="" data-note="written"/);
    expect(page).toContain('<canvas class="wall-note-slip-ink" aria-hidden="true">');
    expect(page).toContain('Tap to read');
    expect(page).not.toContain('<img');
    expect(page.match(/<button/g)).toHaveLength(1);
    expect(WALL_PLACES.note.width).toBeGreaterThanOrEqual(64);
    expect(WALL_PLACES.note.height).toBeGreaterThanOrEqual(64);
  });
});

describe('a parent\'s phone: the last cleared note, for a day (ISC-55)', () => {
  test('the section is a parent\'s page section that reads the note first', () => {
    const page = renderToStaticMarkup(createElement(NoteSection, { me: { id: 'u-sam', role: 'admin' } as never, go: () => {} }));
    expect(page).toContain('<h1>The note</h1>');
    expect(page).toContain('Reading the note.');
  });

  test('when a note was cleared and until when it can come back, in the house\'s words', () => {
    const now = new Date('2026-11-22T15:00:00.000Z'); // 9:00 AM in the house
    expect(whenWords('2026-11-22T15:14:00.000Z', now)).toBe('9:14 AM');
    expect(whenWords('2026-11-23T15:14:00.000Z', now)).toBe('9:14 AM tomorrow');
  });

  test('its Back goes to the hub sections.ts names', async () => {
    const { HUB } = await import('../client/src/screens/wall-settings/NoteSection.tsx');
    const { WALL_SETTINGS_PATH } = await import('../client/src/screens/wall-settings/sections.ts');
    expect(HUB).toBe(WALL_SETTINGS_PATH);
  });

  test('its routes are a parent\'s and named once', () => {
    const section = source('client/src/screens/wall-settings/NoteSection.tsx');
    expect(section).toContain("const ROUTE = '/api/m/owlery/note';");
    expect(section).toContain('`${ROUTE}/restore`');
    expect(server.NOTE_ROUTES.map((route) => `${route.method} ${route.path} ${route.admin}`)).toEqual(['GET /note true', 'POST /note/restore true']);
  });

  test('whenWords uses calendar day shift across DST fall-back and spring-forward transitions', () => {
    // Fall back day (Nov 1, 2026 in America/Chicago): 12:30 AM CDT -> 25h day, +86_400_000 ms is still Nov 1 CST.
    const fallBack = new Date('2026-11-01T05:30:00.000Z');
    expect(whenWords('2026-11-02T15:00:00.000Z', fallBack)).toBe('9:00 AM tomorrow');
    // Spring forward day (Mar 14, 2027 in America/Chicago): 23h day.
    const springForward = new Date('2027-03-14T06:30:00.000Z');
    expect(whenWords('2027-03-15T14:00:00.000Z', springForward)).toBe('9:00 AM tomorrow');
  });

  test('NoteSection disables Bring it back once the restore window has expired', async () => {
    const realFetch = globalThis.fetch;
    const dom = installTinyDom({ location: { search: '', pathname: '/wall-settings/note', href: 'http://burrow.local/wall-settings/note', hash: '' } });
    freshDocument();
    openAs(STAMP.parent);
    const clearedAt = '2026-11-22T15:00:00.000Z';
    const until = '2026-11-23T15:00:00.000Z';
    setSystemTime(new Date('2026-11-23T15:00:05.000Z'));
    globalThis.fetch = (async () => json({
      note: null,
      cleared: { sheet: 'nsh-1', cleared_at: clearedAt, until, ink: { strokes: [line('lineAAAA1')] } },
    })) as unknown as typeof fetch;
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react');
    const root = createRoot(dom.container as unknown as HTMLElement);
    try {
      await act(async () => { root.render(createElement(NoteSection, { me: { id: 'u-sam', role: 'admin' } as never, go: () => {} })); });
      await act(async () => { await Bun.sleep(5); });
      const btn = dom.container.querySelector('[data-note-restore]')!;
      const props = Object.entries(btn).find(([k]) => k.startsWith('__reactProps$'))![1] as { disabled?: boolean };
      expect(props.disabled).toBe(true);
      expect(dom.container.textContent).toContain('no longer be brought back');
    } finally {
      await act(async () => { root.unmount(); });
      setSystemTime();
      globalThis.fetch = realFetch;
      dom.restore();
      freshDocument();
    }
  });

  test('WallNote pointer-up passes lift coordinates so a quick flick without pointermove records two points', async () => {
    const dom = installTinyDom();
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react');
    const root = createRoot(dom.container as unknown as HTMLElement);
    const r = rig(() => new Promise(() => {}));
    const panel = { today: '2026-11-22T15:00:00.000Z', blocks: {} } as never;
    try {
      await act(async () => { root.render(createElement(WallNote, { panel, reload: async () => {}, onHome: () => {}, board: r.board })); });
      const padEl = dom.container.querySelector('[data-note-pad]')! as unknown as {
        getBoundingClientRect?: () => DOMRect;
        hasPointerCapture?: (id: number) => boolean;
        setPointerCapture?: (id: number) => void;
        releasePointerCapture?: (id: number) => void;
      };
      padEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1296, height: 792 } as DOMRect);
      padEl.hasPointerCapture = () => false;
      padEl.setPointerCapture = () => {};
      padEl.releasePointerCapture = () => {};
      const props = Object.entries(padEl).find(([k]) => k.startsWith('__reactProps$'))![1] as unknown as {
        onPointerDown: (e: unknown) => void;
        onPointerUp: (e: unknown) => void;
      };
      await act(async () => {
        props.onPointerDown({ pointerType: 'touch', button: 0, pointerId: 1, clientX: 129.6, clientY: 79.2, currentTarget: padEl, preventDefault: () => {} });
        props.onPointerUp({ type: 'pointerup', pointerId: 1, clientX: 388.8, clientY: 158.4, currentTarget: padEl });
      });
      expect(r.board.state().strokes).toHaveLength(1);
      expect(r.board.state().strokes[0]!.p).toEqual([[100, 100], [300, 200]]);
    } finally {
      await act(async () => { root.unmount(); });
      dom.restore();
    }
  });
});
