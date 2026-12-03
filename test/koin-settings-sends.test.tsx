// Burrow Koin's parents' phone pages, mounted and driven (fix round before the beats release,
// digest #4, #5, #54; run ISA wall-kit F9). The pages run in a tiny DOM against
// a `fetch` stub that answers, holds or fails each request the test names. Every name, task and
// reason here is made up.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import type { Person } from '../client/src/api.ts';
import { GiveSection } from '../client/src/screens/wall-settings/koin/GiveSection.tsx';
import { PaySection } from '../client/src/screens/wall-settings/koin/PaySection.tsx';
import { ShopSection } from '../client/src/screens/wall-settings/koin/ShopSection.tsx';
import { newRequestKey, type KoinFamily } from '../client/src/screens/wall-settings/koin/koin-client.ts';
import { STAMP, freshDocument, json, openAs } from './fixtures/smooth-document.ts';
import { installTinyDom, type TinyDom, type TinyElement } from './fixtures/tiny-dom.ts';

const FAMILY_PATH = '/api/m/tasks/koin/family';
const family = (pays: { t1: number; t2: number }, extraPeople: KoinFamily['people'] = []): KoinFamily => ({
  people: [{ id: 'u-alma', name: 'Alma', glyph: 'A', earns: true, balance: 10, history: [] }, ...extraPeople],
  tasks: [
    { id: 't1', name: 'Water the made-up fern', picture: 'fern', who: ['u-alma'], mode: 'each', parts: ['anytime'], pays: pays.t1, needs_setting: false },
    { id: 't2', name: 'Feed the made-up goldfish', picture: 'fish', who: ['u-alma'], mode: 'each', parts: ['anytime'], pays: pays.t2, needs_setting: false },
  ],
  shop: [],
  asks: { waiting: [], answered_today: [] },
});

type Sent = { method: string; url: string; body: any };
type Answer = { kind: 'json'; value: unknown; status?: number } | { kind: 'lost' } | { kind: 'hold' };
let sent: Sent[] = [];
/** Answers in order per `METHOD url`; the last one repeats. */
let answers: Map<string, Answer[]> = new Map();
let held: Array<{ key: string; resolve: (r: Response) => void; reject: (e: unknown) => void }> = [];
const realFetch = globalThis.fetch;
let dom: TinyDom;

function on(key: string, ...queue: Answer[]): void { answers.set(key, queue); }

beforeEach(() => {
  sent = []; answers = new Map(); held = [];
  dom = installTinyDom({ location: { search: '', pathname: '/wall-settings', href: 'http://burrow.local/wall-settings', hash: '' } });
  freshDocument();
  openAs(STAMP.parent);
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input), method = (init.method ?? 'GET').toUpperCase();
    sent.push({ method, url, body: typeof init.body === 'string' && init.body ? JSON.parse(init.body) : undefined });
    const key = `${method} ${url}`;
    const queue = answers.get(key) ?? [{ kind: 'json', value: {} }];
    const next = queue.length > 1 ? queue.shift()! : queue[0]!;
    if (next.kind === 'lost') throw new TypeError('the network went away');
    if (next.kind === 'hold') return new Promise<Response>((resolve, reject) => { held.push({ key, resolve, reject }); });
    return json(next.value, next.status ?? 200);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  dom.restore();
  freshDocument();
});

const ME = { id: 'p-papa', name: 'Papa', role: 'admin' } as unknown as Person;

async function mount(component: typeof PaySection | typeof GiveSection | typeof ShopSection) {
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react');
  const root = createRoot(dom.container as unknown as HTMLElement);
  const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await Bun.sleep(1); });
  await act(async () => { root.render(createElement(component, { me: ME, go: () => {} })); });
  await settle();
  const props = (el: TinyElement) => Object.entries(el).find(([key]) => key.startsWith('__reactProps$'))![1] as { onClick?: () => void; disabled?: boolean };
  const button = (label: string) => dom.container.querySelectorAll('button').find((b) => b.getAttribute('aria-label') === label || b.textContent === label || b.getAttribute('data-koin-girl') === label) ?? null;
  const tap = async (label: string) => {
    const found = button(label);
    if (!found) throw new Error(`no button ${label}`);
    await act(async () => { props(found).onClick!(); });
    await settle();
  };
  const release = async (value: unknown) => {
    const next = held.shift();
    if (!next) throw new Error('nothing is held');
    next.resolve(json(value));
    await settle();
  };
  const disabled = (label: string) => { const found = button(label); return found ? props(found).disabled === true : null; };
  const text = () => dom.container.textContent;
  const done = async () => { await act(async () => { root.unmount(); }); };
  return { tap, release, disabled, button, text, done };
}

describe('a re-read that fails after the page has loaded stops the page (digest #4)', () => {
  test('the old numbers are no longer live, the failure is said, and what the tap did is still said', async () => {
    on(`GET ${FAMILY_PATH}`, { kind: 'json', value: family({ t1: 2, t2: 1 }) }, { kind: 'json', value: { message: 'The house is busy.' }, status: 500 });
    on('PUT /api/m/tasks/koin/pay/t1', { kind: 'json', value: { id: 't1', pays: 3 } });
    const page = await mount(PaySection);
    try {
      expect(page.button('Pay more for Water the made-up fern')).not.toBeNull();
      await page.tap('Pay more for Water the made-up fern');
      expect(sent.filter((s) => s.method === 'PUT').map((s) => s.body)).toEqual([{ koin: 3 }]);
      // The re-read failed: no control is left to send the next change from the old 2.
      expect(page.button('Pay more for Water the made-up fern')).toBeNull();
      expect(page.text()).toContain('The house is busy.');
      expect(page.text()).toContain('Go back and open it again');
      expect(page.text()).toContain('Water the made-up fern pays 3 Koin from the next tick.');
    } finally {
      await page.done();
    }
  });
});

describe('one change at a time on what jobs pay (digest #54)', () => {
  test('while one write is out, every control waits for it; a tap on another sends nothing', async () => {
    on(`GET ${FAMILY_PATH}`, { kind: 'json', value: family({ t1: 2, t2: 1 }) }, { kind: 'json', value: family({ t1: 3, t2: 1 }) });
    on('PUT /api/m/tasks/koin/pay/t1', { kind: 'hold' });
    const page = await mount(PaySection);
    try {
      await page.tap('Pay more for Water the made-up fern');
      expect(page.disabled('Pay more for Water the made-up fern')).toBe(true);
      expect(page.disabled('Pay more for Feed the made-up goldfish')).toBe(true);
      // A tap that lands anyway (the screen not yet drawn) sends nothing and frees nothing.
      await page.tap('Pay more for Feed the made-up goldfish');
      expect(page.disabled('Pay more for Water the made-up fern')).toBe(true);
      expect(sent.filter((s) => s.method === 'PUT').map((s) => s.url)).toEqual(['/api/m/tasks/koin/pay/t1']);
      await page.release({ id: 't1', pays: 3 });
      expect(page.disabled('Pay more for Water the made-up fern')).toBe(false);
      expect(page.disabled('Pay more for Feed the made-up goldfish')).toBe(false);
    } finally {
      await page.done();
    }
  });
});

describe('a hand entry keeps its key until something about it changes (digest #5)', () => {
  test('re-tapping the girl, the amount or Give already picked, then sending again, sends the same key', async () => {
    on(`GET ${FAMILY_PATH}`, { kind: 'json', value: family({ t1: 2, t2: 1 }) });
    on('POST /api/m/tasks/koin/hand', { kind: 'lost' });
    const page = await mount(GiveSection);
    try {
      await page.tap('u-alma');
      // The reason is typed through the input's own change handler.
      const reactProps = (el: TinyElement) => Object.entries(el).find(([key]) => key.startsWith('__reactProps$'))![1] as { type?: string; onChange: (e: unknown) => void };
      const change = reactProps(dom.container.querySelectorAll('input').find((i) => reactProps(i).type === 'text')!);
      const { act } = await import('react');
      await act(async () => { change.onChange({ currentTarget: { value: 'Helped a made-up neighbour' } }); });
      await page.tap('Give Alma 5');
      expect(page.text()).toContain('not sure');
      // The parent taps what is already picked, then sends again after the lost answer.
      await page.tap('u-alma');
      await page.tap('5');
      await page.tap('Give');
      await page.tap('Give Alma 5');
      const keys = sent.filter((s) => s.method === 'POST').map((s) => s.body.request_key);
      expect(keys).toHaveLength(2);
      expect(keys[1]).toBe(keys[0]);
      // A real change is a new entry with a new key.
      await page.tap('10');
      await page.tap('Give Alma 10');
      const after = sent.filter((s) => s.method === 'POST').map((s) => s.body.request_key);
      expect(after).toHaveLength(3);
      expect(after[2]).not.toBe(after[0]);
    } finally {
      await page.done();
    }
  });

  test('while GiveSection saves in flight, changing girl, direction or preset amount is disabled and keeps the same key on retry', async () => {
    on(`GET ${FAMILY_PATH}`, { kind: 'json', value: family({ t1: 2, t2: 1 }, [{ id: 'u-cora', name: 'Cora', glyph: 'C', earns: true, balance: 5, history: [] }]) });
    on('POST /api/m/tasks/koin/hand', { kind: 'hold' });
    const page = await mount(GiveSection);
    try {
      await page.tap('u-alma');
      const reactProps = (el: TinyElement) => Object.entries(el).find(([key]) => key.startsWith('__reactProps$'))![1] as { type?: string; onChange: (e: unknown) => void };
      const change = reactProps(dom.container.querySelectorAll('input').find((i) => reactProps(i).type === 'text')!);
      const { act } = await import('react');
      await act(async () => { change.onChange({ currentTarget: { value: 'Made-up kindness' } }); });
      await page.tap('Give Alma 5');
      expect(page.disabled('Give')).toBe(true);
      expect(page.disabled('Take')).toBe(true);
      expect(page.disabled('10')).toBe(true);
      // Even a tap landing on another girl or direction while saving changes nothing and keeps the retry key.
      await page.tap('u-cora');
      await page.tap('Take');
      await page.tap('10');
      const next = held.shift()!;
      next.reject(new TypeError('network dropped'));
      await act(async () => { for (let i = 0; i < 6; i += 1) await Bun.sleep(1); });
      await page.tap('Give Alma 5');
      const posts = sent.filter((s) => s.method === 'POST');
      expect(posts).toHaveLength(2);
      expect(posts[1]!.body).toEqual(posts[0]!.body);
    } finally {
      await page.done();
    }
  });

  test('newRequestKey succeeds without crypto.randomUUID on plain HTTP LAN origins', () => {
    const desc = Object.getOwnPropertyDescriptor(globalThis.crypto, 'randomUUID');
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      expect(newRequestKey()).toMatch(/^hand-[A-Za-z0-9_-]{8,75}$/);
    } finally {
      if (desc) Object.defineProperty(globalThis.crypto, 'randomUUID', desc);
      else Reflect.deleteProperty(globalThis.crypto, 'randomUUID');
    }
  });
});

describe('ShopSection reloads the live price list after ambiguous create failures and on Back', () => {
  test('ambiguous create failure triggers a reload, and Back to the price list always reads fresh state', async () => {
    const created: KoinFamily = {
      ...family({ t1: 2, t2: 1 }),
      shop: [{ id: 'i1', name: 'A made-up popcorn night', picture: 'popcorn', price: 15 }],
    };
    on(`GET ${FAMILY_PATH}`, { kind: 'json', value: family({ t1: 2, t2: 1 }) }, { kind: 'json', value: created }, { kind: 'json', value: created });
    on('POST /api/m/tasks/koin/items', { kind: 'lost' });
    const page = await mount(ShopSection);
    try {
      await page.tap('Add a thing');
      const reactProps = (el: TinyElement) => Object.entries(el).find(([key]) => key.startsWith('__reactProps$'))![1] as { type?: string; onChange: (e: unknown) => void };
      const inputs = dom.container.querySelectorAll('input');
      const { act } = await import('react');
      await act(async () => {
        reactProps(inputs.find((i) => reactProps(i).type === 'text')!).onChange({ currentTarget: { value: 'A made-up popcorn night' } });
        reactProps(inputs.find((i) => reactProps(i).type === 'number')!).onChange({ currentTarget: { value: '15' } });
      });
      const picBtn = dom.container.querySelectorAll('button').find((b) => (b.getAttribute('class') ?? '').includes('koin-picture') && !!b.querySelector('[data-picture="popcorn"]'))!;
      await act(async () => { (Object.entries(picBtn).find(([k]) => k.startsWith('__reactProps$'))![1] as { onClick: () => void }).onClick(); });
      await page.tap('Put it in the shop');
      expect(page.text()).toContain('not sure');
      const readsBeforeBack = sent.filter((s) => s.method === 'GET' && s.url === FAMILY_PATH).length;
      expect(readsBeforeBack).toBe(2);
      await page.tap('Back to the price list');
      const readsAfterBack = sent.filter((s) => s.method === 'GET' && s.url === FAMILY_PATH).length;
      expect(readsAfterBack).toBe(3);
      expect(page.text()).toContain('A made-up popcorn night');
    } finally {
      await page.done();
    }
  });
});
