/**
 * Dinner on the wall and on the parents' phone page (run ISA
 * wall-kit F10, ISC-91 to ISC-93; lane D10): what the home
 * board's Today card, a Week day and the front page draw, that a day with no
 * dinner draws nothing and yesterday's never shows as today's, that the line
 * fits its place, and the parents' Dinner page. Every dish and name is made up.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarDayView, CalendarEvent, CalendarFeed, TasksBoard } from '../client/src/api.ts';
import type { WallPanel } from '../client/src/wall/contract.ts';
import { TodayCard } from '../client/src/wall/home/TodayCard.tsx';
import { todayCard } from '../client/src/wall/home/today.ts';
import { HomeBoard } from '../client/src/wall/home/HomeBoard.tsx';
import { todaysPanel } from '../client/src/wall/home/reader.ts';
import { houseDay } from '../client/src/wall/home/header.ts';
import { WALL_PLACES, wallPlacesOn } from '../client/src/wall/home/places.ts';
import { DinnerLine, READY as LINE_READY } from '../client/src/wall/dinner/DinnerLine.tsx';
import { DayDinner, READY as DAY_READY } from '../client/src/wall/dinner/DayDinner.tsx';
import { DISH_SIZES, dinnerOn } from '../client/src/wall/dinner/dinner.ts';
import { DinnerSectionView, READY as SECTION_READY, type DinnerSectionViewProps } from '../client/src/screens/wall-settings/DinnerSection.tsx';
import { DINNER_HUB, DISH_LETTERS, dayName, dayTile, typedDish, type DinnerPage } from '../client/src/screens/wall-settings/dinner-days.ts';
import { WALL_SETTINGS_PATH, WALL_SETTINGS_SECTIONS, wallSettingsPage } from '../client/src/screens/wall-settings/sections.ts';
import { DISH_MAX } from '../server/modules/grocery/dinner.ts';
import { KIT } from '../client/src/wall/kit/kit.ts';

/** The kit's dinner mark as KitPicture draws it, and a kit that holds no dinner mark. */
const MARK = (src: string, size: number) =>
  `<img class="wall-kit-picture" src="${src}" alt="Dinner: a plate between a fork and a knife" width="${size}" height="${size}" draggable="false"/>`;
const NO_MARK = { ...KIT, mark: KIT.mark.filter(({ key }) => key !== 'dinner') };
/** React's static render hoists a preload of a root-level image ahead of it; the line itself follows. */
const unhoisted = (markup: string) => markup.replace(/^(?:<link rel="preload" as="image" href="[^"]*"\/>)+/, '');

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);

/** 5:18 PM in the house on a made-up Sunday. */
const AT = new Date('2026-11-22T23:18:00Z');
const DAY = '2026-11-22';
const YESTERDAY = '2026-11-21';
const TOMORROW = '2026-11-23';
const DINNERS = [{ day: DAY, dish: 'Chicken tacos' }, { day: TOMORROW, dish: 'Potato soup' }];
/** A made-up note of two lines, as the Owlery's wall block carries it (lane E). */
const MADE_UP_NOTE = {
  ink: { strokes: [{ id: 'lineAAAA1', p: [[10, 10], [200, 120]], c: 'blue', w: 2 }, { id: 'lineBBBB2', p: [[300, 40], [420, 60]], c: 'red', w: 3 }] },
  updated_at: '2026-11-22T22:00:00.000Z',
  rev: 3,
};
/** Made-up task boards for Burrow Koin on the wall (lane G): none, nobody switched on to earn, and four kids earning, one owing. */
const KOIN_GIRLS = ['Cora', 'Dell', 'Etta', 'Faye', 'Gwen', 'Hope'];
const koinBoard = (koin: (index: number) => TasksBoard['lists'][number]['koin']): TasksBoard => ({
  day: DAY, current_part: 'afternoon',
  lists: KOIN_GIRLS.map((name, index) => ({
    id: `u-${name.toLowerCase()}`, name, glyph: 'x', koin: koin(index),
    items: [{ id: `t${index}`, name: 'Sweep', picture: 'broom', part: 'afternoon', day: DAY, done: index % 2 === 0, state: 'to_do', steps: [], note: null, habit: false, flame: false, your_turn: false, repeat: 'every day' } as never],
  })),
});
const KOIN_BOARDS: (TasksBoard | undefined)[] = [
  undefined,
  koinBoard(() => null),
  koinBoard((index) => ({ balance: index === 3 ? -4 : 10 * index, waiting: index % 2, newest: index === 1 ? { seq: 9, kind: 'earn', amount: 3 } : null })),
];
/** A made-up weather reading taken ten minutes before AT, with tomorrow's forecast (lane D3). */
const FRESH_WEATHER = {
  now: { condition: 'rainy', temperature: 48, unit: '°F', observed_at: new Date(AT.getTime() - 600_000).toISOString(), stale: false },
  forecast: [{ day: TOMORROW, condition: 'sunny', high: 60, low: 41 }],
  forecast_at: new Date(AT.getTime() - 600_000).toISOString(),
};

const panelOf = (today: Date, dinner: { day: string; dish: string }[] | undefined) => ({
  today: today.toISOString(),
  blocks: { grocery: dinner ? { needs: 2, dinner } : { needs: 2 } },
} as unknown as WallPanel);
const board = (panel: WallPanel | null) => html(createElement(HomeBoard, {
  panel, now: AT, lost: null, music: { busy: false, problem: '', onMedia: () => {} },
  onDoor: () => {}, onRing: () => {}, pat: null, places: ['dinner'],
}));

describe('ISC-92 shows: today\'s dinner on the Today card, its Week day and the front page', () => {
  test('shows: the lane is on, and the home board gives it its place', () => {
    expect([LINE_READY, DAY_READY, SECTION_READY]).toEqual([true, true, true]);
    expect(wallPlacesOn()).toContain('dinner');
    expect(houseDay(AT)).toBe(DAY);
  });

  test('shows: the Today card\'s foot carries the kit\'s dinner mark, DINNER in words and tonight\'s dish', () => {
    const line = unhoisted(html(createElement(DinnerLine, { dinner: DINNERS, day: DAY })));
    expect(line).toBe(
      `<p class="wall-dinner" data-dinner="${DAY}"><span class="wall-dinner-mark" aria-hidden="true">${MARK('/wall/kit/mark/dinner.svg', 50)}</span>`
      + '<span class="wall-dinner-word">Dinner</span><b class="wall-dinner-dish">Chicken tacos</b></p>',
    );
    // A kit without the dinner mark keeps the box and leaves it empty: never a glyph.
    expect(html(createElement(DinnerLine, { dinner: DINNERS, day: DAY, kit: NO_MARK }))).toBe(
      `<p class="wall-dinner" data-dinner="${DAY}"><span class="wall-dinner-mark" aria-hidden="true"></span>`
      + '<span class="wall-dinner-word">Dinner</span><b class="wall-dinner-dish">Chicken tacos</b></p>',
    );
    const home = board(panelOf(AT, DINNERS));
    expect(home).toContain('<div class="wall-place" data-place="dinner"><p class="wall-dinner"');
    expect(home).toContain('Chicken tacos');
    // Only tonight's: tomorrow's line is the Week page's.
    expect(home).not.toContain('Potato soup');
  });

  test('shows: any day draws its own line, on a card or on the ground, for the Week page and the front page', () => {
    const card = unhoisted(html(createElement(DayDinner, { dinner: DINNERS, day: TOMORROW, on: 'card' })));
    expect(card).toBe(
      `<span class="wall-day-dinner" data-on="card" data-dinner="${TOMORROW}"><span class="wall-day-dinner-mark" aria-hidden="true">${MARK('/wall/kit/mark/dinner.svg', 28)}</span>`
      + '<span class="wall-day-dinner-word">Dinner</span><span class="wall-day-dinner-dish">Potato soup</span></span>',
    );
    const ground = html(createElement(DayDinner, { dinner: DINNERS, day: DAY, on: 'ground' }));
    expect(ground).toContain('data-on="ground"');
    // The jewel ground has its own file.
    expect(ground).toContain(MARK('/wall/kit/mark/dinner.ground.svg', 28));
    expect(html(createElement(DayDinner, { dinner: DINNERS, day: TOMORROW, on: 'card', kit: NO_MARK }))).toContain('<span class="wall-day-dinner-mark" aria-hidden="true"></span>');
    // The front page lays the dish out as its own headline from the same rule.
    expect(dinnerOn(DINNERS, DAY)).toBe('Chicken tacos');
  });
});

describe('ISC-93 no carry over: a day with no dinner says nothing; yesterday\'s is never today\'s', () => {
  test('no carry over: no dinner, another day\'s only, or a blank line draws nothing at all', () => {
    for (const dinner of [undefined, [], [{ day: YESTERDAY, dish: 'Old stew' }], [{ day: DAY, dish: '   ' }]]) {
      expect(html(createElement(DinnerLine, { dinner, day: DAY })), JSON.stringify(dinner)).toBe('');
      expect(html(createElement(DayDinner, { dinner, day: DAY, on: 'card' })), JSON.stringify(dinner)).toBe('');
    }
    expect(dinnerOn(null, DAY)).toBeNull();
    // The lead's call (run ISA Decisions 14:01): a day with no dinner draws no dinner place at all.
    const home = board(panelOf(AT, undefined));
    expect(home).not.toContain('data-place="dinner"');
    expect(home).not.toMatch(/Dinner<\/span>|wall-dinner"/);
    expect(board(panelOf(AT, [{ day: TOMORROW, dish: 'Potato soup' }]))).not.toContain('data-place="dinner"');
  });

  test('no carry over: on an ordinary day (no dinner, no faces) the Today card keeps exactly the live card\'s rows', () => {
    // Events every 30 minutes from noon in the house, some under way or done by 5:18 PM, some to come,
    // with and without an all-day one: from an empty day to one too full for the card.
    const event = (index: number, allDay = false): CalendarEvent => {
      const start = new Date(Date.parse('2026-11-22T18:00:00Z') + index * 30 * 60_000);
      return {
        id: `family:e${index}${allDay ? 'a' : ''}`, feed: 'family', title: `Made-up event ${index}`, location: null,
        all_day: allDay, start: allDay ? null : start.toISOString(), end: allDay ? null : new Date(start.getTime() + 25 * 60_000).toISOString(),
        start_date: allDay ? DAY : null, end_date: allDay ? TOMORROW : null, days: [DAY],
        start_label: allDay ? null : `${start.getUTCHours() - 6}:${String(start.getUTCMinutes()).padStart(2, '0')}`, end_label: null,
      };
    };
    const feed: CalendarFeed = {
      id: 'family', label: 'Family', person: null, kind: 'house', color: null, people: [], state: 'connected', account_email: null,
      last_synced_at: '2026-11-22T23:10:00Z', last_error: null, stale: false,
    };
    const today = (html: string) => html.match(/<section[^>]*data-wall-card="today"[\s\S]*?<\/section>/)?.[0] ?? '';
    const rowsOf = (html: string) => [...html.matchAll(/data-today-row="(\w+)"/g)].map((match) => match[1]);
    let compared = 0;
    for (let count = 0; count <= 14; count += 1) {
      for (const withAllDay of [false, true]) {
        const events = [...(withAllDay ? [event(99, true)] : []), ...Array.from({ length: count }, (_, index) => event(index))];
        const calendar: CalendarDayView = {
          date: DAY, events, stale: false, feeds: [feed], synced_at: feed.last_synced_at,
          pill: { kind: 'unknown', label: 'Dad', until: null, until_label: null, text: 'Not sure about Dad' },
        };
        // The live card: its planner called as the live card calls it, drawn with no place on it.
        const live = todayCard(calendar, AT);
        const liveCard = html(createElement(TodayCard, { calendar, now: AT, places: [] }));
        for (const grocery of [{ needs: 2 }, { needs: 2, dinner: [{ day: TOMORROW, dish: 'Potato soup' }] }, { needs: 2, dinner: [{ day: YESTERDAY, dish: 'Old stew' }] }]) {
          // D3's weather is joined too: with it dormant (no Map block) and with a current reading, whose
          // place is the header's, the Today card is the live card's.
          for (const map of [undefined, { devices: [], rooms: [], floors: [], weather: FRESH_WEATHER }]) {
            // D4's countdowns are joined too: with none to come and with one, whose place is the Tasks
            // card's foot, the Today card is the live card's.
            for (const countdowns of [undefined, [{ id: 'c1', label: 'Made-up trip', date: TOMORROW, days_left: 1, words: 'Tomorrow', auto: false }]]) {
              // E's note is joined too: no Owlery block, no note, and a note, whose place is pinned on the
              // stage beside the photo, never in the Today card; the Today card is the live card's.
              for (const owlery of [undefined, { flights: [], broadcasts: [], note: null }, { flights: [], broadcasts: [], note: MADE_UP_NOTE }]) {
              // Lane H (adding an event at the wall) is joined too: dormant with no wall key (no `adds`), and with
              // the wall's key set, `adds` on the block and every other event one the wall added (`added_by`);
              // its place is THE DAY's bar, never the Today card, so the Today card is the live card's.
              for (const wall of [false, true]) {
              // Burrow Koin on the wall is joined too: no Tasks block, a board where nobody is switched on to earn,
              // and one where every girl earns, one of them owing; its places are the Tasks card's, under each
              // girl's name, never the Today card's, so the Today card is the live card's.
              for (const tasks of KOIN_BOARDS) {
                const wallCalendar = wall
                  ? { ...calendar, events: calendar.events.map((one, index) => (index % 2 ? { ...one, added_by: { name: 'Made-up adder' } } : one)), adds: { allowed: true, left_this_hour: 10, not_sure: 0, why_not: null } }
                  : calendar;
                const panel = { today: AT.toISOString(), blocks: { calendar: { ...wallCalendar, ...(countdowns ? { countdowns } : {}) }, grocery, ...(map ? { map } : {}), ...(owlery ? { owlery } : {}), ...(tasks ? { tasks } : {}) } } as unknown as WallPanel;
                // The board as built: every joined lane on, dinner's among them, and no dinner tonight.
                const built = html(createElement(HomeBoard, {
                  panel, now: AT, lost: null, music: { busy: false, problem: '', onMedia: () => {} }, onDoor: () => {}, onRing: () => {}, pat: null,
                }));
                const earning = Boolean(tasks?.lists.some((list) => list.koin));
                const label = `${count} events${withAllDay ? ' and an all-day one' : ''}, ${JSON.stringify(grocery)}${map ? ', with the weather' : ''}${countdowns ? ', with a countdown' : ''}${owlery?.note ? ', with a note' : owlery ? ', with no note' : ''}${wall ? ', with the wall adding' : ''}${tasks ? (earning ? ', with the girls earning Koin' : ', with nobody earning Koin') : ''}`;
                expect(built.match(/data-place="koin"/g)?.length ?? 0, label).toBe(earning ? tasks!.lists.length : 0);
                expect(built.includes('data-place="weather"'), label).toBe(map !== undefined);
                expect(built.includes('data-place="countdown"'), label).toBe(countdowns !== undefined);
                expect(built.includes('data-place="note"'), label).toBe(true);
                expect(built.includes('data-note="written"'), label).toBe(Boolean(owlery?.note));
                expect(today(built), label).toBe(liveCard);
                expect(rowsOf(today(built)), label).toEqual(live.rows.map((row) => row.kind));
                expect(today(built).includes('data-today-more'), label).toBe(live.more !== null);
                expect(built.includes('Made-up adder'), label).toBe(false);
                compared += 1;
              }
              }
              }
            }
          }
        }
      }
    }
    // Audit the audit: every case ran, and the full days really did leave rows off the card.
    expect(compared).toBe(15 * 2 * 3 * 2 * 2 * 3 * 2 * KOIN_BOARDS.length);
    expect(KOIN_BOARDS.length).toBe(3);
    expect(todayCard({ date: DAY, events: Array.from({ length: 14 }, (_, index) => event(index)), stale: false, feeds: [feed], synced_at: null, pill: { kind: 'unknown', label: 'Dad', until: null, until_label: null, text: '' } }, AT).hidden).toBeGreaterThan(0);
  // Tens of thousands of comparisons: a slow machine needs more than the default five seconds.
  }, 30_000);

  test('no carry over: a panel held from yesterday, after the wall lost the house overnight, shows no dinner', () => {
    // The house built it last night, when last night's dinner was "today's".
    const lastNight = new Date('2026-11-22T03:00:00Z');
    expect(houseDay(lastNight)).toBe(YESTERDAY);
    const held = panelOf(lastNight, [{ day: YESTERDAY, dish: 'Old stew' }, { day: DAY, dish: 'Chicken tacos' }]);
    const shown = todaysPanel(held, AT);
    expect(shown?.blocks.grocery).toEqual({ needs: 2 });
    const home = board(shown);
    expect(home).not.toContain('Old stew');
    expect(home).not.toContain('Chicken tacos');
    // Even handed the raw block, the line looks only for the header's day.
    expect(html(createElement(DinnerLine, { dinner: [{ day: YESTERDAY, dish: 'Old stew' }], day: DAY }))).toBe('');
  });
});

describe('the dinner line keeps the wall\'s rules and fits its place', () => {
  const wallCss = source('client/src/wall/dinner/wall-dinner.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const phoneCss = source('client/src/screens/wall-settings/dinner-section.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (css: string, selector: string) => {
    const match = css.match(new RegExp(`(?:^|\\})\\s*${selector.replace(/[.[\]"=]/g, (c) => `\\${c}`)}\\s*\\{([^}]*)\\}`));
    expect(match, selector).not.toBeNull();
    return match![1]!;
  };
  const px = (body: string, property: string) => {
    const value = body.match(new RegExp(`(?:^|[;\\s])${property}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`));
    expect(value, property).not.toBeNull();
    return Number(value![1]);
  };

  test('fits: one line inside the 636 by 66 place, with room left for the dish after the mark and the word', () => {
    const place = WALL_PLACES.dinner;
    const placeCss = source('client/src/wall/wall-places.css');
    const padTop = Number(placeCss.match(/data-place="dinner"\][^}]*padding-top:\s*(\d+)px/)![1]);
    const line = rule(wallCss, '.wall-dinner');
    expect(px(line, 'height')).toBe(place.height - padTop);
    expect(line).toMatch(/overflow:\s*clip/);
    expect(line).toMatch(/width:\s*100%/);
    const mark = rule(wallCss, '.wall-dinner-mark');
    expect(px(mark, 'height')).toBeLessThanOrEqual(px(line, 'height'));
    const word = rule(wallCss, '.wall-dinner-word');
    const wordSize = px(word, 'font-size');
    const spacing = Number(word.match(/letter-spacing:\s*\.?(\d*\.?\d+)em/)![0].match(/[\d.]+/)![0]);
    // A capital at most 0.8 em wide in the wall's serif, plus its spacing, for each of the six letters.
    const wordWidth = 'DINNER'.length * wordSize * (0.8 + spacing);
    const gap = px(line, 'gap');
    const room = place.width - px(mark, 'width') - gap - wordWidth - gap;
    expect(room).toBeGreaterThanOrEqual(300);
    const dish = rule(wallCss, '.wall-dinner-dish');
    expect(px(dish, 'font-size')).toBe(DISH_SIZES[0]);
    expect(Math.min(...DISH_SIZES)).toBeGreaterThanOrEqual(24);
    // The tallest step's line box sits inside the line.
    expect(DISH_SIZES[0] * Number(dish.match(/line-height:\s*([\d.]+)/)![1])).toBeLessThanOrEqual(px(line, 'height'));
    expect(dish).toMatch(/white-space:\s*nowrap/);
    expect(dish).toMatch(/text-overflow:\s*ellipsis/);
    expect(dish).toMatch(/overflow:\s*clip/);
    // A dish still too long at the smallest step takes two lines, as the approved mockup sets its longest
    // dish (beats-1-home.html, fitTitle): never one line cut short. Two lines sit inside the line's height.
    const twoLines = rule(wallCss, '.wall-dinner-dish[data-lines="2"]');
    expect(twoLines).toMatch(/white-space:\s*normal/);
    expect(twoLines).toMatch(/-webkit-line-clamp:\s*2/);
    // A dish with no spaces breaks inside its word on the two lines, never cut at the side (#39); so does a recent-dish chip.
    expect(twoLines).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule(phoneCss, '.dinner-chip')).toMatch(/overflow-wrap:\s*anywhere/);
    expect(2 * Math.min(...DISH_SIZES) * Number(twoLines.match(/line-height:\s*([\d.]+)/)![1])).toBeLessThanOrEqual(px(line, 'height'));
    // DinnerLine marks the dish for two lines only after every step has been tried, and clears the mark on a new dish.
    const fitSource = source('client/src/wall/dinner/DinnerLine.tsx');
    expect(fitSource).toMatch(/removeAttribute\('data-lines'\);\s*for \(const size of DISH_SIZES\)[\s\S]*?\}\s*element\.setAttribute\('data-lines', '2'\);/);
    expect(rule(wallCss, '.wall-day-dinner')).toMatch(/overflow:\s*clip/);
    expect(rule(wallCss, '.wall-day-dinner-dish')).toMatch(/text-overflow:\s*ellipsis/);
  });

  test('tokens only, nothing transitions, no text under 20 px, no picture, no emoji, no hover', () => {
    const files = [
      'client/src/wall/dinner/DinnerLine.tsx', 'client/src/wall/dinner/DayDinner.tsx', 'client/src/wall/dinner/dinner.ts',
      'client/src/screens/wall-settings/DinnerSection.tsx', 'client/src/screens/wall-settings/dinner-days.ts',
    ];
    for (const css of [wallCss, phoneCss]) {
      expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(\s*[\d.]|\b(white|black)\b(?!-)/i);
      expect(css).not.toMatch(/transition|:hover|animation/i);
      const sizes = [...css.matchAll(/font-size\s*:\s*(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
      expect(sizes.length).toBeGreaterThan(3);
      expect(sizes.filter((size) => size < 20)).toEqual([]);
    }
    for (const file of files) {
      const text = source(file);
      expect(text, file).not.toMatch(/<img\b/);
      expect(text, file).not.toMatch(/[\p{Extended_Pictographic}\u{FE0F}]/u);
      // The privacy guard fails an eager build on these letters and words.
      expect(text, file).not.toMatch(/pms|\bcycle\b|period/i);
    }
  });

  test('every control on the parents\' page is at least 64 px', () => {
    for (const selector of ['.dinner-back', '.dinner-chip']) {
      const body = rule(phoneCss, selector);
      expect(px(body, 'min-height'), selector).toBeGreaterThanOrEqual(64);
    }
    expect(px(rule(phoneCss, '.dinner-open'), 'min-height')).toBeGreaterThanOrEqual(64);
    expect(px(rule(phoneCss, '.dinner-field input'), 'min-height')).toBeGreaterThanOrEqual(64);
  });
});

describe('ISC-91: the parents\' Dinner page on a signed-in phone', () => {
  const PAGE: DinnerPage = {
    today: DAY,
    days: ([
      { day: DAY, dish: 'Chicken tacos', via: 'phone' },
      { day: TOMORROW, dish: null, via: null },
      { day: '2026-11-26', dish: 'Thanksgiving dinner', via: 'voice' },
      ...['2026-11-24', '2026-11-25', '2026-11-27', '2026-11-28', '2026-11-29'].map((day) => ({ day, dish: null, via: null })),
    ] as DinnerPage['days']).sort((a, b) => a.day.localeCompare(b.day)),
    recent: ['Spaghetti', 'Pizza'],
  };
  const view = (over: Partial<DinnerSectionViewProps> = {}) => html(createElement(DinnerSectionView, {
    page: PAGE, problem: '', editing: null, draft: '', busy: false,
    onOpen: () => {}, onDraft: () => {}, onSave: () => {}, onClear: () => {}, onCancel: () => {}, onBack: () => {}, ...over,
  }));

  test('set: the page is a parent\'s, at /wall-settings/dinner, and listed on the hub', () => {
    expect(WALL_SETTINGS_SECTIONS.find(({ id }) => id === 'dinner')?.ready).toBe(true);
    expect(wallSettingsPage('/wall-settings/dinner', 'admin')).toBe('dinner');
    expect(wallSettingsPage('/wall-settings', 'admin')).toBe('hub');
    for (const role of ['member', 'guest'] as const) expect(wallSettingsPage('/wall-settings/dinner', role)).toBeNull();
    // Two numbers the page keeps beside their homes, held to them.
    expect(DINNER_HUB).toBe(WALL_SETTINGS_PATH);
    expect(DISH_LETTERS).toBe(DISH_MAX);
  });

  test('set: eight days, tonight marked in words, nothing yet in words, a line said to Pat says so', () => {
    const page = view();
    expect(page.match(/data-dinner-day=/g)).toHaveLength(8);
    expect(page).toContain('<span class="dinner-tonight">Tonight</span><b>Chicken tacos</b>');
    expect(page.match(/Nothing yet/g)).toHaveLength(6);
    expect(page).toContain('<b>Thanksgiving dinner</b><span class="dinner-pat"><i aria-hidden="true"></i>said to Pat</span>');
    expect(page).toContain('aria-label="Tonight: Chicken tacos. Change it"');
    expect(page).toContain('aria-label="Monday 23: nothing yet. Change it"');
    expect(page).not.toContain('<input');
  });

  test('set: an open day takes a typed line or one had before, and Done waits for words', () => {
    const empty = view({ editing: TOMORROW, draft: '  ' });
    expect(empty).toContain('Dinner for Monday 23');
    expect(empty).toContain('maxLength="60"');
    expect(empty).toContain('<button type="button" class="dinner-chip">Spaghetti</button>');
    expect(empty).toMatch(/<button type="submit" class="dinner-chip dinner-done" disabled="">Done<\/button>/);
    expect(empty).not.toContain('>Clear<');
    const set = view({ editing: DAY, draft: 'Chicken tacos' });
    expect(set).toContain('Dinner tonight');
    expect(set).toContain('>Clear<');
    expect(set).toMatch(/<button type="submit" class="dinner-chip dinner-done">Done<\/button>/);
    expect(view({ editing: DAY, draft: 'Tacos', busy: true })).toContain('Saving…');
  });

  test('set: a refusal reads in words; before the first answer the page says it is reading', () => {
    expect(view({ problem: 'that day has gone by' })).toContain('<p class="dinner-problem" role="alert">that day has gone by</p>');
    expect(view({ page: null })).toContain('Reading the days ahead…');
    expect(view({ page: null, problem: 'The Burrow did not answer. Try again.' })).not.toContain('Reading');
  });

  test('set: the small rules the page reads days and lines by', () => {
    expect(dayTile('2026-11-26')).toEqual({ weekday: 'Thu', date: 26, long: 'Thursday' });
    expect(dayName(DAY, DAY)).toBe('Tonight');
    expect(dayName('2026-11-24', DAY)).toBe('Tuesday 24');
    expect(typedDish('  Breakfast   for dinner ')).toBe('Breakfast for dinner');
  });
});
