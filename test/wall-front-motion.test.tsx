/**
 * The lead photograph's clip element, mounted (run ISA wall-kit F5, ISC-41, ISC-42, ISC-50,
 * ISC-114): LeadPhoto.tsx's thin element around clip.ts, driven in the tiny DOM with a made-up video element and
 * a hand-turned clock, so the wiring is proven, not just the rules (test/wall-front-page.test.tsx proves those):
 * it is silenced by property before it loads, plays only when the rules say, shows only on a presented frame,
 * loops on with no rest and no end, holds for Pat and a turn, gives up for good on an error, and
 * lets its decoder go when it leaves. Every address is made up; nothing reaches a network.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { act, createElement } from 'react';
import type { PensieveSlide } from '../client/src/api.ts';
import { installTinyDom, TinyElement, type TinyDom } from './fixtures/tiny-dom.ts';
import { CLIP_LOAD_MS, CLIP_RETRY_AFTER_MS, CLIP_STALL_MS, refusedClips } from '../client/src/wall/front/clip.ts';
import { LeadPhoto, type LeadEntry } from '../client/src/wall/front/LeadPhoto.tsx';

const MOTION = '/api/panel/m/pensieve/motion/made-up-clip-one';
const slide = (n: number): PensieveSlide => ({ year: 2019, ago: '7 years ago', people: ['Wren'], place: null, src: `/api/panel/m/pensieve/asset/00000000-0000-4000-8000-00000000000${n}/preview` });
const LIVE: LeadEntry = { slide: slide(1), motion: MOTION };
const STILL: LeadEntry = { slide: slide(2), motion: null };

/** A made-up video element: records what was asked of it, and fires the events a real one would. */
class FakeVideo extends TinyElement {
  muted = false;
  defaultMuted = false;
  volume = 1;
  disableRemotePlayback = false;
  disablePictureInPicture = false;
  currentTime = 0;
  paused = true;
  /** The picture it reports: 0 by 0 until it decodes one, and forever on a clip the Pi cannot decode. */
  videoWidth = 0;
  videoHeight = 0;
  calls: string[] = [];
  frames = new Map<number, () => void>();
  nextFrame = 1;
  playAnswer: () => Promise<void> = () => Promise.resolve();
  play(): Promise<void> { this.calls.push('play'); this.paused = false; return this.playAnswer(); }
  pause(): void { this.calls.push('pause'); this.paused = true; }
  load(): void { this.calls.push('load'); }
  requestVideoFrameCallback(fn: () => void): number { const handle = this.nextFrame++; this.frames.set(handle, fn); return handle; }
  cancelVideoFrameCallback(handle: number): void { this.frames.delete(handle); }
  fire(type: string): void {
    for (const { type: kind, fn } of [...this.listeners]) if (kind === type) (fn as (event: unknown) => void)({ type, target: this, currentTarget: this, timeStamp: 0, bubbles: false, preventDefault() {}, stopPropagation() {} });
  }
  /** The screen presents a frame of this size (a decoded clip's, unless told otherwise): every waiting frame callback runs once. */
  present(width = 1920, height = 1440): void {
    this.videoWidth = width;
    this.videoHeight = height;
    const waiting = [...this.frames.values()];
    this.frames.clear();
    for (const fn of waiting) fn();
  }
}

/**
 * A clock turned by hand: the clip's timers wait here until the test moves time on.
 * `Date.now()` reads this clock too (beforeEach): LeadPhoto stamps a failure and
 * measures its cooldown with `Date.now()`, so a wall clock ticking between the two
 * would set the retry timer a millisecond short and fire it early.
 */
function handClock() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimeout: (fn: () => void, ms: number) => { const id = next++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    pending: () => [...timers.values()].map((timer) => timer.at - now),
    now: () => now,
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); }
    },
  };
}

let dom: TinyDom;
let clock: ReturnType<typeof handClock>;
let dateNow: ReturnType<typeof spyOn>;
/** Where the hand clock's zero sits on the wall clock. */
const EPOCH = Date.UTC(2026, 0, 1, 12);
let videos: FakeVideo[];
let root: { render: (node: unknown) => void; unmount: () => void };

/** The tiny DOM with the hand clock, the system's reduced-motion answer, and every video element a FakeVideo. */
async function mount(reduced: boolean) {
  videos = [];
  const matchMedia = (query: string) => ({ matches: reduced && query === '(prefers-reduced-motion: reduce)', addEventListener() {}, removeEventListener() {} });
  dom = installTinyDom({ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, matchMedia });
  const made = dom.document.createElement.bind(dom.document);
  dom.document.createElement = (tag: string) => {
    if (tag !== 'video') return made(tag);
    const film = new FakeVideo('video', dom.document);
    videos.push(film);
    return film;
  };
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.container as never) as never;
}

beforeEach(async () => {
  clock = handClock();
  dateNow = spyOn(Date, 'now').mockImplementation(() => EPOCH + clock.now());
  await mount(false);
});

afterEach(() => {
  act(() => root.unmount());
  dom.restore();
  refusedClips.clear();
  dateNow.mockRestore();
});

const draw = (shown: LeadEntry, coming: LeadEntry | null = null, held = false) => act(() => root.render(createElement(LeadPhoto, { shown, coming, held, onOpen: () => {} })));
const film = () => videos[videos.length - 1]!;
const phase = () => film().getAttribute('data-front-clip-phase');
const flush = () => act(async () => { await Promise.resolve(); });

describe('the clip element on the front page', () => {
  test('moves: silenced before it loads, unseen until its first frame, then plays and loops on with no rest and no end', async () => {
    draw(LIVE);
    expect(videos.length).toBe(1);
    const clip = film();
    expect([clip.muted, clip.defaultMuted, clip.volume, clip.disableRemotePlayback, clip.disablePictureInPicture]).toEqual([true, true, 0, true, true]);
    expect(clip.getAttribute('src')).toBe(MOTION);
    expect(phase()).toBe('loading');
    expect(clip.calls).not.toContain('play');
    // The element itself loops: the browser wraps it, and the clip is made forward then backward, so no jump.
    const loops = clip.getAttribute('loop') !== null || (clip as unknown as { loop?: boolean }).loop === true;
    expect(loops, 'the clip element loops').toBe(true);
    act(() => clip.fire('canplaythrough'));
    expect(phase()).toBe('starting');
    expect(clip.calls.at(-1)).toBe('play');
    expect(clip.getAttribute('data-front-shown')).toBeNull();
    act(() => clip.present());
    expect(phase()).toBe('playing');
    expect(clip.getAttribute('data-front-shown')).toBe('true');
    // Playing, no clock runs at all: no rest is waiting to take it off the screen.
    expect(clock.pending()).toEqual([]);
    // Minutes go by with frames presented: still playing, still shown, asked to play once, never paused.
    for (let second = 0; second < 120; second++) {
      act(() => clip.present());
      act(() => clock.advance(1_000));
    }
    expect([phase(), clip.getAttribute('data-front-shown')]).toEqual(['playing', 'true']);
    expect(clip.calls.filter((call) => call === 'play').length).toBe(1);
    expect(clip.calls.slice(clip.calls.indexOf('play'))).not.toContain('pause');
    // An end event (a browser that ignores `loop`) changes nothing in the rules: nothing listens for it.
    act(() => clip.fire('ended'));
    expect([phase(), clip.getAttribute('data-front-shown')]).toEqual(['playing', 'true']);
  });

  test('a stall, a refusal or an error leaves the still: the element goes, its decoder is let go, and the address is not asked again', async () => {
    draw(LIVE);
    const clip = film();
    act(() => clip.fire('canplaythrough'));
    // No frame in time after asking it to play: given up.
    act(() => clock.advance(CLIP_STALL_MS));
    expect(clip.parentNode).toBeNull();
    expect(clip.calls.slice(-2)).toEqual(['pause', 'load']);
    expect(clip.getAttribute('src')).toBeNull();
    expect(refusedClips.has(MOTION)).toBe(true);
    // Drawn again on the next turn of the page: the still alone, no second request.
    act(() => root.render(createElement(LeadPhoto, { shown: STILL, coming: null, onOpen: () => {} })));
    draw(LIVE);
    expect(videos.length).toBe(1);

    // What the Pi does with a clip it cannot decode: play() resolves, the time runs on, frames are "presented", no
    // error fires, and the picture is 0 by 0. It is never shown, and it is given up on its deadline.
    refusedClips.clear();
    draw(STILL);
    draw(LIVE);
    const blank = film();
    act(() => blank.fire('canplaythrough'));
    await flush();
    for (let i = 0; i < 5; i++) {
      act(() => { blank.currentTime += 0.4; blank.fire('timeupdate'); blank.present(0, 0); });
      expect([blank.getAttribute('data-front-clip-phase'), blank.getAttribute('data-front-shown')]).toEqual(['starting', null]);
    }
    act(() => blank.fire('playing'));
    expect(blank.getAttribute('data-front-shown')).toBeNull();
    act(() => clock.advance(CLIP_STALL_MS));
    expect(blank.parentNode).toBeNull();
    expect(refusedClips.has(MOTION)).toBe(true);
    draw(STILL);
    draw(LIVE);
    expect(film()).toBe(blank);

    // A real picture reported on `playing` or `timeupdate` counts as well as one on a presented frame.
    refusedClips.clear();
    draw(STILL);
    draw(LIVE);
    const late = film();
    act(() => late.fire('canplaythrough'));
    late.videoWidth = 1440;
    late.videoHeight = 1920;
    act(() => late.fire('timeupdate'));
    expect(late.getAttribute('data-front-shown')).toBe('true');
    // The one stable mark the Pi reads the clip by after release.
    expect(late.getAttribute('data-front-clip')).toBe('');

    // A 404 or a codec the Pi cannot decode is the element's own error.
    refusedClips.clear();
    draw(STILL);
    draw(LIVE);
    act(() => film().fire('error'));
    expect(film().parentNode).toBeNull();
    // A refusal to play (not a pause cutting it short) fails it too; a pause cutting it short does not.
    refusedClips.clear();
    draw(STILL);
    draw(LIVE);
    const refused = film();
    refused.playAnswer = () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    act(() => refused.fire('canplaythrough'));
    await flush();
    expect(refused.parentNode).toBeNull();
    refusedClips.clear();
    draw(STILL);
    draw(LIVE);
    const cut = film();
    cut.playAnswer = () => Promise.reject(Object.assign(new Error('cut'), { name: 'AbortError' }));
    act(() => cut.fire('canplaythrough'));
    await flush();
    expect(cut.parentNode).not.toBeNull();
    expect(cut.getAttribute('data-front-clip-phase')).toBe('starting');
  });

  test('holds for Pat and for a page turn, keeping its frame, and goes on after; the coming print draws no clip', () => {
    draw(LIVE);
    const clip = film();
    act(() => clip.fire('canplaythrough'));
    act(() => clip.present());
    expect(phase()).toBe('playing');
    // Pat is up: paused where it is, still on screen, no clock running.
    draw(LIVE, null, true);
    expect([clip.calls.at(-1), phase(), clip.getAttribute('data-front-shown'), clip.getAttribute('data-front-held')]).toEqual(['pause', 'playing', 'true', 'true']);
    expect(clock.pending()).toEqual([]);
    // She is gone: it plays on.
    draw(LIVE, null, false);
    expect(clip.calls.at(-1)).toBe('play');
    // A turn: held the same way, and the print coming in draws only its still.
    draw(LIVE, { slide: slide(3), motion: '/api/panel/m/pensieve/motion/made-up-clip-two' });
    expect(clip.calls.at(-1)).toBe('pause');
    expect(clip.getAttribute('data-front-held')).toBe('true');
    expect(videos.length).toBe(1);
  });

  test('reduced motion: no clip is drawn, and the still drifts alone', async () => {
    draw(LIVE);
    expect(videos.length, 'the same mount draws the clip with motion allowed').toBe(1);
    act(() => root.unmount());
    dom.restore();
    await mount(true);
    draw(LIVE);
    expect(videos.length).toBe(0);
    expect(dom.container.children[0]!.getAttribute('data-front-lead')).toBe('');
  });

  test('holding during loading pauses the load deadline, and an expired cooldown retries without remounting', () => {
    // Starting held while loading: no deadline runs while Pat holds the wall.
    draw(LIVE, null, true);
    const heldClip = film();
    expect(phase()).toBe('loading');
    expect(clock.pending()).toEqual([]);
    act(() => clock.advance(CLIP_LOAD_MS * 2));
    expect(heldClip.parentNode).not.toBeNull();
    expect(refusedClips.has(MOTION)).toBe(false);

    // Let go: loading clock starts; hold again mid-load pauses it again; unholding restarts it.
    draw(LIVE, null, false);
    expect(clock.pending()).toEqual([CLIP_LOAD_MS]);
    act(() => clock.advance(CLIP_LOAD_MS / 2));
    draw(LIVE, null, true);
    expect(clock.pending()).toEqual([]);
    act(() => clock.advance(CLIP_LOAD_MS * 2));
    expect(heldClip.parentNode).not.toBeNull();

    // Unhold and let the loading deadline expire -> clip fails and enters cooldown.
    draw(LIVE, null, false);
    expect(clock.pending()).toEqual([CLIP_LOAD_MS]);
    act(() => clock.advance(CLIP_LOAD_MS));
    expect(heldClip.parentNode).toBeNull();
    expect(refusedClips.has(MOTION)).toBe(true);
    expect(videos.length).toBe(1);

    // Without unmounting or remounting LeadPhoto, advancing past the 10-minute cooldown retries automatically.
    act(() => clock.advance(CLIP_RETRY_AFTER_MS - 1));
    expect(videos.length).toBe(1);
    act(() => clock.advance(1));
    expect(videos.length).toBe(2);
    expect(phase()).toBe('loading');
  });

  test('calls onClipFailed right after recording refusedClips on error or 0x0 stall', () => {
    const failed: string[] = [];
    act(() => root.render(createElement(LeadPhoto, { shown: LIVE, coming: null, held: false, onOpen: () => {}, onClipFailed: (src) => { failed.push(src); } })));
    act(() => film().fire('error'));
    expect(refusedClips.has(MOTION)).toBe(true);
    expect(failed).toEqual([MOTION]);

    refusedClips.clear();
    failed.length = 0;
    draw(STILL);
    act(() => root.render(createElement(LeadPhoto, { shown: LIVE, coming: null, held: false, onOpen: () => {}, onClipFailed: (src) => { failed.push(src); } })));
    const blank = film();
    act(() => blank.fire('canplaythrough'));
    act(() => blank.present(0, 0));
    act(() => clock.advance(CLIP_STALL_MS));
    expect(refusedClips.has(MOTION)).toBe(true);
    expect(failed).toEqual([MOTION]);
  });
});
