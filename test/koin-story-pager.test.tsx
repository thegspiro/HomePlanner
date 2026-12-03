// My Koin's pager at the wall, mounted and driven (run ISA wall-kit F9, ISC-88; pre-read #6).
// Two fast Older taps must not reuse the shown page's last row, and an answer for a page she has left must not be
// drawn over the page she is on. Names and rows are made up.
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { installTinyDom } from './fixtures/tiny-dom.ts';
import { KoinStoryPage } from '../client/src/wall/koin/KoinStory.tsx';
import type { KoinStory, KoinStoryRow } from '../client/src/wall/koin/koin-wall.ts';
import type { TaskTransport } from '../client/src/tasks-client.ts';

const ROW = (seq: number): KoinStoryRow => ({
  seq, kind: 'earn', amount: 2, at: '2026-11-22T21:51:00.000Z', day: '2026-11-22', task_name: `Made-up job ${seq}`, task_picture: null,
  sent_back: false, by: null, reason: null, item_name: null, because_task: null,
});
const PAGE = (seqs: number[], older: boolean): KoinStory => ({
  user_id: 'u-cora', balance: 12, waiting: 0, week: { since: '2026-11-16', earned: 12, given: 0, spent: 0, taken: 0 }, notice: null, rows: seqs.map(ROW), older,
});

async function mount() {
  const dom = installTinyDom();
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react');
  const root = createRoot(dom.container as unknown as HTMLElement);
  const asked: string[] = [];
  const waiting = new Map<string, { resolve: (story: KoinStory) => void; reject: (error: Error) => void }>();
  const request = ((path: string) => {
    asked.push(path);
    return new Promise<KoinStory>((resolve, reject) => { waiting.set(path, { resolve, reject }); });
  }) as TaskTransport;
  const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  await act(async () => { root.render(createElement(KoinStoryPage, { request, user: 'u-cora', today: '2026-11-22' })); });
  const answer = async (path: string, story: KoinStory) => { waiting.get(path)!.resolve(story); await flush(); };
  const fail = async (path: string, error: Error) => { waiting.get(path)!.reject(error); await flush(); };
  const press = async (word: 'Newer' | 'Older') => {
    const button = dom.container.querySelector('nav.koin-pages')!.querySelectorAll('button').find((b) => b.textContent === word)!;
    const props = Object.entries(button).find(([key]) => key.startsWith('__reactProps$'))![1] as { onClick: () => void };
    await act(async () => { props.onClick(); });
  };
  const label = () => dom.container.querySelector('nav.koin-pages')?.querySelector('span')?.textContent ?? null;
  const rows = () => dom.container.querySelectorAll('li.koin-row').map((li) => li.querySelector('span.koin-row-what')?.textContent);
  const problem = () => dom.container.querySelector('[role="alert"]')?.textContent ?? null;
  const done = async () => { await act(() => { root.unmount(); }); dom.restore(); };
  return { asked, answer, fail, press, label, rows, problem, done };
}

describe('My Koin\'s pager: one page per Older, and only the page she is on is drawn (#6)', () => {
  test('two fast Older taps ask for the next page once, and the next Older waits for that page', async () => {
    const page = await mount();
    try {
      await page.answer('/koin?user=u-cora', PAGE([50, 49], true));
      expect(page.label()).toBe('Page 1 · nothing is ever rubbed out');
      await page.press('Older');
      await page.press('Older');
      expect(page.asked).toEqual(['/koin?user=u-cora', '/koin?user=u-cora&before=49']);
      await page.answer('/koin?user=u-cora&before=49', PAGE([48, 47], true));
      expect(page.label()).toBe('Page 2 · nothing is ever rubbed out');
      expect(page.rows()).toEqual(['Made-up job 48', 'Made-up job 47']);
      await page.press('Older');
      expect(page.asked.at(-1)).toBe('/koin?user=u-cora&before=47');
    } finally { await page.done(); }
  });

  test('an answer for a page she has already left is never drawn over the page she is on', async () => {
    const page = await mount();
    try {
      await page.answer('/koin?user=u-cora', PAGE([50, 49], true));
      await page.press('Older');
      await page.answer('/koin?user=u-cora&before=49', PAGE([48, 47], true));
      await page.press('Older');
      await page.press('Newer');
      // The page-3 answer lands late, after she went back to page 2: page 2 is read again and drawn.
      await page.answer('/koin?user=u-cora&before=47', PAGE([46, 45], false));
      expect(page.rows()).toEqual(['Made-up job 48', 'Made-up job 47']);
      await page.answer('/koin?user=u-cora&before=49', PAGE([48, 47], true));
      expect(page.label()).toBe('Page 2 · nothing is ever rubbed out');
      expect(page.rows()).toEqual(['Made-up job 48', 'Made-up job 47']);
    } finally { await page.done(); }
  });

  test('a failed Older fetch keeps the Page 1 label over Page 1 rows and allows retrying', async () => {
    const page = await mount();
    try {
      await page.answer('/koin?user=u-cora', PAGE([50, 49], true));
      await page.press('Older');
      // Still Page 1 while in flight.
      expect(page.label()).toBe('Page 1 · nothing is ever rubbed out');
      await page.fail('/koin?user=u-cora&before=49', new Error('Lost the Burrow'));
      expect(page.problem()).toBe('Lost the Burrow');
      expect(page.label()).toBe('Page 1 · nothing is ever rubbed out');
      expect(page.rows()).toEqual(['Made-up job 50', 'Made-up job 49']);
      // Tapping Older again retries the failed fetch cleanly.
      await page.press('Older');
      expect(page.asked).toEqual(['/koin?user=u-cora', '/koin?user=u-cora&before=49', '/koin?user=u-cora&before=49']);
      await page.answer('/koin?user=u-cora&before=49', PAGE([48, 47], false));
      expect(page.problem()).toBeNull();
      expect(page.label()).toBe('Page 2 · nothing is ever rubbed out');
      expect(page.rows()).toEqual(['Made-up job 48', 'Made-up job 47']);
    } finally { await page.done(); }
  });
});
