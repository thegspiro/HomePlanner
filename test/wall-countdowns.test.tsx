/**
 * The countdown on the home board (run ISA wall-kit F4,
 * ISC-37, ISC-38, ISC-106, ISC-133; approved mockup beats-1-home.html):
 * client/src/wall/countdowns/. The nearest countdown with its name and the
 * time left in words, turning through the others; none the day after its
 * date; none from a panel held from another house day; its content fits the
 * place the foundation cut. Made-up countdowns only.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarCountdown } from '../client/src/api.ts';
import { CountdownLine, CountdownView, READY } from '../client/src/wall/countdowns/CountdownLine.tsx';
import { comingCountdowns, LINE_PX, MAX_DOTS, NAME_SIZES, NAME_TWO_LINES_PX, ofWords, shownIndex, turn, TURN_EVERY_MS } from '../client/src/wall/countdowns/countdowns.ts';
import type { WallPanel } from '../client/src/wall/contract.ts';
import { todaysPanel } from '../client/src/wall/home/reader.ts';
import { WALL_PLACES, wallPlacesOn } from '../client/src/wall/home/places.ts';
import { KIT } from '../client/src/wall/kit/kit.ts';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const CSS = source('client/src/wall/countdowns/wall-countdowns.css');

/** 5:18 PM at the house on 2026-11-22. */
const AT = new Date('2026-11-22T23:18:00Z');
const cd = (id: string, label: string, date: string, days: number, words: string, auto = false): CalendarCountdown =>
  ({ id, label, date, days_left: days, words, auto });
const LIST = [
  cd('c1', 'Lake trip', '2026-11-22', 0, 'Today!'),
  cd('birthday:u-dell:2026-11-23', "Dell's birthday", '2026-11-23', 1, 'Tomorrow', true),
  cd('christmas:2026-12-25', 'Christmas', '2026-12-25', 33, '33 days', true),
];
const line = (countdowns: CalendarCountdown[] | undefined, now = AT) => renderToStaticMarkup(createElement(CountdownLine, { countdowns, now }));

describe('the lane is on, in the place the foundation cut', () => {
  test('the line is ready and its place is on the board', () => {
    expect(READY).toBe(true);
    expect(wallPlacesOn()).toContain('countdown');
  });
});

describe('the words (ISC-37)', () => {
  test('the nearest countdown: its mark, its name, and the time left in words', () => {
    const html = line(LIST);
    // The mark is the kit's painted mark/countdown for the cream card, at its box's 46 px (joined to the kit).
    expect(html).toContain('<span class="wall-countdown-mark" aria-hidden="true"><img class="wall-kit-picture" src="/wall/kit/mark/countdown.svg" alt="Countdown: a calendar page with a star" width="46" height="46" draggable="false"/></span>');
    expect(html.match(/<img\b/g)).toHaveLength(1);
    // A kit without the countdown mark leaves its box empty: never a glyph.
    const bare = { ...KIT, mark: KIT.mark.filter(({ key }) => key !== 'countdown') };
    expect(renderToStaticMarkup(createElement(CountdownLine, { countdowns: LIST, now: AT, kit: bare }))).toContain('<span class="wall-countdown-mark" aria-hidden="true"></span>');
    expect(html).toContain('<b class="wall-countdown-name" aria-hidden="true">Lake trip ·</b>');
    expect(html).toContain('<strong class="wall-countdown-left" aria-hidden="true">Today!</strong>');
    expect(html).toContain('aria-label="Lake trip: Today!, 1 of 3"');
    expect(line([LIST[1]!])).toContain('aria-label="Dell&#x27;s birthday: Tomorrow"');
    expect(line([LIST[2]!])).toContain('>33 days</strong>');
  });

  test('one countdown draws no dots; several draw one each with the one shown long; past five it says "2 of 9"', () => {
    expect(line([LIST[2]!])).not.toContain('wall-countdown-dots');
    const three = renderToStaticMarkup(createElement(CountdownView, { countdown: LIST[1]!, index: 1, count: 3 }));
    expect(three).toContain('<span class="wall-countdown-dots" aria-hidden="true"><i></i><i data-shown="true"></i><i></i></span>');
    expect(three).toContain('aria-label="Dell&#x27;s birthday: Tomorrow, 2 of 3"');
    const nine = renderToStaticMarkup(createElement(CountdownView, { countdown: LIST[2]!, index: 1, count: 9 }));
    expect(nine).not.toContain('wall-countdown-dots');
    expect(nine).toContain('<span class="wall-countdown-of" aria-hidden="true">2 of 9</span>');
    expect(MAX_DOTS).toBe(5);
    expect(ofWords(0, 12)).toBe('1 of 12');
  });

  test('the line turns through them, nearest first, after the last the first, keeping the one shown when the list changes', () => {
    expect(TURN_EVERY_MS).toBe(8_000);
    expect(turn(LIST, null)).toBe(LIST[1]!.id);
    expect(turn(LIST, LIST[1]!.id)).toBe(LIST[2]!.id);
    expect(turn(LIST, LIST[2]!.id)).toBe(LIST[0]!.id);
    expect(turn([], null)).toBeNull();
    expect(shownIndex(LIST, 'christmas:2026-12-25')).toBe(2);
    expect(shownIndex(LIST.slice(1), 'c1')).toBe(0);
  });

  test('mounted: a tick shows the next, and one countdown alone starts no timer', () => {
    const ticks: Array<() => void> = [];
    const saved = { setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
    (globalThis as any).setInterval = (fn: () => void, ms: number) => { expect(ms).toBe(TURN_EVERY_MS); ticks.push(fn); return ticks.length; };
    (globalThis as any).clearInterval = () => {};
    try {
      const ui = mount(() => CountdownLine({ countdowns: LIST, now: AT }));
      expect(renderToStaticMarkup(ui.render())).toContain('Lake trip ·');
      ui.flush();
      expect(ticks).toHaveLength(1);
      ticks[0]!();
      expect(renderToStaticMarkup(ui.render())).toContain('Dell&#x27;s birthday ·');
      ticks[0]!();
      expect(renderToStaticMarkup(ui.render())).toContain('Christmas ·');
      ticks.length = 0;
      const one = mount(() => CountdownLine({ countdowns: [LIST[2]!], now: AT }));
      one.render();
      one.flush();
      expect(ticks).toHaveLength(0);
    } finally {
      Object.assign(globalThis, saved);
    }
  });
});

describe('gone after its date (ISC-38), and never yesterday\'s count (ISC-133)', () => {
  test('a countdown whose day is behind the header\'s house day is not drawn; with none, the line draws nothing', () => {
    // 00:01 at the house on the 23rd: the Lake trip (the 22nd) is gone.
    const html = line(LIST, new Date('2026-11-23T06:01:00Z'));
    expect(html).not.toContain('Lake trip');
    expect(html).toContain('Dell&#x27;s birthday ·');
    expect(line([LIST[0]!], new Date('2026-11-23T06:01:00Z'))).toBe('');
    expect(line([])).toBe('');
    expect(line(undefined)).toBe('');
    expect(comingCountdowns([{ ...LIST[0]!, date: 'soon' }, { ...LIST[1]!, label: ' ' }], '2026-11-22')).toEqual([]);
  });

  test('a panel held from yesterday reaches the line with no countdowns: the calendar block is withheld whole', () => {
    const held = { today: '2026-11-22T23:00:00Z', blocks: { calendar: { date: '2026-11-22', events: [], countdowns: LIST } } } as unknown as WallPanel;
    const nextMorning = new Date('2026-11-23T14:00:00Z');
    const seen = todaysPanel(held, nextMorning)!;
    expect(seen.blocks.calendar).toBeUndefined();
    expect(line(seen.blocks.calendar?.countdowns, nextMorning)).toBe('');
    // The same panel on its own day passes as it came.
    expect(todaysPanel(held, AT)!.blocks.calendar!.countdowns).toEqual(LIST);
  });
});

describe('a birthday shows no age or year (ISC-106)', () => {
  test('the line prints the name and the time left the house sent, and no other number', () => {
    const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replaceAll('&#x27;', "'");
    expect(words(line([LIST[1]!])).match(/\d+/g) ?? []).toEqual([]);
    const far = words(line([cd('birthday:u-dell:2026-12-10', "Dell's birthday", '2026-12-10', 18, '18 days', true)]));
    expect(far.match(/\d+/g)).toEqual(['18']);
  });
});

describe('the wall\'s rules, and the place it fits (ISC-102)', () => {
  test('tokens only, nothing transitions, no text under 20 px, the time left at 32 px, every box clips', () => {
    const body = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(body).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|(?<![-\w])(white|black)(?![-\w])/i);
    expect(body).not.toMatch(/transition|animation/);
    const sizes = [...body.matchAll(/font-size:\s*(\d+)px/g)].map(([, px]) => Number(px));
    expect(sizes.length).toBeGreaterThan(2);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(20);
    expect(body).toMatch(/\.wall-countdown-left \{[^}]*font-size: 32px/);
    expect(body).toMatch(/\.wall-countdown \{[^}]*overflow: clip/);
    expect(body).toMatch(/\.wall-countdown-name \{[^}]*overflow: clip; text-overflow: ellipsis/);
    expect(NAME_SIZES[0]).toBe(32);
    expect(Math.min(...NAME_SIZES)).toBeGreaterThanOrEqual(26);
    // A name still too long at 26 px takes two lines, as the approved mockup wraps it (beats-1-home.html,
    // fitTitle): never one line cut short. Two lines sit inside the place's 46.5 px, and no text is under 20 px.
    const twoLines = body.match(/\.wall-countdown-name\[data-lines="2"\] \{([^}]*)\}/);
    expect(twoLines).not.toBeNull();
    expect(twoLines![1]).toMatch(/white-space: normal/);
    expect(twoLines![1]).toMatch(/-webkit-line-clamp: 2/);
    // A name with no spaces breaks inside its word on the two lines, never cut at the side (#40).
    expect(twoLines![1]).toMatch(/overflow-wrap: anywhere/);
    expect(NAME_TWO_LINES_PX).toBeGreaterThanOrEqual(20);
    expect(2 * NAME_TWO_LINES_PX * Number(twoLines![1]!.match(/line-height: ([\d.]+)/)![1])).toBeLessThanOrEqual(46.5);
    // CountdownLine marks the name for two lines only after every step has been tried, and clears the mark for the next name.
    expect(source('client/src/wall/countdowns/CountdownLine.tsx')).toMatch(/removeAttribute\('data-lines'\);\s*for \(const size of NAME_SIZES\)[\s\S]*?\}\s*element\.style\.fontSize = `\$\{NAME_TWO_LINES_PX\}px`;\s*element\.setAttribute\('data-lines', '2'\);/);
    // The privacy guard's words, in the CSS and the eager code (test/cycle-client.test.ts).
    for (const file of ['client/src/wall/countdowns/CountdownLine.tsx', 'client/src/wall/countdowns/countdowns.ts']) {
      expect(source(file), file).not.toMatch(/pms|\bcycle\b/i);
    }
    expect(CSS).not.toMatch(/cycle|period|pms/i);
    // No glyph a Pi with no emoji font cannot draw.
    for (const file of ['client/src/wall/countdowns/CountdownLine.tsx', 'client/src/wall/countdowns/countdowns.ts', 'client/src/wall/countdowns/wall-countdowns.css']) {
      expect(source(file), file).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });

  test('its content fits the 496 by 62 place: the fixed parts leave the name room, and every part fits the height', () => {
    const place = WALL_PLACES.countdown;
    expect(place).toMatchObject({ width: 496, height: 62 });
    // The place's own rule and padding above (wall-places.css): 1.5 + 14.
    const inner = place.height - 15.5;
    expect(LINE_PX.mark).toBeLessThanOrEqual(inner);
    expect(32 * 1.2).toBeLessThanOrEqual(inner);
    expect(CSS).toMatch(new RegExp(`\\.wall-countdown-mark \\{[^}]*width: ${LINE_PX.mark}px; height: ${LINE_PX.mark}px`));
    // A serif's widest likely advance, 0.6 em, for the longest time left ("Tomorrow", "366 days": eight characters).
    const words = 8 * LINE_PX.words * 0.6;
    const dots = (MAX_DOTS - 1) * (LINE_PX.dot + LINE_PX.dotGap) + LINE_PX.dotOn + LINE_PX.dotsPad;
    const of = 8 * LINE_PX.ofWords * 0.6 + LINE_PX.dotsPad; // "12 of 12"
    const fixed = LINE_PX.mark + 3 * LINE_PX.gap + words + Math.max(dots, of);
    // What is left for the name, which steps down to 26 px and then ends in an ellipsis.
    expect(place.width - fixed).toBeGreaterThanOrEqual(160);
  });
});

/** A small hook harness: state, refs, effects and layout effects, run by hand. */
function mount<T>(component: () => T) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots: any[] = [];
  const effects: Array<() => void> = [];
  let cursor = 0;
  const effect = (run: () => void | (() => void), deps?: unknown[]) => {
    const at = cursor++;
    const previous = slots[at];
    if (!previous || !deps || deps.some((value, index) => value !== previous[index])) {
      slots[at] = deps;
      effects.push(() => { run(); });
    }
  };
  const dispatcher = {
    useState(initial: unknown) {
      const at = cursor++;
      if (!(at in slots)) slots[at] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [slots[at], (value: any) => { slots[at] = typeof value === 'function' ? value(slots[at]) : value; }];
    },
    useRef(initial: unknown) { const at = cursor++; if (!(at in slots)) slots[at] = { current: initial }; return slots[at]; },
    useEffect: effect,
    // Layout is the browser's; here it only takes its slot.
    useLayoutEffect: (_run: unknown, _deps?: unknown[]) => { cursor++; },
  };
  return {
    render() { cursor = 0; const previous = internals.H; internals.H = dispatcher; try { return component() as any; } finally { internals.H = previous; } },
    flush() { for (const run of effects.splice(0)) run(); },
  };
}
