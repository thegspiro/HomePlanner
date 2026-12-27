/**
 * What the kitchen wall shows as today's is today's (run ISA
 * burrow-wall-command-center: ISC-178, ISC-179, and ISC-26 for the pre-read's
 * finding 6). Pure rules and markup through the real
 * components; how the cards look is checked in a real browser.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarDayView, CalendarEvent, DevotionsPanelBlock, GroceryPanelState } from '../client/src/api.ts';
import { houseListBlocks, WallPost, type WallGroceryRead } from '../client/src/wall/views/WallDay.tsx';
import { WallFit } from '../client/src/wall/views/WallFit.tsx';
import { VerseCard } from '../client/src/wall/home/VerseCard.tsx';
import { houseLostLine, LOST_AFTER_MS } from '../client/src/wall/home/header.ts';
import { WallHeader } from '../client/src/wall/home/WallHeader.tsx';
import { createPanelReader, todaysPanel } from '../client/src/wall/home/reader.ts';
import { HomeBoard } from '../client/src/wall/home/HomeBoard.tsx';
import type { WallPanel } from '../client/src/wall/contract.ts';
import { WallViewHost } from '../client/src/wall/views/WallViewHost.tsx';
import { wallDayMonth } from '../client/src/wall/views/WallDayDoor.tsx';

function timed(id: string, day: string, startIso: string, endIso: string, title: string, label: string): CalendarEvent {
  return {
    id: `work:${id}`, feed: 'work', title, location: null, all_day: false,
    start: startIso, end: endIso, start_date: null, end_date: null,
    days: [day], start_label: label, end_label: null,
  };
}
function calendarFor(day: string, events: CalendarEvent[]): CalendarDayView {
  return {
    date: day, events, stale: false, synced_at: `${day}T15:00:00Z`,
    pill: { kind: 'busy', label: 'Dad', until: null, until_label: null, text: 'Dad is busy' },
    feeds: [{ id: 'work', label: 'Dad · work', person: null, kind: 'work', color: null, people: [], state: 'connected', account_email: null, last_synced_at: `${day}T15:00:00Z`, last_error: null, stale: false }],
  };
}

describe('another day', () => {
  // Saturday's panel, read at 10:00 AM in the house; the wall then loses the
  // house and every read fails until Sunday morning.
  const SATURDAY_PANEL = {
    today: '2026-11-21T16:00:00.000Z',
    season: { name: 'base' },
    blocks: {
      calendar: calendarFor('2026-11-21', [timed('soccer', '2026-11-21', '2026-11-21T17:00:00Z', '2026-11-21T19:00:00Z', 'Soccer games', '11:00 AM')]),
      tasks: {
        day: '2026-11-21',
        current_part: 'morning',
        lists: [
          { id: 'u-nora', name: 'Nora', glyph: '🦊', items: [{ id: 't1', name: 'Feed the dogs', picture: '🐕', part: 'morning', done: true, flame: false, your_turn: false } as never] },
        ],
      },
      devotions: { plan: 'Gospel of John', day: 3, of: 21, display: 'Acts 16', question: 'Who came by night?', faces: [{ id: 'u-nora', name: 'Nora', glyph: '🦊', read: true }], paused: false },
      scriptorium: { people: [], verse: { reference: 'John 3:16', text: 'For God so loved the world.' } },
      grocery: { needs: 2 },
      pensieve: {
        status: 'ok', asOf: '2026-11-21T09:40:00Z',
        slides: [{ year: 2018, ago: 'eight years ago', people: [], place: null, src: '/api/panel/m/pensieve/asset/11111111-2222-3333-4444-555555555555/preview' }],
      },
    },
  } as unknown as WallPanel;
  const SUNDAY = new Date('2026-11-22T15:00:00Z'); // 9:00 AM Sunday in the house
  // Saturday's photo is November 21's "On this day": on Sunday it is not today's either.
  const YESTERDAY = ['Soccer games', 'Feed the dogs', 'All done!', 'Acts 16', 'Who came by night?', 'has read today', '11111111-2222-3333-4444-555555555555', 'On this day, 2018', 'eight years ago'];
  const home = (panel: WallPanel | null, now: Date) => renderToStaticMarkup(createElement(HomeBoard, {
    panel, now, lost: null,
    music: { busy: false, problem: '', onMedia: () => {} },
    onDoor: () => {}, onRing: () => {}, onMemories: () => {}, pat: null,
  }));

  test('another day: Saturday\'s panel shows none of Saturday as today\'s on the home board', () => {
    const html = home(todaysPanel(SATURDAY_PANEL, SUNDAY), SUNDAY);
    for (const words of YESTERDAY) expect(html, words).not.toContain(words);
    expect(html).toContain('The calendar is not on the wall');
    expect(html).toContain('No task lists are on the wall today');
    expect(html).not.toContain('data-wall-ring');
    // The photo card says it does not hold the day's photos, and opens nothing.
    expect(html).toContain('The family photos are not on the wall');
    expect(html).toContain('data-photo-fallback');
    expect(html).not.toContain('data-photo-open');
    // The week's verse is not a day's, and stays.
    expect(html).toContain('For God so loved the world.');
  });

  test('another day: THE DAY\'s Today page and FAMILY\'s board show none of Saturday', () => {
    const shown = todaysPanel(SATURDAY_PANEL, SUNDAY);
    for (const view of ['day', 'family'] as const) {
      const html = renderToStaticMarkup(createElement(WallViewHost, { view, panel: shown, reload: async () => {}, onHome: () => {}, focusPerson: null }));
      for (const words of YESTERDAY) expect(html, `${view}: ${words}`).not.toContain(words);
    }
    const day = renderToStaticMarkup(createElement(WallViewHost, { view: 'day', panel: shown, reload: async () => {}, onHome: () => {}, focusPerson: null }));
    expect(day).toContain('The calendar is not on the wall today.');
    // Withheld, the photos are said to be not on the wall, as the calendar and the Bread say it; never that there are none.
    expect(day).toContain('The Pensieve is not on the wall today.');
    expect(day).not.toContain('No photos');
    expect(day).not.toContain('<img');
    expect(day).not.toContain('data-photo-open');
    expect(day).toContain('Groceries · 2 needed');
    const family = renderToStaticMarkup(createElement(WallViewHost, { view: 'family', panel: shown, reload: async () => {}, onHome: () => {}, focusPerson: null }));
    expect(family).toContain('No task lists are on the wall today.');
  });

  test('another day: "none today" in the photo pane only from a read of today that has none', () => {
    const none = { ...SATURDAY_PANEL, blocks: { pensieve: { status: 'ok', asOf: '2026-11-21T09:40:00Z', slides: [] } } } as unknown as WallPanel;
    const day = renderToStaticMarkup(createElement(WallViewHost, { view: 'day', panel: none, reload: async () => {}, onHome: () => {}, focusPerson: null }));
    expect(day).toContain('No photos from this day yet.');
    expect(day).not.toContain('The Pensieve is not on the wall today.');
  });

  test('another day: the same house day passes whole, up to 11:59 PM in the house', () => {
    const lateSaturday = new Date('2026-11-22T05:59:00Z');
    expect(todaysPanel(SATURDAY_PANEL, lateSaturday)).toBe(SATURDAY_PANEL);
    expect(todaysPanel(null, SUNDAY)).toBeNull();
    // A panel for the wall's own day brings the photo back as the control that opens the viewer.
    const html = home(todaysPanel(SATURDAY_PANEL, lateSaturday), lateSaturday);
    expect(html).toContain('On this day, 2018');
    expect(html).toContain('data-photo-open');
  });

  test('another day: the month page left on this month moves into the new month at midnight; a month paged to stays put', () => {
    const before = Date.parse('2026-12-01T05:59:40Z'); // 11:59:40 PM, 30 November, in the house
    const after = Date.parse('2026-12-01T06:00:05Z'); // 12:00:05 AM, 1 December
    expect(wallDayMonth(null, before)).toEqual({ year: 2026, month: 10 });
    expect(wallDayMonth(null, after)).toEqual({ year: 2026, month: 11 });
    const january = { year: 2027, month: 0 };
    expect(wallDayMonth(january, after)).toBe(january);
    const november = { year: 2026, month: 10 };
    expect(wallDayMonth(november, after)).toBe(november);
    // The door shows the month that rule names, from its own clock.
    const door = readFileSync(join(import.meta.dir, '../client/src/wall/views/WallDayDoor.tsx'), 'utf8');
    expect(door).toContain('const cursor = wallDayMonth(paged, now);');
  });

  test('another day: the shell hands the home board, every door and the front page the panel through that one rule', () => {
    const page = readFileSync(join(import.meta.dir, '../client/src/wall/WallPage.tsx'), 'utf8');
    expect(page).toContain('const panel = todaysPanel(board?.panel ?? null, now);');
    // Four consumers (run ISA wall-kit A-R2 added The Daily Burrow's mount, calendar H3 the
    // voice add's Undo card), each pinned below.
    expect(page.match(/ panel=\{[^}]*\}/g)).toEqual([' panel={panel}', ' panel={panel}', ' panel={panel}', ' panel={panel}']);
    expect(page).toContain('<HomeBoard\n              panel={panel}');
    expect(page).toContain('<WallViewHost view={view} panel={panel}');
    expect(page).toContain('<FrontPage panel={panel} ');
    expect(page).toContain('<VoiceUndoLayer panel={panel} ');
  });
});

describe('the house list', () => {
  // THE DAY's grocery list has its own read, apart from the panel's; these are
  // the states that read can be in when the pane draws.
  const MILK_AND_EGGS = { needs: 2, items: [{ id: 'g1', name: 'Milk', qty_note: null }, { id: 'g2', name: 'Eggs', qty_note: '1 dozen' }] } as unknown as GroceryPanelState;
  const read = (state: GroceryPanelState | null, problem = ''): WallGroceryRead => ({
    state, problem, draft: '', setDraft: () => {}, busy: false, inputRef: { current: null }, add: async () => {},
  });
  const NOT_YET: WallPanel = { today: '', blocks: {} };
  const pane = (panel: WallPanel, groceries: WallGroceryRead, kiosk: boolean) =>
    renderToStaticMarkup(createElement(WallFit, { label: 'The house list', children: houseListBlocks({ panel, groceries, kiosk }) }));

  test('the house list: before the first panel, the grocery read\'s milk and eggs show, with the add box off the kiosk', () => {
    for (const kiosk of [false, true]) {
      const html = pane(NOT_YET, read(MILK_AND_EGGS), kiosk);
      expect(html, `kiosk ${kiosk}`).toContain('Groceries · 2 needed');
      expect(html, `kiosk ${kiosk}`).toContain('Milk');
      expect(html, `kiosk ${kiosk}`).toContain('1 dozen');
      expect(html, `kiosk ${kiosk}`).not.toContain('Nothing on the house list');
    }
    expect(pane(NOT_YET, read(MILK_AND_EGGS), false)).toContain('name="grocery-item"');
    expect(pane(NOT_YET, read(MILK_AND_EGGS), true)).not.toContain('<input');
  });

  test('the house list: before any read answers it says the list is being looked at, never a count or that nothing is on it', () => {
    for (const kiosk of [false, true]) {
      const html = pane(NOT_YET, read(null), kiosk);
      expect(html, `kiosk ${kiosk}`).toContain('Looking at the grocery list…');
      expect(html, `kiosk ${kiosk}`).not.toContain('needed');
      expect(html, `kiosk ${kiosk}`).not.toContain('Nothing on the house list');
    }
  });

  test('the house list: an empty post and no copywork with a failed grocery read show the failure, not a blank pane', () => {
    const quiet = { today: '', blocks: { owlery: { flights: [], broadcasts: [] }, copywork: { assignments: [] } } } as unknown as WallPanel;
    for (const kiosk of [false, true]) {
      const html = pane(quiet, read(null, 'The grocery list lost the house.'), kiosk);
      expect(html, `kiosk ${kiosk}`).toContain('The grocery list lost the house.');
      expect(html, `kiosk ${kiosk}`).not.toContain('needed');
      expect(html, `kiosk ${kiosk}`).not.toContain('>Letters<');
      expect(html, `kiosk ${kiosk}`).not.toContain('The Quill');
    }
  });

  test('the house list: a read that found nothing needed says so in the list\'s own words', () => {
    const html = pane(NOT_YET, read({ needs: 0, items: [] } as unknown as GroceryPanelState), true);
    expect(html).toContain('Groceries · 0 needed');
    expect(html).toContain('Nothing is needed right now.');
  });
});

describe('a voice letter to everyone', () => {
  // The panel's payload carries no voice (ISC-164, ISC-174), and a letter must
  // hold words, a drawing or a voice (owlery_letters' CHECK), so a broadcast
  // with neither words nor a drawing is one whose content is its voice.
  const letter = (body: string | null) => ({ sender: 'Nora', body_text: body, ink: null, stamps: null, carried_by: 'Juniper', day: '2026-11-22' });
  const post = (body: string | null) => renderToStaticMarkup(createElement(WallPost, { post: { flights: [], broadcasts: [letter(body)] } }));

  test('a voice letter to everyone: the wall says it is a voice letter to hear in the Owlery, and plays nothing', () => {
    const html = post(null);
    expect(html).toContain('from Nora');
    expect(html).toContain('A voice letter: listen to it in the Owlery.');
    expect(html).not.toContain('<audio');
    expect(html).not.toContain('/api/media/');
  });

  test('a voice letter to everyone: a letter with words is drawn as its words, with no voice line', () => {
    const html = post('Pancakes at eight!');
    expect(html).toContain('Pancakes at eight!');
    expect(html).not.toContain('A voice letter');
  });
});

describe('paused', () => {
  test('paused: while the reading plan is paused, Today\'s Bread marks nobody as not having read', () => {
    const bread: DevotionsPanelBlock = {
      plan: 'Acts', day: 16, of: 28, display: 'Acts 16', question: null, paused: true,
      faces: [
        { id: 'u1', name: 'Maya', glyph: '🦊', read: true },
        { id: 'u2', name: 'Leo', glyph: '🐢', read: false },
        { id: 'u3', name: 'Nora', glyph: '🐝', read: false },
      ],
    };
    const html = renderToStaticMarkup(createElement(VerseCard, { verse: { reference: 'John 3:16', text: 'For God so loved the world.' }, bread }));
    expect(html).toContain('Paused');
    expect(html).not.toContain('has not read yet');
    expect(html).not.toContain('data-read="false"');
  });
});

describe('never heard', () => {
  test('never heard: every read failing from page start for six minutes, the header line names no time', async () => {
    const opened = Date.parse('2026-11-21T13:00:00Z'); // 7:00 AM in the house
    let clock = opened;
    const reader = createPanelReader({ load: async () => { throw new Error('offline'); }, apply: () => {}, now: () => clock });
    for (let minute = 1; minute <= 6; minute++) { clock += 60_000; await reader.read(); }
    expect(reader.heardAt()).toBeNull();
    const line = houseLostLine(reader.heardAt(), opened, clock);
    expect(line).not.toMatch(/\d:\d\d/);
    expect(line).toBe('Never heard from the house');
    const html = renderToStaticMarkup(createElement(WallHeader, { now: new Date(clock), lost: line }));
    expect(html).toContain('role="alert"');
    expect(html).not.toContain('last heard');
    // Nothing is said until five minutes from the wall opening.
    expect(houseLostLine(null, opened, opened + LOST_AFTER_MS - 1)).toBeNull();
  });
});
