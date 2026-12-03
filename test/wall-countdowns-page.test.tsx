/**
 * The parents' Countdowns page (run ISA wall-kit F4,
 * ISC-35; approved mockup beats-9-parents.html, screens 9 and 10): every
 * countdown coming with where it came from in words, Remove, Hide and Show,
 * and the add screen. Mounted in the hook harness against a stubbed
 * `countdownsApi`. Every name, title and id is made up.
 */
import { describe, expect, setSystemTime, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AddCountdown, CountdownRow, CountdownsSection, READY as SECTION } from '../client/src/screens/wall-settings/CountdownsSection.tsx';
import { countdownsApi, dayTile, dayWords, fromWords, lastDay, type CountdownsPage } from '../client/src/screens/wall-settings/countdowns-api.ts';
import { WALL_SETTINGS_SECTIONS, wallSettingsPage } from '../client/src/screens/wall-settings/sections.ts';
import type { CountdownsPage as ServerCountdownsPage } from '../server/modules/calendar/countdowns.ts';
import { element, mounted } from './fixtures/prayer-session-harness.ts';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');

type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const SAME: true = true satisfies Exact<CountdownsPage, ServerCountdownsPage>;

const PAGE: CountdownsPage = {
  today: '2026-11-22',
  countdowns: [
    { id: 'cd_0000000000000000000a', label: 'Lake trip', date: '2026-11-26', days_left: 4, words: '4 days', auto: false, hidden: false, added_by: 'Ada', via: 'phone' },
    { id: 'birthday:u-dell:2026-12-09', label: "Dell's birthday", date: '2026-12-09', days_left: 17, words: '17 days', auto: true, hidden: false, added_by: null, via: null },
    { id: 'cd_0000000000000000000b', label: 'Ice skating', date: '2026-12-12', days_left: 20, words: '20 days', auto: false, hidden: false, added_by: 'Pat House', via: 'voice' },
    { id: 'christmas:2026-12-25', label: 'Christmas', date: '2026-12-25', days_left: 33, words: '33 days', auto: true, hidden: true, added_by: null, via: null },
  ],
  events: [{ id: 'family:recital', title: 'Piano recital', date: '2026-12-19' }],
};

function harness() {
  const sent: string[] = [];
  const real = { ...countdownsApi };
  countdownsApi.page = async () => { sent.push('page'); return PAGE; };
  countdownsApi.addEvent = async (id) => { sent.push(`event ${id}`); return { ...PAGE, events: [] }; };
  countdownsApi.addDate = async (name, day) => { sent.push(`date ${name} ${day}`); return PAGE; };
  countdownsApi.remove = async (id) => { sent.push(`remove ${id}`); return { ...PAGE, countdowns: PAGE.countdowns.filter((row) => row.id !== id) }; };
  countdownsApi.hide = async (id) => { sent.push(`hide ${id}`); return PAGE; };
  countdownsApi.show = async (id) => { sent.push(`show ${id}`); return PAGE; };
  const went: string[] = [];
  const ui = mounted(() => CountdownsSection({ me: { id: 'u-ada', role: 'admin' } as never, go: (href) => { went.push(href); } }));
  return { sent, went, ui, restore: () => Object.assign(countdownsApi, real) };
}

describe('the section is on, for a parent only', () => {
  test('the hub lists Countdowns and its address is a page for a parent alone', () => {
    expect(SECTION).toBe(true);
    expect(SAME).toBe(true);
    expect(WALL_SETTINGS_SECTIONS.find((section) => section.id === 'countdowns')?.ready).toBe(true);
    expect(wallSettingsPage('/wall-settings/countdowns', 'admin')).toBe('countdowns');
    for (const role of ['member', 'guest'] as const) expect(wallSettingsPage('/wall-settings/countdowns', role)).toBeNull();
  });
});

describe('a parent picks on a phone (ISC-35)', () => {
  test('every countdown coming, with its day, the time left, where it came from, and its one action', async () => {
    const h = harness();
    try {
      expect(renderToStaticMarkup(h.ui.render())).toContain('Opening the countdowns');
      h.ui.render();
      await h.ui.flush();
      const html = renderToStaticMarkup(h.ui.render());
      expect(h.sent).toEqual(['page']);
      expect(html).toContain('<h1>Countdowns</h1>');
      expect(html).toMatch(/data-countdown-row="cd_0+a".*<i>NOV<\/i><b>26<\/b>.*<b>Lake trip<\/b><span class="wsc-left">4 days<\/span><span>added by Ada<\/span>.*>Remove<\/button>/s);
      expect(html).toMatch(/<b>Dell&#x27;s birthday<\/b><span class="wsc-left">17 days<\/span><span>comes by itself<\/span>.*>Hide<\/button>/s);
      expect(html).toMatch(/<b>Ice skating<\/b>.*<span>said to Pat<\/span>/s);
      expect(html).toMatch(/data-hidden="true".*<span>comes by itself · hidden from the wall<\/span>.*>Show<\/button>/s);
      expect(html).toContain('Birthdays show the days left, never an age.');
      element(h.ui.render(), (c) => c.props?.label === 'Back to the kitchen wall')!.props.onBack();
      expect(h.went).toEqual(['/wall-settings']);
    } finally {
      h.restore();
      h.ui.close();
    }
  });

  test('Remove, Hide and Show each send their call and land the page they answer', async () => {
    const h = harness();
    try {
      h.ui.render();
      await h.ui.flush();
      const row = (id: string) => element(h.ui.render(), (c) => c.type === CountdownRow && c.props.row.id === id)!;
      const act = (id: string) => element(CountdownRow(row(id).props), (c) => c.props?.className === 'wsc-act')!;
      act('birthday:u-dell:2026-12-09').props.onClick();
      act('christmas:2026-12-25').props.onClick();
      act('cd_0000000000000000000a').props.onClick();
      await Bun.sleep(0);
      expect(h.sent).toEqual(['page', 'hide birthday:u-dell:2026-12-09', 'show christmas:2026-12-25', 'remove cd_0000000000000000000a']);
      expect(element(h.ui.render(), (c) => c.type === CountdownRow && c.props.row.id === 'cd_0000000000000000000a')).toBeNull();
    } finally {
      h.restore();
      h.ui.close();
    }
  });

  test('Add opens the second screen: something on the calendar, or a name and a day', async () => {
    const h = harness();
    try {
      h.ui.render();
      await h.ui.flush();
      element(h.ui.render(), (c) => c.props?.className === 'wsc-go')!.props.onClick();
      const add = element(h.ui.render(), (c) => c.type === AddCountdown)!;
      expect(add).not.toBeNull();
      const screen = mounted(() => AddCountdown(add.props));
      let html = renderToStaticMarkup(screen.render());
      expect(html).toContain('<h1>Add a countdown</h1>');
      expect(html).toMatch(/data-countdown-event="family:recital".*<b>Piano recital<\/b><span>Sat 19 Dec<\/span>/s);
      expect(html).toContain('min="2026-11-22" max="2027-11-23"');
      // Nothing chosen, nothing typed: the add is not offered yet.
      expect(html).toMatch(/<button type="button" class="wsc-go" disabled="">Add this countdown/);
      element(screen.render(), (c) => c.props?.['data-countdown-event'] === 'family:recital')!.props.onClick();
      html = renderToStaticMarkup(screen.render());
      expect(html).toContain('Sat 19 Dec · chosen');
      element(screen.render(), (c) => c.props?.className === 'wsc-go')!.props.onClick();
      await Bun.sleep(0);
      expect(h.sent).toEqual(['page', 'event family:recital']);
      // The add landed: back on the list.
      expect(element(h.ui.render(), (c) => c.type === AddCountdown)).toBeNull();

      element(h.ui.render(), (c) => c.props?.className === 'wsc-go')!.props.onClick();
      const typed = mounted(() => AddCountdown(element(h.ui.render(), (c) => c.type === AddCountdown)!.props));
      element(typed.render(), (c) => c.props?.id === 'wsc-name')!.props.onChange({ currentTarget: { value: 'Lake trip' } });
      element(typed.render(), (c) => c.props?.id === 'wsc-day')!.props.onChange({ currentTarget: { value: '2026-12-12' } });
      element(typed.render(), (c) => c.props?.className === 'wsc-go')!.props.onClick();
      await Bun.sleep(0);
      expect(h.sent.at(-1)).toBe('date Lake trip 2026-12-12');
    } finally {
      h.restore();
      h.ui.close();
    }
  });

  test('a refused add says why, in the server\'s words, and stays on the add screen', async () => {
    const h = harness();
    try {
      h.ui.render();
      await h.ui.flush();
      countdownsApi.addDate = async () => { throw new Error('That day has gone by.'); };
      element(h.ui.render(), (c) => c.props?.className === 'wsc-go')!.props.onClick();
      element(h.ui.render(), (c) => c.type === AddCountdown)!.props.onAddDate('Lake trip', '2026-11-01');
      await Bun.sleep(0);
      const add = element(h.ui.render(), (c) => c.type === AddCountdown)!;
      expect(add.props.problem).toBe('That day has gone by.');
    } finally {
      h.restore();
      h.ui.close();
    }
  });

  test('the date tile, the day in words, the last day a countdown may count to, and where a row came from', () => {
    expect(dayTile('2026-11-26')).toEqual({ month: 'NOV', day: '26' });
    expect(dayTile('2027-01-05')).toEqual({ month: 'JAN', day: '5' });
    expect(dayWords('2026-12-19')).toBe('Sat 19 Dec');
    expect(lastDay('2026-11-22')).toBe('2027-11-23');
    expect(PAGE.countdowns.map(fromWords)).toEqual(['added by Ada', 'comes by itself', 'said to Pat', 'comes by itself · hidden from the wall']);
  });

  test('the page\'s files hold no colour literal, no text under 20 px and no control under 64 px', () => {
    const css = source('client/src/screens/wall-settings/countdowns.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|(?<![-\w])(white|black)(?![-\w])/i);
    expect([...css.matchAll(/font-size:\s*(\d+)px/g)].map((m) => Number(m[1])).filter((n) => n < 20)).toEqual([]);
    expect([...css.matchAll(/min-(?:height|width):\s*(\d+)px/g)].map((m) => Number(m[1])).filter((n) => n < 64)).toEqual([]);
    expect(css).not.toMatch(/transition/);
    expect(css).not.toMatch(/cycle|period|pms/i);
  });

  test('AddCountdown disables inputs while a save is in flight and refreshes the house day when midnight crosses', async () => {
    // 1. Inputs disabled while busy.
    const busyHtml = renderToStaticMarkup(createElement(AddCountdown, {
      page: PAGE,
      busy: true,
      problem: null,
      onAddEvent: () => {},
      onAddDate: () => {},
      onBack: () => {},
    }));
    expect(busyHtml).toMatch(/<input[^>]*id="wsc-name"[^>]*disabled=""/);
    expect(busyHtml).toMatch(/<input[^>]*id="wsc-day"[^>]*disabled=""/);

    // 2. House day refreshes on interaction when midnight passes while the section is open.
    setSystemTime(new Date('2026-11-22T18:00:00Z'));
    const h = harness();
    let day = '2026-11-22';
    countdownsApi.page = async () => {
      h.sent.push(`page:${day}`);
      return { ...PAGE, today: day };
    };
    try {
      h.ui.render();
      await h.ui.flush();
      expect(h.sent).toEqual(['page:2026-11-22']);

      // Midnight crosses to 2026-11-23.
      day = '2026-11-23';
      setSystemTime(new Date('2026-11-23T18:00:00Z'));
      element(h.ui.render(), (c) => c.props?.className === 'wsc-go')!.props.onClick();
      await h.ui.flush();
      expect(h.sent).toEqual(['page:2026-11-22', 'page:2026-11-23']);
      const add = element(h.ui.render(), (c) => c.type === AddCountdown)!;
      expect(add.props.page.today).toBe('2026-11-23');
    } finally {
      setSystemTime();
      h.restore();
      h.ui.close();
    }
  });
});
