// The Koin screens with the kids switch off, and that with it on they say what they always said.
import { afterEach, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { hasKoin, MyKoinView, ownWords, redeemWords, sendRedeem, type MyKoin } from '../client/src/screens/MyKoin.tsx';
import { EarnersView } from '../client/src/screens/wall-settings/koin/EarnersSection.tsx';
import { WallSettings } from '../client/src/screens/wall-settings/WallSettings.tsx';
import { KoinShopView } from '../client/src/wall/koin/KoinShop.tsx';
import { answerWords, askWords, storyWords, type KoinStoryRow, type WallShop } from '../client/src/wall/koin/koin-wall.ts';
import { setKids } from '../client/src/words.ts';

afterEach(() => setKids('on'));
const thing = (id: string, name: string, price: number, over = {}) => ({ id, name, picture: 'gift', price, can: price <= 30, more: Math.max(0, price - 30), asked: false, ...over });
const shop: WallShop = { user_id: 'u', balance: 30, most_waiting: 3, answered: [], waiting: [{ seq: 7, item_id: 'c', item_name: 'Lie in', price: 15, at: '2026-12-21T23:40:00Z' }],
  items: [thing('a', 'Movie <b>night</b>', 20), thing('b', 'Board game', 60), thing('c', 'Lie in', 15, { asked: true })] };
const mine: MyKoin = { ...shop, earns: true };
const noop = () => {};
const page = (over: Partial<MyKoin> = {}) => renderToStaticMarkup(createElement(MyKoinView, { mine: { ...mine, ...over }, saving: false, message: '', actions: { onRedeem: noop, onFinish: noop } }));
const wall = (canAsk = true) => renderToStaticMarkup(createElement(KoinShopView, { shop, page: 0, line: '', sheet: null, asking: null, canAsk, onAsk: noop, onPage: noop, onSheet: noop }));

test('My Koin: redeem only what can be had now, finish or put back what is set aside, and names are escaped', () => {
  const html = page();
  expect(html.match(/>Redeem</g)).toHaveLength(1);
  expect(html).toContain('Movie &lt;b&gt;night&lt;/b&gt;');
  expect(html).toContain('30 more to go');
  expect(html).toContain('>Finish<');
  expect(html).toContain('>Put back<');
  expect(page({ items: [], waiting: [] })).toContain('The shop is empty.');
  expect(page({ balance: -4 })).toContain('You owe <b>4</b>');
  expect([hasKoin(mine), hasKoin({ ...mine, earns: false, balance: 0, waiting: [] })]).toEqual([true, false]);
});

test('what a tap says back, for every answer', () => {
  expect(redeemWords({ state: 'redeemed', balance: 22, shop }, 'Pizza')).toBe('Redeemed: Pizza. You have 22 Koin left.');
  expect(redeemWords({ state: 'cannot_afford', balance: 1, more: 9, shop }, 'Pizza')).toBe('Pizza needs 9 more Koin.');
  for (const state of ['price_changed', 'name_changed', 'not_in_shop'] as const) expect(redeemWords({ state, balance: 1, shop }, 'Pizza')).toContain('Nothing was spent');
  expect(ownWords({ state: 'done', outcome: 'no' }, 'Pizza', 30)).toBe('Pizza was put back. Your 30 Koin came back.');
  expect(ownWords({ state: 'already', outcome: 'yes' }, 'Pizza', 30)).toBe('Pizza is already yours.');
});

test('a redeem whose answer was lost keeps its key across a reload, for that person and thing only, until the house answers', async () => {
  const kept = new Map<string, string>(), real = globalThis.fetch, had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const sent: string[] = [];
  let answer: () => Response = () => { throw new TypeError('lost'); };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } });
  globalThis.fetch = (async (_url: string, init: RequestInit) => { sent.push((JSON.parse(String(init.body)) as { request_key: string }).request_key); return answer(); }) as unknown as typeof fetch;
  const [a, b] = shop.items as [typeof shop.items[0], typeof shop.items[0]];
  try {
    await expect(sendRedeem('u_ada', a)).rejects.toThrow();
    expect([...kept.values()].join()).toContain(sent[0]!);
    await expect(sendRedeem('u_ben', a)).rejects.toThrow();
    await expect(sendRedeem('u_ada', b)).rejects.toThrow();
    expect(new Set(sent).size).toBe(3);
    answer = () => Response.json({ state: 'already', balance: 30, shop });
    expect(redeemWords(await sendRedeem('u_ada', a), 'Pizza')).toBe('Pizza was already redeemed. Nothing more was spent. You have 30 Koin left.');
    expect(sent[3]).toBe(sent[0]!);
    await sendRedeem('u_ada', a);
    expect(sent[4]).not.toBe(sent[0]!);
    // Storage that still reads an older record but takes no more: this page keeps the key, and its removal, itself.
    const store = globalThis.localStorage as unknown as { setItem: (k: string, v: string) => void }, takes = store.setItem;
    store.setItem = () => { throw new Error('full'); };
    kept.set('burrow.koin.redeem.u_ada.other', 'another-tab');
    answer = () => { throw new TypeError('lost'); };
    await expect(sendRedeem('u_ada', a)).rejects.toThrow();
    answer = () => Response.json({ state: 'already', balance: 30, shop });
    await sendRedeem('u_ada', a);
    await sendRedeem('u_ada', a);
    expect([sent[6] === sent[5], sent[7] === sent[5]]).toEqual([true, false]);
    store.setItem = takes;
    await sendRedeem('u_ada', a);
    expect(kept.get('burrow.koin.redeem.u_ada.other')).toBe('another-tab');
    expect(kept.has('burrow.koin.redeem.u_ada.a')).toBe(false);
  } finally {
    globalThis.fetch = real;
    if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

test('the wall’s shop sets aside with kids off, and still asks Mom or Dad with kids on', () => {
  expect(wall()).toContain('>Ask for it<');
  expect(wall()).toContain('Waiting for Mom or Dad · asked at');
  setKids('off');
  expect(wall()).toContain('>Set it aside<');
  expect(wall()).toContain('Finish on your phone');
  expect(wall()).not.toMatch(/Mom|Dad|Ask/);
  expect(wall(false)).not.toContain('>Set it aside<');
});

test('the story and answers say what one did oneself', () => {
  const row = (kind: KoinStoryRow['kind'], amount: number, reason: string | null = null): KoinStoryRow => ({ seq: 1, kind, amount, at: '2026-12-21T23:40:00Z', day: '2026-12-21', task_name: null, task_picture: null, sent_back: false, by: null, reason, item_name: 'Pizza', because_task: null });
  expect(storyWords(row('spend', 0)).detail).toBe('A parent said yes');
  setKids('off');
  expect(storyWords(row('spend', 0)).detail).toBe('redeemed');
  expect(storyWords(row('refund', 30, 'refused')).detail).toBe('put back');
  expect(storyWords(row('give', 5)).what).toBe('You added 5');
  expect(answerWords({ seq: 1, item_name: 'Pizza', price: 30, outcome: 'yes', by: null, at: '' }).title).toBe('Redeemed');
  expect(askWords({ state: 'asked' }, 'Pizza')).toBe('Pizza is set aside. Finish it on your phone.');
});

test('the settings pages: adults are listed without kid words, and there is no Asks row', () => {
  const hub = () => renderToStaticMarkup(createElement(WallSettings, { me: { id: 'u', role: 'admin' } as never, page: 'hub', go: noop }));
  expect(hub()).toContain('/wall-settings/asks');
  setKids('off');
  expect(hub()).not.toContain('/wall-settings/asks');
  expect(hub()).not.toMatch(/kids/i);
  const family = { people: [{ id: 'u', name: 'Ada', glyph: 'x', earns: true, balance: 3, history: [] }], tasks: [], shop: [], asks: { waiting: [], answered_today: [] } };
  expect(renderToStaticMarkup(createElement(EarnersView, { family, saving: null, message: '', onEarns: noop }))).not.toMatch(/kid|parent/i);
});
