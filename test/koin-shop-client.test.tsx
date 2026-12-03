// Burrow Koin's shop and requests, what the wall and the parents' phone draw (run ISA
// wall-kit F9, release G4: ISC-81, ISC-82, ISC-83, ISC-84, ISC-89,
// ISC-122, ISC-126, ISC-140). Every name, item and price here is made up.
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KoinShopPage, KoinShopView } from '../client/src/wall/koin/KoinShop.tsx';
import { askWords, itemWords, unseenAnswer, type WallShop } from '../client/src/wall/koin/koin-wall.ts';
import { installTinyDom } from './fixtures/tiny-dom.ts';
import { ShopView, type ShopDraft } from '../client/src/screens/wall-settings/koin/ShopSection.tsx';
import { AsksView } from '../client/src/screens/wall-settings/koin/AsksSection.tsx';
import { answerReplyWords, answeredWords, priceCheck } from '../client/src/screens/wall-settings/koin/koin-client.ts';
import { TaskPin } from '../client/src/screens/TaskPin.tsx';
import { KoinTabs } from '../client/src/screens/TasksWall.tsx';
import { isShopPicture, SHOP_PICTURE_FALLBACK, SHOP_PICTURES, shopPictureKey } from '../shared/koin-shop.ts';
import { KIT, kitPicture, type KitPlace } from '../client/src/wall/kit/kit.ts';

const render = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);
const noop = () => {};
const EMOJI = /\p{Extended_Pictographic}/u;
const AT = '2026-11-22T21:44:00.000Z';
/** A kit picture as KitPicture draws it on a card (joined to the picture kit, 2026-11-22). */
const PIC = (place: KitPlace, key: string, size: number) => {
  const picture = kitPicture(place, key, 'card');
  expect(picture, `${place}/${key} is in the kit`).not.toBeNull();
  return `<img class="wall-kit-picture" src="${picture!.src}" alt="${picture!.label}" width="${size}" height="${size}" draggable="false"/>`;
};
/** A kit with no pictures at all: every box stays empty, never a glyph. */
const BARE = { root: [], task: [], shop: [], wx: [], mark: [] } as unknown as typeof KIT;

const SHOP: WallShop = {
  user_id: 'u-cora', balance: 23, most_waiting: 3,
  waiting: [{ seq: 30, item_id: 'i3', item_name: 'A made-up ice cream trip', price: 25, at: AT }],
  answered: [
    { seq: 28, item_name: 'A made-up late night', price: 20, outcome: 'no', by: 'Daddy', at: AT },
    { seq: 27, item_name: 'A made-up board game', price: 15, outcome: 'yes', by: 'Mommy', at: AT },
  ],
  items: [
    { id: 'i1', name: 'A made-up board game', picture: 'dice', price: 15, can: true, more: 0, asked: false },
    { id: 'i3', name: 'A made-up ice cream trip', picture: 'ice-cream', price: 25, can: false, more: 2, asked: true },
    { id: 'i4', name: 'A made-up movie pick', picture: 'popcorn', price: 30, can: false, more: 7, asked: false },
  ],
};
const shopView = (over: Partial<Parameters<typeof KoinShopView>[0]> = {}) =>
  render(createElement(KoinShopView, { shop: SHOP, page: 0, line: '', sheet: null, asking: null, canAsk: true, onAsk: noop, onPage: noop, onSheet: noop, ...over }));

describe('the shop behind her PIN (ISC-82, ISC-84, ISC-122, ISC-126)', () => {
  test('each thing with its picture box, name and price, and in words whether she can get it, how many more, or set aside', () => {
    const html = shopView();
    expect(html).toContain('A made-up board game');
    expect([...html.matchAll(/class="koin-item-words">([^<]+)</g)].map((m) => m[1])).toEqual(['You can get this', '25 set aside', '7 more to go']);
    // Ask for it only where she can get it; the one asked for waits.
    expect(html.match(/>Ask for it<\/button>/g)).toHaveLength(1);
    expect(html).toContain('<span class="koin-item-state">Waiting for Mom or Dad</span>');
    expect(html).toContain('25 set aside, waiting');
    expect(html).toContain('<b>A made-up ice cream trip</b><span>Waiting for Mom or Dad · asked at');
    // Nothing at the wall says yes, sends back, prices or gives (ISC-89).
    expect(html).not.toMatch(/Approve|Send back|Give or take|type="number"|Save/);
    expect(EMOJI.test(html)).toBe(false);
    // Restated for the picture kit: each prize draws the kit's shop/<key> in its 104 px box, each price the kit's coin.
    for (const key of ['dice', 'ice-cream', 'popcorn']) expect(html).toContain(`<span class="koin-item-pic" data-picture="${key}" aria-hidden="true">${PIC('shop', key, 104)}</span>`);
    expect(html.split(`<span class="tasks-pays-mark" data-picture="koin" aria-hidden="true">${PIC('root', 'koin', 40)}</span>`)).toHaveLength(4);
    expect(html).toContain(`<span class="koin-purse-coin" data-picture="koin" aria-hidden="true">${PIC('root', 'koin', 120)}</span>`);
    // A kit with no pictures leaves every box there and empty: never a glyph.
    const bare = shopView({ kit: BARE });
    expect(bare.match(/data-picture="(dice|ice-cream|popcorn)" aria-hidden="true"><\/span>/g)).toHaveLength(3);
    expect(bare).not.toContain('<img');
    expect(EMOJI.test(bare)).toBe(false);
  });

  test('three waiting already: no thing offers Ask for it, and says so in words', () => {
    const full: WallShop = { ...SHOP, balance: 99, waiting: [1, 2, 3].map((seq) => ({ seq, item_id: `w${seq}`, item_name: `Waiting ${seq}`, price: 1, at: AT })), items: SHOP.items.map((i) => ({ ...i, can: false, more: 0, asked: false })) };
    const html = shopView({ shop: full });
    expect(html).not.toContain('>Ask for it<');
    expect(itemWords(full.items[0]!, full)).toBe('3 are waiting already');
  });

  test('a parent\'s PIN opening her list sees her shop and asks for nothing', () => {
    const html = shopView({ canAsk: false });
    expect(html).not.toContain('>Ask for it<');
    expect(html).toContain('Ask with your own PIN.');
  });

  test('what the shop says after she taps Ask for it', () => {
    expect(askWords({ state: 'asked' }, 'A board game')).toBe('You asked for A board game. Mom and Dad can see it on their phones now.');
    expect(askWords({ state: 'cannot_afford', more: 4 }, 'A movie pick')).toBe('A movie pick needs 4 more Koin. Keep ticking your list.');
    expect(askWords({ state: 'three_waiting' }, 'A kite')).toBe('3 things are waiting already. When Mom or Dad answers one, you can ask again.');
    expect(askWords({ state: 'not_in_shop' }, 'A kite')).toBe('A kite is not in the shop any more.');
  });

  test('her tap carries the price she saw; a price changed under it holds nothing and is said in words', () => {
    expect(askWords({ state: 'price_changed', price: 60 }, 'A treat')).toBe('The price of A treat changed to 60 Koin. Nothing was set aside. Look again, and ask if you still want it.');
    const page = readFileSync(join(import.meta.dir, '../client/src/wall/koin/KoinShop.tsx'), 'utf8');
    expect(page).toContain("request<AskAnswer>('/koin/requests', 'POST', { item_id: id, request_key: key, price: item.price, name: item.name })");
  });

  test('her tap carries the name she saw too; a thing renamed under it holds nothing and is said in words (fix round, digest #3)', () => {
    expect(askWords({ state: 'name_changed' }, 'A treat')).toBe('A treat was changed in the shop. Nothing was set aside. Look again, and ask if you still want it.');
  });

  test('an asked item shows the held amount from the waiting request rather than a later re-priced item price', () => {
    const repriced: WallShop = {
      ...SHOP,
      waiting: [{ seq: 30, item_id: 'i3', item_name: 'A made-up ice cream trip', price: 25, at: AT }],
      items: SHOP.items.map((item) => (item.id === 'i3' ? { ...item, price: 40 } : item)),
    };
    expect(itemWords(repriced.items[1]!, repriced)).toBe('25 set aside');
    expect(shopView({ shop: repriced })).toContain('25 set aside');
  });

  test('asking on a plain HTTP LAN origin works when crypto.randomUUID is undefined', async () => {
    const dom = installTinyDom({ location: { search: '', pathname: '/panel/tasks', href: 'http://198.51.100.64:7780/panel/tasks', hash: '' } });
    const hadDescriptor = Object.getOwnPropertyDescriptor(globalThis.crypto, 'randomUUID');
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react');
    const root = createRoot(dom.container as unknown as HTMLElement);
    const calls: { path: string; method?: string; body?: any }[] = [];
    const request = (async (path: string, method = 'GET', body?: unknown) => {
      calls.push({ path, method, body });
      if (path === '/koin/shop') return SHOP;
      return { state: 'asked', seq: 31, balance: 8, shop: SHOP };
    }) as any;
    try {
      await act(async () => { root.render(createElement(KoinShopPage, { request, user: 'u-cora', parent: false })); });
      await act(async () => { await Bun.sleep(0); });
      const askBtn = dom.container.querySelectorAll('button').find((b) => b.textContent === 'Ask for it')!;
      const props = Object.entries(askBtn).find(([k]) => k.startsWith('__reactProps$'))![1] as { onClick: () => void };
      await act(async () => { props.onClick(); });
      await act(async () => { await Bun.sleep(0); });
      const post = calls.find((c) => c.path === '/koin/requests');
      expect(post?.body?.request_key).toMatch(/^ask-[A-Za-z0-9_-]{8,75}$/);
    } finally {
      await act(async () => { root.unmount(); });
      if (hadDescriptor) Object.defineProperty(globalThis.crypto, 'randomUUID', hadDescriptor);
      else Reflect.deleteProperty(globalThis.crypto, 'randomUUID');
      dom.restore();
    }
  });
});

describe('the shop\'s pictures are the picture kit\'s (Alex approved the kit 2026-11-22)', () => {
  test('a parent picks from exactly the kit\'s eleven shop pictures; its fallback is never a choice', () => {
    expect(SHOP_PICTURES.map((p) => p.key)).toEqual(['dice', 'moon', 'ice-cream', 'popcorn', 'cupcake', 'paint', 'pizza', 'fort', 'campfire', 'gift', 'kite']);
    expect(SHOP_PICTURE_FALLBACK).toBe('any');
    for (const key of ['any', 'icecream', 'latenight', '', 7]) expect(isShopPicture(key), String(key)).toBe(false);
    const html = render(createElement(ShopView, { shop: [], draft: { id: null, name: 'A made-up thing', picture: '', price: '5' }, saving: false, message: '', actions: { onOpen: noop, onDraft: noop, onSave: noop, onTakeOut: noop, onClose: noop } }));
    expect([...html.matchAll(/class="btn btn-quiet koin-picture"[^>]*><span class="koin-picture-box" data-picture="([a-z-]+)"/g)].map((m) => m[1])).toEqual(SHOP_PICTURES.map((p) => p.key));
    expect(html).not.toContain('data-picture="any"');
  });

  test('a stored key the kit does not hold is drawn as the fallback, at the wall and on the phone, never an empty box or a glyph', () => {
    expect(shopPictureKey('ice-cream')).toBe('ice-cream');
    for (const stored of ['latenight', 'icecream', 'rocket', '', null]) expect(shopPictureKey(stored), String(stored)).toBe('any');
    const odd = { id: 'i9', name: 'A made-up old prize', picture: 'latenight', price: 5, can: true, more: 0, asked: false };
    // Restated for the picture kit: the fallback is drawn, the kit's shop/any, at the wall and on the phone.
    expect(shopView({ shop: { ...SHOP, items: [odd] } })).toContain(`<span class="koin-item-pic" data-picture="any" aria-hidden="true">${PIC('shop', 'any', 104)}</span>`);
    const phone = render(createElement(ShopView, { shop: [{ id: 'i9', name: 'A made-up old prize', picture: 'latenight', price: 5 }], draft: null, saving: false, message: '', actions: { onOpen: noop, onDraft: noop, onSave: noop, onTakeOut: noop, onClose: noop } }));
    expect(phone).toContain(`<span class="koin-picture-box" data-picture="any" aria-hidden="true">${PIC('shop', 'any', 64)}</span><b>A made-up old prize</b>`);
    expect(phone).not.toContain('latenight');
    // A kit without the fallback draws nothing in its box, never a glyph.
    const noShop = { ...KIT, shop: [] };
    expect(shopView({ shop: { ...SHOP, items: [odd] }, kit: noShop })).toContain('<span class="koin-item-pic" data-picture="any" aria-hidden="true"></span>');
    expect(render(createElement(ShopView, { shop: [{ id: 'i9', name: 'A made-up old prize', picture: 'latenight', price: 5 }], draft: null, saving: false, message: '', actions: { onOpen: noop, onDraft: noop, onSave: noop, onTakeOut: noop, onClose: noop }, kit: noShop })))
      .toContain('<span class="koin-picture-box" data-picture="any" aria-hidden="true"></span><b>A made-up old prize</b>');
  });
});

describe('both answers show on the wall (ISC-83)', () => {
  test('a yes and a not-this-time each come as a sheet once, and stay in her answers', () => {
    expect(unseenAnswer(SHOP.answered, [])!.seq).toBe(28);
    expect(unseenAnswer(SHOP.answered, [28])!.seq).toBe(27);
    expect(unseenAnswer(SHOP.answered, [27, 28])).toBeNull();
    const no = shopView({ sheet: SHOP.answered[0]! });
    expect(no).toContain('data-outcome="no"');
    expect(no).toContain('Daddy said not this time');
    expect(no).toContain('Your 20 Koin came back to you.');
    expect(no).toContain('You have 23 to spend. You can ask again another day.');
    const yes = shopView({ sheet: SHOP.answered[1]! });
    expect(yes).toContain('Mommy said yes!');
    expect(yes).toContain('The A made-up board game is yours.');
    expect(yes).toContain('>Hooray</button>');
    const list = shopView();
    expect(list).toContain('<b>A made-up late night</b><span>Daddy said not this time</span>');
    expect(list).toContain('<b>A made-up board game</b><span>Mommy said yes!</span>');
  });
});

describe('the parents\' phone: the price list (ISC-81)', () => {
  test('each thing with its picture box, name and price; nothing is preset; one button adds a thing', () => {
    const html = render(createElement(ShopView, { shop: [{ id: 'i1', name: 'A made-up campfire', picture: 'campfire', price: 80 }], draft: null, saving: false, message: '', actions: { onOpen: noop, onDraft: noop, onSave: noop, onTakeOut: noop, onClose: noop } }));
    // Restated for the picture kit: the row draws the kit's shop/campfire in its 64 px box.
    expect(html).toContain(`<span class="koin-picture-box" data-picture="campfire" aria-hidden="true">${PIC('shop', 'campfire', 64)}</span><b>A made-up campfire</b><span class="koin-shoprow-price">80 Koin</span>`);
    expect(html).toContain('>Add a thing</button>');
    expect(render(createElement(ShopView, { shop: [], draft: null, saving: false, message: '', actions: { onOpen: noop, onDraft: noop, onSave: noop, onTakeOut: noop, onClose: noop } }))).toContain('The shop is empty.');
  });

  test('changing a thing: its name, a picture from the painted set by its word, a whole price, Save, and Take it out of the shop', () => {
    const draft: ShopDraft = { id: 'i1', name: 'A made-up campfire', picture: 'campfire', price: '80' };
    const actions = { onOpen: noop, onDraft: noop, onSave: noop, onTakeOut: noop, onClose: noop };
    const html = render(createElement(ShopView, { shop: [], draft, saving: false, message: '', actions }));
    expect(html.match(/class="btn btn-quiet koin-picture"/g)).toHaveLength(SHOP_PICTURES.length);
    expect(html).toContain('Chosen: Campfire');
    expect(html).toMatch(/aria-pressed="true"[^>]*><span class="koin-picture-box" data-picture="campfire"/);
    expect(html).toMatch(/<button type="button" class="btn koin-send">Save<\/button>/);
    expect(html).toContain('>Take it out of the shop</button>');
    const bad = render(createElement(ShopView, { shop: [], draft: { ...draft, price: '2.5' }, saving: false, message: '', actions }));
    expect(bad).toMatch(/class="btn koin-send" disabled="">Save<\/button>/);
    expect(bad).toContain('A whole price from 1 to 10000.');
    expect(priceCheck('80')).toEqual({ ok: true, price: 80 });
    for (const raw of ['0', '10001', '2.5', '-3', '', 'ten']) expect(priceCheck(raw).ok, raw).toBe(false);
    expect(EMOJI.test(html)).toBe(false);
  });
});

describe('the parents\' phone: the asks (ISC-83, ISC-140)', () => {
  test('each request: who asked, what and when, what it costs and what she has left after; one tap says yes or sends it back', () => {
    const asks = { waiting: [{ seq: 41, user_id: 'u-cora', name: 'Cora', item_name: 'A made-up treat', price: 6, at: AT, balance: 10 }], answered_today: [{ seq: 40, user_id: 'u-dot', name: 'Dot', item_name: 'A made-up kite', price: 4, outcome: 'yes' as const, by: 'Sam', at: AT }] };
    const html = render(createElement(AsksView, { asks, saving: null, message: '', onAnswer: noop }));
    expect(html).toContain('<b>Cora</b> asked for this at the wall, 3:44 PM');
    expect(html).toContain('Set aside 6 · left after 10 Koin');
    expect(html).toContain('<button type="button" class="btn koin-send">Approve</button><button type="button" class="btn btn-quiet koin-send">Send back</button>');
    expect(html).toContain('<b>Dot · A made-up kite</b><span>Yes, Sam, 3:44 PM</span>');
    expect(answeredWords({ ...asks.answered_today[0]!, outcome: 'no', by: 'Alex' })).toBe('Sent back by Alex, 3:44 PM');
  });

  test('the other parent answered first: the tap says who and how', () => {
    expect(answerReplyWords({ state: 'already', outcome: 'yes', by: 'Sam', user_id: 'u' }, 'A treat', 'Cora')).toBe('Sam already said yes.');
    expect(answerReplyWords({ state: 'already', outcome: 'no', by: 'Alex', user_id: 'u' }, 'A treat', 'Cora')).toBe('Alex already sent it back.');
    expect(answerReplyWords({ state: 'done', outcome: 'yes', user_id: 'u' }, 'A treat', 'Cora')).toBe('Yes. Cora gets A treat.');
    expect(answerReplyWords({ state: 'done', outcome: 'no', user_id: 'u' }, 'A treat', 'Cora')).toBe("Sent back. Cora's Koin for A treat went back to her.");
  });

  test('the pages ask nothing extra: a yes or a no sends no body', () => {
    const client = readFileSync(join(import.meta.dir, '../client/src/screens/wall-settings/koin/koin-client.ts'), 'utf8');
    expect(client).toContain("call<AnswerReply>(`/api/m/tasks/koin/requests/${seq}/${yes ? 'yes' : 'no'}`, { method: 'POST' })");
  });
});

describe('her PIN and her pages at the wall', () => {
  test('her PIN is the foundation\'s number pad: four dots and the count in words', () => {
    const html = render(createElement(TaskPin, { person: { id: 'u-cora', name: 'Cora', glyph: 'C' }, onOpened: noop, onBack: noop }));
    expect(html).toContain('class="wall-kit-pad"');
    expect(html).toContain('Cora, your PIN');
    expect(html.match(/class="wall-kit-pad-key[ "]/g)).toHaveLength(12);
    expect(html).not.toContain('tasks-keys');
  });

  test('three word buttons: My list, The shop and My Koin', () => {
    const html = render(createElement(KoinTabs, { tab: 'shop', onTab: noop }));
    expect([...html.matchAll(/aria-pressed="(\w+)">([^<]+)</g)].map((m) => [m[2], m[1]])).toEqual([['My list', 'false'], ['The shop', 'true'], ['My Koin', 'false']]);
  });
});

test('the shop\'s styles: tokens only, no transition, text at least 20 px, a button at least 64 px', () => {
  for (const file of ['client/src/wall/koin/koin-wall.css', 'client/src/screens/wall-settings/koin/koin-settings.css']) {
    const css = readFileSync(join(import.meta.dir, '..', file), 'utf8');
    expect(css, file).not.toMatch(/transition\s*:/);
    expect(css, file).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    const sizes = [...css.matchAll(/font-size:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect(Math.min(...sizes), file).toBeGreaterThanOrEqual(20);
  }
  const wall = readFileSync(join(import.meta.dir, '../client/src/wall/koin/koin-wall.css'), 'utf8');
  expect(wall).toMatch(/\.koin-ask\.btn \{[^}]*min-height: 64px/);
  expect(wall).toMatch(/\.koin-item-price \{[^}]*font-size: (3[2-9]|[4-9]\d)px/);
});
