import { describe, expect, test } from 'bun:test';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReviewCard, reviewSub } from '../client/src/screens/Review.tsx';
import { renderCard } from '../server/modules/scriptorium/content.ts';
import { HEBREWS_1_3_4, noteRowFor } from './fixtures/family-verses.ts';
import {
  CLOZE_CARD,
  CLOZE_RENDER,
  PLAIN_CARD,
  READ_CARD,
  READ_RENDER,
} from './fixtures/remembrall-review-cards.ts';
import {
  reviewGeometryFailures,
  type ReviewGeometry,
} from './fixtures/remembrall-review-geometry.ts';

type TestProps = {
  children?: ReactNode;
  className?: string;
  type?: string;
  disabled?: boolean;
  onClick?: () => void;
  'aria-label'?: string;
};

function elements(node: ReactNode): ReactElement<TestProps>[] {
  const found: ReactElement<TestProps>[] = [];
  const visit = (candidate: ReactNode) => {
    if (Array.isArray(candidate)) {
      candidate.forEach(visit);
      return;
    }
    if (!candidate || typeof candidate !== 'object') return;
    const element = candidate as ReactElement<TestProps>;
    found.push(element);
    visit(element.props?.children ?? null);
  };
  visit(node);
  return found;
}

function buttons(node: ReactNode): ReactElement<TestProps>[] {
  return elements(node).filter((element) => element.type === 'button');
}

describe('The Remembrall answers a verse by note and a card by id', () => {
  test('the frozen browser-fixture renders still match what the real renderer emits', () => {
    // The browser bundle cannot carry the ESV corpus, so its two cards are a
    // frozen copy. This is the guard that keeps the copy honest.
    const note = {
      id: 'note_hebrews-1-3-4',
      deck_id: 'deck_family_verses',
      ...noteRowFor(HEBREWS_1_3_4),
      prompt: null,
      tags: null,
      media: null,
      source: 'esv',
      sort: 0,
    };
    // The client declares `media` optional and the server declares it present;
    // the frozen copy carries it, so name it explicitly rather than widen either
    // type. Every other field is compared whole.
    const server = (frozen: typeof READ_RENDER) => ({ ...frozen, media: frozen.media ?? {} });
    expect(renderCard(note, 'read')).toEqual(server(READ_RENDER));
    expect(renderCard(note, 'cloze:8')).toEqual(server(CLOZE_RENDER));
  });

  test('the read rung is one Ready button, no Reveal and no grades', () => {
    const tree = ReviewCard({
      card: READ_CARD,
      shown: false,
      busy: false,
      scrambleOrder: [],
      scrambleFocus: null,
      onScrambleAction: () => undefined,
      onReveal: () => undefined,
      onAnswer: () => undefined,
    });
    const all = buttons(tree);
    expect(all).toHaveLength(1);
    const ready = all[0]!;
    expect(ready.props.className).toBe('cta');
    expect(ready.props.type).toBe('button');
    expect(ready.props['aria-label']).toBe('Ready');
    expect(ready.props.children).toBe('Ready');

    const html = renderToStaticMarkup(tree);
    expect(html).not.toContain('Reveal');
    expect(html).not.toContain('class="grades"');
    for (const grade of ['Again', 'Hard', 'Good', 'Easy']) {
      expect(html).not.toContain(`>${grade}<`);
    }
    // It reads the passage whole, says the reference, and asks nothing.
    expect(html).toContain('Hebrews 1:3-4');
    expect(html).toContain('read it out loud');
    expect(html).toContain('Being made so much better than the angels');

    // `shown` cannot change a rung that asks nothing — there is nothing to
    // reveal, so revealing must not grow a grade row.
    const revealed = renderToStaticMarkup(
      ReviewCard({
        card: READ_CARD,
        shown: true,
        busy: false,
        scrambleOrder: [],
        scrambleFocus: null,
        onScrambleAction: () => undefined,
        onReveal: () => undefined,
        onAnswer: () => undefined,
      }),
    );
    expect(revealed).toBe(html);
  });

  test('Ready answers rating 0, and the four grades still answer 1–4', () => {
    const read: number[] = [];
    buttons(
      ReviewCard({
        card: READ_CARD,
        shown: false,
        busy: false,
        scrambleOrder: [],
        scrambleFocus: null,
        onScrambleAction: () => undefined,
        onReveal: () => undefined,
        onAnswer: (rating: 0 | 1 | 2 | 3 | 4) => read.push(rating),
      }),
    ).forEach((button) => button.props.onClick!());
    expect(read).toEqual([0]);

    const graded: number[] = [];
    const cloze = buttons(
      ReviewCard({
        card: CLOZE_CARD,
        shown: true,
        busy: false,
        scrambleOrder: [],
        scrambleFocus: null,
        onScrambleAction: () => undefined,
        onReveal: () => undefined,
        onAnswer: (rating: 0 | 1 | 2 | 3 | 4) => graded.push(rating),
      }),
    );
    expect(cloze).toHaveLength(4);
    cloze.forEach((button) => button.props.onClick!());
    expect(graded).toEqual([1, 2, 3, 4]);
    expect(graded).not.toContain(0);
  });

  test('a verse masthead says which rung; a card still counts through the day', () => {
    expect(reviewSub(READ_CARD, 0, 11)).toBe('Family Verses · Level 0 of 9');
    expect(reviewSub(CLOZE_CARD, 4, 11)).toBe('Family Verses · Level 3 of 9');
    expect(reviewSub({ ...CLOZE_CARD, level: 9 }, 4, 11)).toBe(
      'Family Verses · Level 9 of 9',
    );
    // A card has no ladder, so it counts. The first argument is how many she
    // has ALREADY answered — `at` cannot count any more, because the queue is
    // refetched after every answer and the index is 0 again each time.
    expect(reviewSub(PLAIN_CARD, 0, 11)).toBe('Catechism · 1 of 11');
    expect(reviewSub(PLAIN_CARD, 10, 11)).toBe('Catechism · 11 of 11');
  });

  test('the masthead counts by answers given, and the welcome shows once', () => {
    const reviewSource = Bun.file(
      new URL('../client/src/screens/Review.tsx', import.meta.url),
    );
    return reviewSource.text().then((source) => {
      // Both of these read `at` before the refetch landed, and `at` is now 0 on
      // every card — the count would freeze and the welcome would repeat.
      expect(source).toContain('sub={reviewSub(card, done, done + total)}');
      expect(source).toContain('day.backlog > 0 && done === 0');
      expect(source).not.toContain('day.backlog > 0 && at === 0');
      expect(source).not.toContain('sub={reviewSub(card, at, total)}');
    });
  });

  test('review() sends note_id for a verse and card_id for a card', async () => {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return Response.json({ due: '2026-09-12', state: 1, remaining: 3 });
    }) as typeof fetch;
    try {
      const { api } = await import('../client/src/api.ts');
      await api.review({ note_id: READ_CARD.note_id }, 0, 1234);
      await api.review({ note_id: CLOZE_CARD.note_id }, 3);
      await api.review(PLAIN_CARD.card_id, 2, 99);

      expect(sent).toHaveLength(3);
      expect(sent.every((call) => call.url === '/api/m/scriptorium/review')).toBe(true);

      expect(sent[0]!.body).toEqual({
        note_id: 'note_hebrews-1-3-4',
        rating: 0,
        duration_ms: 1234,
      });
      expect(sent[0]!.body).not.toHaveProperty('card_id');

      expect(sent[1]!.body.note_id).toBe('note_hebrews-1-3-4');
      expect(sent[1]!.body.rating).toBe(3);
      expect(sent[1]!.body).not.toHaveProperty('card_id');

      expect(sent[2]!.body).toEqual({
        card_id: 'card_basic_catechism-1',
        rating: 2,
        duration_ms: 99,
      });
      expect(sent[2]!.body).not.toHaveProperty('note_id');
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('verseAct posts to the verse route and cardAct to the card route', async () => {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return Response.json({ ok: true, remaining: 3 });
    }) as typeof fetch;
    try {
      const { api } = await import('../client/src/api.ts');
      await api.verseAct('note_hebrews-1-3-4', 'bury');
      await api.verseAct('note_hebrews-1-3-4', 'due', 7);
      await api.cardAct('card_basic_catechism-1', 'suspend');
      expect(sent.map((call) => call.url)).toEqual([
        '/api/m/scriptorium/verses/note_hebrews-1-3-4/act',
        '/api/m/scriptorium/verses/note_hebrews-1-3-4/act',
        '/api/m/scriptorium/cards/card_basic_catechism-1/act',
      ]);
      expect(sent[1]!.body).toEqual({ action: 'due', days: 7 });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('the Review screen refetches after every answer instead of walking an index', () => {
    const source = Bun.file(
      new URL('../client/src/screens/Review.tsx', import.meta.url),
    );
    return source.text().then((reviewSource) => {
      const body = reviewSource.match(
        /async function answer\(rating: Answer\)[\s\S]*?\n  \}/,
      )?.[0] ?? '';
      expect(body.length).toBeGreaterThan(300);
      // The old walk is gone, and `done` still counts her answers.
      expect(body).not.toContain('setAt((i) => i + 1)');
      expect(body).toContain('setDone((d) => d + 1)');
      expect(body).toContain('await load(true)');
      // The event is read at event time, never inside an updater.
      expect(body).not.toContain('currentTarget');
      // The tray picks its route by kind too — a verse is never acted on by id.
      const act = reviewSource.match(
        /async function act\(action: CardAction[\s\S]*?\n  \}/,
      )?.[0] ?? '';
      expect(act.length).toBeGreaterThan(300);
      expect(act).toContain("card.kind === 'verse'");
      expect(act).toContain('api.verseAct(card.note_id, action, days)');
      expect(act).toContain('api.cardAct(card.card_id, action, days)');
    });
  });

  test('the browser geometry gate rejects overflow, small targets, tiny text and a wrong rung', () => {
    // Guard INPUTS, not claimed measurements — the real rectangles come from
    // `test/fixtures/remembrall-review-browser.tsx` through this same gate.
    for (const width of [320, 390, 430, 820]) {
      const read: ReviewGeometry = {
        width,
        height: 900,
        overflow: 0,
        rung: 'read',
        answerTargets: [
          { label: 'Back to the Burrow', width: 44, height: 44 },
          { label: 'Ready', width: 300, height: 45 },
        ],
        otherTargets: [{ label: '⋯ More', width: 80, height: 36 }],
        smallText: [
          { where: 'subline', px: 10.5 },
          { where: 'ref', px: 10.5 },
          { where: 'quietly', px: 10 },
        ],
        smallestFontPx: 10,
        grades: 0,
      };
      expect(reviewGeometryFailures(read)).toEqual([]);
      expect(reviewGeometryFailures({ ...read, overflow: 1 })).toContain(
        'Horizontal overflow: 1',
      );
      expect(reviewGeometryFailures({ ...read, grades: 4 })).toContain(
        'Read rung shows 4 grade buttons',
      );
      expect(reviewGeometryFailures({ ...read, answerTargets: [] })).toContain(
        'Incomplete target corpus',
      );
      // Small text is allowed only where it has always been, at no less than
      // the size it has always been.
      expect(
        reviewGeometryFailures({
          ...read,
          smallText: [...read.smallText, { where: 'read-aloud', px: 10 }],
        }),
      ).toContain('New text under 11px: read-aloud at 10');
      expect(
        reviewGeometryFailures({
          ...read,
          smallText: [{ where: 'ref', px: 9 }],
        }),
      ).toContain('Shrunk below its baseline: ref at 9 < 10.5');
      expect(reviewGeometryFailures({ ...read, smallestFontPx: 0 })).toContain(
        'No text measured: 0',
      );
      expect(reviewGeometryFailures({ ...read, height: 0 })).toContain('Height: 0');
      expect(
        reviewGeometryFailures({
          ...read,
          otherTargets: [{ label: '⋯ More', width: 80, height: 35.9 }],
        }),
      ).toContain('Small tray target: ⋯ More (80 × 35.9)');
      for (const dimension of ['width', 'height'] as const) {
        const small = structuredClone(read);
        small.answerTargets[1]![dimension] = 43.99;
        expect(reviewGeometryFailures(small)).toContain(
          `Small target: Ready (${small.answerTargets[1]!.width} × ${small.answerTargets[1]!.height})`,
        );
      }

      const cloze: ReviewGeometry = {
        ...read,
        rung: 'cloze',
        grades: 4,
        smallText: [...read.smallText, { where: 'grades>span', px: 9 }],
        smallestFontPx: 9,
        answerTargets: [
          { label: 'Back to the Burrow', width: 44, height: 44 },
          ...['Again', 'Hard', 'Good', 'Easy'].map((label) => ({
            label,
            width: 70,
            height: 50,
          })),
        ],
      };
      expect(reviewGeometryFailures(cloze)).toEqual([]);
      expect(reviewGeometryFailures({ ...cloze, grades: 0 })).toContain(
        'Cloze rung shows 0 grade buttons',
      );
    }
    expect(reviewGeometryFailures({
      width: 375,
      height: 900,
      overflow: 0,
      rung: 'read',
      answerTargets: [
        { label: 'Back to the Burrow', width: 44, height: 44 },
        { label: 'Ready', width: 300, height: 45 },
      ],
      otherTargets: [],
      smallText: [],
      smallestFontPx: 11,
      grades: 0,
    })).toContain('Unexpected viewport: 375');
  });
});
