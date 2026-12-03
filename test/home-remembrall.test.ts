// ISC-18 (P9): the Today page's Remembrall line shows the sum of the person's deck list
// numbers and opens /remembrall. Read through the real app, laid out by the real Home pieces.
import { afterEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { HomeWidgets } from '../client/src/api.ts';
import { planDay } from '../client/src/home-plan.ts';
import { HomeDoneFold, HomeUpNext } from '../client/src/screens/Home.tsx';
import { userId } from '../server/seed.ts';
import { grade } from './fixtures/remembrall-answers.ts';
import { taskHouse } from './fixtures/remembrall-task.ts';
import { cleanupTasks } from './fixtures/tasks.ts';

afterEach(cleanupTasks);

const NOOP = () => {};

async function both(h: ReturnType<typeof taskHouse>, who: string) {
  const home = (await h.json(who, '/api/home')).body.widgets as HomeWidgets;
  const decks = (await h.json(who, '/api/m/scriptorium/study/decks')).body.decks as { counts: { new: number; learn: number; due: number } }[];
  const sum = decks.reduce((n, d) => n + d.counts.new + d.counts.learn + d.counts.due, 0);
  const plan = planDay({ role: 'member', userId: userId(who), widgets: { scriptorium: home.scriptorium }, now: new Date() });
  return { widget: home.scriptorium, decks, sum, plan };
}

describe('ISC-18 · the Today line shows the sum of her deck list numbers and opens /remembrall', () => {
  test('Today line number and link equal the deck list sum and its door, after every answer', async () => {
    const h = taskHouse();
    const verses = h.deck('Family Verses', ['Maya', 'Alex'], 3);
    h.deck('Recitation', ['Maya'], 2);
    let seen = 0;
    for (let i = 0; i < 4; i += 1) {
      const { widget, decks, sum, plan } = await both(h, 'Maya');
      // Audit the audit: two decks, and a number the line could get wrong.
      expect(decks).toHaveLength(2);
      expect(sum).toBeGreaterThan(0);
      expect(widget).toEqual({ mode: 'study', decks: 2, waiting: sum, href: '/remembrall' });
      const line = [plan.next, ...plan.today].find((item) => item?.key === 'verses')!;
      expect(line).toMatchObject({ title: 'Remembrall', meta: `${sum} waiting`, href: '/remembrall' });
      const html = renderToStaticMarkup(createElement(HomeUpNext, { plan, go: NOOP }));
      expect(html).toContain(`${sum} waiting`);
      expect(html).toContain('data-href="/remembrall"');
      seen += 1;
      // One answer moves a card out of New (into Learn or out of the day); the line follows the deck list.
      grade(h.db, userId('Maya'), verses.cards[i % 3]!, i % 2 ? 3 : 4, h.now());
    }
    expect(seen).toBe(4);
    // Alex studies Family Verses only: his line is his own deck list's sum.
    const alex = await both(h, 'Alex');
    expect(alex.widget).toEqual({ mode: 'study', decks: 1, waiting: alex.sum, href: '/remembrall' });
  });

  test('with nothing waiting the line folds into Done today, still with its number and its door', async () => {
    const h = taskHouse();
    const { cards } = h.deck('Family Verses', ['Maya'], 1);
    grade(h.db, userId('Maya'), cards[0]!, 4, h.now());
    const { sum, plan } = await both(h, 'Maya');
    expect(sum).toBe(0);
    expect(plan.next).toBeNull();
    expect(plan.done).toEqual([expect.objectContaining({ key: 'verses', meta: '0 waiting', href: '/remembrall' })]);
    expect(renderToStaticMarkup(createElement(HomeDoneFold, { plan, go: NOOP }))).toContain('data-href="/remembrall"');
  });

  test('no deck, no line; and before the switch the old Today widget is untouched', async () => {
    const h = taskHouse();
    expect((await both(h, 'Eli')).plan.next).toBeNull();
    expect((await both(h, 'Eli')).widget).toMatchObject({ mode: 'study', decks: 0, waiting: 0 });
    const old = taskHouse({ switched: false });
    old.deck('Family Verses', ['Maya'], 2);
    const widget = (await old.json('Maya', '/api/home')).body.widgets.scriptorium;
    expect(widget.mode).toBeUndefined();
    expect(Object.keys(widget).sort()).toEqual(['decks', 'due', 'mastered', 'studied_today', 'verses']);
  });
});
