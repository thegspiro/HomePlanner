/**
 * The wall's photo card (run ISA burrow-wall-command-center, F1: ISC-22, ISC-23,
 * ISC-24): one of the family's own Pensieve photos, its year and how long ago,
 * turning on the Pensieve's own interval, and a designed fallback when there
 * is nothing to show.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PensievePanelBlock } from '../client/src/api.ts';
import { PENSIEVE_TURN_MS } from '../client/src/screens/PensieveWall.tsx';
import { NO_PHOTO_FAILURES, photoCard, photoShows, PHOTO_RETRY_MS, PHOTO_TURN_MS, stillWaiting, withFailure } from '../client/src/wall/home/photo.ts';
import { PhotoCard } from '../client/src/wall/home/PhotoCard.tsx';

const BLOCK: PensievePanelBlock = {
  status: 'ok', asOf: '2026-11-21T12:00:00Z',
  slides: [
    { year: 2018, ago: 'eight years ago', people: [], place: null, src: '/api/panel/m/pensieve/a' },
    { year: 2020, ago: 'six years ago', people: [], place: null, src: '/api/panel/m/pensieve/b' },
  ],
};

describe('wall photo · caption', () => {
  test('a slide shows with its year and how long ago', () => {
    expect(photoCard(BLOCK, 0)).toMatchObject({ kind: 'photo', src: '/api/panel/m/pensieve/a', caption: 'On this day, 2018', ago: 'eight years ago' });
    const html = renderToStaticMarkup(createElement(PhotoCard, { block: BLOCK, index: 0 }));
    expect(html).toContain('data-wall-card="photo"');
    expect(html).toContain('On this day, 2018');
    expect(html).toContain('eight years ago');
    expect(html).toContain('src="/api/panel/m/pensieve/a"');
  });

  test('a slide from anywhere but the panel\'s own Pensieve route is never drawn', () => {
    const foreign = { ...BLOCK, slides: [{ ...BLOCK.slides[0]!, src: 'https://example.com/x.jpg' }] };
    expect(photoCard(foreign, 0).kind).toBe('empty');
  });
});

describe('wall photo · rotate', () => {
  test('the card moves to the next slide on the Pensieve\'s own interval, and wraps', () => {
    expect(PHOTO_TURN_MS).toBe(PENSIEVE_TURN_MS);
    expect(photoCard(BLOCK, 1)).toMatchObject({ caption: 'On this day, 2020' });
    expect(photoCard(BLOCK, 2)).toMatchObject({ caption: 'On this day, 2018' });
  });
});

describe('wall photo · empty', () => {
  test('no slide: a designed fallback in words, never a broken image or an empty frame', () => {
    for (const block of [null, { ...BLOCK, slides: [] }, { ...BLOCK, status: 'not_connected' as const, slides: [] }]) {
      const card = photoCard(block, 0);
      expect(card.kind).toBe('empty');
      const html = renderToStaticMarkup(createElement(PhotoCard, { block, index: 0 }));
      expect(html).toContain('data-wall-card="photo"');
      expect(html).not.toContain('<img');
      expect(html).toContain('data-photo-fallback');
      expect(html).toMatch(/The Burrow|photo/i);
    }
    expect(photoCard({ ...BLOCK, slides: [] }, 0)).toMatchObject({ line: 'No photos from this day yet.' });
  });
});

describe('wall photo · empty · a photo that failed to load', () => {
  test('the fallback holds for the retry wait, then the same photo is tried again, even on a one-slide day', () => {
    const src = BLOCK.slides[0]!.src;
    expect(photoShows(src, NO_PHOTO_FAILURES, 0)).toBe(true);
    const failure = withFailure(NO_PHOTO_FAILURES, src, 1_000);
    expect(photoShows(src, failure, 1_000)).toBe(false);
    expect(photoShows(src, failure, 1_000 + PHOTO_RETRY_MS - 1)).toBe(false);
    expect(photoShows(src, failure, 1_000 + PHOTO_RETRY_MS)).toBe(true);
    // Another slide is never held back by an earlier one's failure.
    expect(photoShows(BLOCK.slides[1]!.src, failure, 1_000)).toBe(true);
    expect(PHOTO_RETRY_MS).toBeLessThanOrEqual(60_000);
  });

  test('a refresh moves a failed photo to another place in the slides: its wait goes with it', () => {
    // The reviewer's order: photo A fails at index 0, a panel refresh puts the
    // same address at index 1, and the turn reaches it before 60 seconds pass.
    const failedAt = photoCard(BLOCK, 0);
    const moved = { ...BLOCK, slides: [BLOCK.slides[1]!, BLOCK.slides[0]!] };
    const reached = photoCard(moved, 1);
    // The card holds a photo by what it is, never by where it sits.
    expect(reached).toEqual(failedAt);
    if (failedAt.kind !== 'photo' || reached.kind !== 'photo') throw new Error('both turns show a photo');
    const failures = withFailure(NO_PHOTO_FAILURES, failedAt.src, 1_000);
    expect(photoShows(reached.src, failures, 1_000 + PHOTO_TURN_MS)).toBe(false);
    // The card records and looks up that same identity.
    const card = readFileSync(new URL('../client/src/wall/home/PhotoCard.tsx', import.meta.url), 'utf8');
    expect(card).toContain("const showing = view.kind === 'photo' && photoShows(view.src, failures, Date.now());");
    expect(card).toContain('onError={() => failed(view.src)}');
  });

  test('two photos fail on consecutive turns: each keeps its own retry wait, and the card keeps only waits not yet over', () => {
    const first = BLOCK.slides[0]!.src;
    const second = BLOCK.slides[1]!.src;
    // An outage: the first photo fails, then the second on the next turn.
    const one = withFailure(NO_PHOTO_FAILURES, first, 1_000);
    const both = withFailure(one, second, 1_000 + PHOTO_TURN_MS);
    // The turn comes back to the first photo before its own wait is over: its fallback holds.
    expect(photoShows(first, one, 1_000 + PHOTO_RETRY_MS - 1)).toBe(false);
    expect(photoShows(first, both, 1_000 + PHOTO_RETRY_MS - 1)).toBe(false);
    expect(photoShows(second, both, 1_000 + PHOTO_RETRY_MS - 1)).toBe(false);
    // Each wait ends on its own deadline, not on the latest failure's.
    expect(photoShows(first, both, 1_000 + PHOTO_RETRY_MS)).toBe(true);
    expect(photoShows(second, both, 1_000 + PHOTO_RETRY_MS)).toBe(false);
    expect(photoShows(second, both, 1_000 + PHOTO_TURN_MS + PHOTO_RETRY_MS)).toBe(true);
    // The same photo failing again starts its wait over.
    expect(photoShows(first, withFailure(both, first, 50_000), 1_000 + PHOTO_RETRY_MS)).toBe(false);
    // Bounded: a wait that is over is dropped, so the card holds no more than the waits still running.
    expect([...stillWaiting(both, 1_000 + PHOTO_RETRY_MS).keys()]).toEqual([second]);
    expect(stillWaiting(both, 1_000 + PHOTO_TURN_MS + PHOTO_RETRY_MS).size).toBe(0);
    let day = NO_PHOTO_FAILURES;
    for (let turn = 0; turn < 1_000; turn++) day = withFailure(day, `/api/panel/m/pensieve/p${turn}`, turn * PHOTO_TURN_MS);
    expect(day.size).toBeLessThanOrEqual(Math.ceil(PHOTO_RETRY_MS / PHOTO_TURN_MS));
  });
});

describe('wall photo · a photo still loading', () => {
  test('the card is no control until its photo has loaded: a stalled image opens nothing', () => {
    const html = renderToStaticMarkup(createElement(PhotoCard, { block: BLOCK, index: 0, onOpen: () => {} }));
    // Before the image's load event the photo is drawn, but its control is switched off.
    expect(html).toContain('src="/api/panel/m/pensieve/a"');
    expect(html).toMatch(/<button type="button" class="wall-photo-open" data-photo-open=""[^>]* disabled=""/);
    // The switch is the image's own load event, on that image.
    const card = readFileSync(new URL('../client/src/wall/home/PhotoCard.tsx', import.meta.url), 'utf8');
    expect(card).toContain('onLoad={() => setLoaded(true)}');
    expect(card).toContain('disabled={!loaded}');
    // A control switched off does not say Open (measured in real Chrome: the word is hidden while the image is held).
    const css = readFileSync(new URL('../client/src/wall/wall.css', import.meta.url), 'utf8');
    expect(css).toContain('.wall-photo-open:disabled .wall-photo-word { visibility: hidden; }');
  });
});

describe('wall photo · focus', () => {
  test('the focused photo control shows its ring inside the card, which clips at its own edge', () => {
    // The card hides what lies past its edge, and the control fills the card, so
    // a ring drawn outward (the viewer's 4 px offset) is never seen. Measured in
    // real Chrome after a keyboard Tab, both faces: 0 pixels changed before, 6722 after.
    const css = readFileSync(new URL('../client/src/wall/wall.css', import.meta.url), 'utf8');
    expect(css).toContain('.wall-photo .wall-photo-open:focus-visible { outline-offset: -10px; }');
  });
});
