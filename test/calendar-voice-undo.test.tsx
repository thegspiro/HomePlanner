/**
 * The wall's side of Pat's voice add, release H3 (run ISA
 * wall-kit F7 ISC-63, F13 ISC-124), and the Add page's
 * "Put a face on it" chips (F1 ISC-12, F7 ISC-61; approved mockup
 * beats-5-add-event). The rules are pure and driven here; the cards are
 * rendered as markup. Every name and title is made up.
 */

import { describe, expect, setSystemTime, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarVoiceAdd, WallPerson } from '../client/src/api.ts';
import { WallFacesProvider } from '../client/src/wall/people/faces.tsx';
import { chipPeople, namedInTitle, withPerson } from '../client/src/wall/views/add-event/face-chips.ts';
import { FaceChips } from '../client/src/wall/views/add-event/FaceChips.tsx';
import {
  ANSWER_MS, EMPTY_DESK, KEPT_MS, NO_UNDO, UNDO_GUARD_MS, deskCard, deskTicked, drainShare, offerArrived, secondsLeft, ticked, undoAnswered, undoTapped,
  type VoiceDesk, type VoiceUndo,
} from '../client/src/wall/views/add-event/voice-undo.ts';
import { READY, VoiceUndoCard, VoiceUndoLayer, type VoiceUndoCalls } from '../client/src/wall/views/add-event/VoiceUndo.tsx';
import { TimersShow } from '../client/src/wall/timers/Timers.tsx';
import { initialTimersState, type TimersState } from '../client/src/wall/timers/model.ts';
import type { WallHold, WallPanel } from '../client/src/wall/contract.ts';
import { WallHoldContext } from '../client/src/wall/hold.ts';
import { installTinyDom } from './fixtures/tiny-dom.ts';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const T = Date.parse('2026-11-22T20:30:00Z');
const offer = (id = 'family:b0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', title = 'Pancake picnic at the lake'): CalendarVoiceAdd => ({
  id, until: new Date(T + 60_000).toISOString(),
  event: {
    id, feed: 'family', title, all_day: false, start: '2026-11-28T15:00:00.000Z', end: '2026-11-28T16:00:00.000Z',
    start_date: null, end_date: null, days: ['2026-11-28'], start_label: '9:00 AM', end_label: '10:00 AM', added_by: { name: 'Someone' },
  },
});
const PEOPLE: WallPerson[] = [
  { id: 'p-1', name: 'Papa', names: ['Papa'], face: null },
  { id: 'g-1', name: 'Alma', names: ['Alma', 'Ally'], face: '/api/panel/m/pensieve/face/g-1?v=1' },
  { id: 'g-2', name: 'Beatrix', names: ['Beatrix'], face: null },
  { id: 'g-3', name: 'Cora', names: ['Cora'], face: null },
];
const FAMILY = PEOPLE.map(({ id, name }) => ({ id, name }));

const desk = (o = offer()) => offerArrived(EMPTY_DESK, o, T);
const cardOf = (d: VoiceDesk) => d.card as Exclude<VoiceUndo, { kind: 'none' }>;

describe('the Undo card, counted by the wall (ISC-63)', () => {
  test('a new offer opens the card with ten seconds; the same offer again, or none, does not', () => {
    const open = desk();
    expect(open.card).toMatchObject({ kind: 'open', drawnAt: T });
    expect(secondsLeft(open.card, T)).toBe(10);
    expect(drainShare(open.card, T)).toBe(1);
    expect(offerArrived(open, offer(), T + 500)).toBe(open);
    expect(offerArrived(EMPTY_DESK, null, T)).toBe(EMPTY_DESK);
  });

  test("the wall never reads the server's until against its own clock: an offer whose until is behind the wall still opens (review S7)", () => {
    // A wall clock a minute ahead of the server sees every `until` as past; the server already withholds a closed offer.
    const opened = offerArrived(EMPTY_DESK, { ...offer(), until: new Date(T - 60_000).toISOString() }, T);
    expect(opened.card).toMatchObject({ kind: 'open', drawnAt: T });
    expect(offerArrived(EMPTY_DESK, { ...offer(), until: 'not a time' }, T).card.kind).toBe('open');
  });

  test('the count runs to zero at ten seconds, says it is kept for a beat, then goes', () => {
    const open = desk();
    expect(secondsLeft(open.card, T + 9_100)).toBe(1);
    expect(deskTicked(open, T + 9_100)).toBe(open);
    const kept = deskTicked(open, T + 10_000);
    expect(kept.card).toMatchObject({ kind: 'kept', until: T + 10_000 + KEPT_MS });
    expect(deskTicked(kept, T + 10_000 + KEPT_MS).card).toBe(NO_UNDO);
  });

  test('a second offer while the first card is up waits, then gets its own whole count when the first has gone (review S6)', () => {
    const second = offer('family:b0bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'Second picnic');
    const first = desk();
    // While counting: the first card keeps its count, and the second waits.
    const both = offerArrived(first, second, T + 3_000);
    expect(both.card).toBe(first.card);
    expect(both.waiting.map((o) => o.id)).toEqual([second.id]);
    // While busy: the same.
    const busy = deskCard(first, offer().id, (card) => undoTapped(card, T + 2_000));
    expect(busy.card.kind).toBe('busy');
    const waiting = offerArrived(busy, second, T + 3_000);
    expect(waiting.card).toBe(busy.card);
    expect(waiting.waiting).toHaveLength(1);
    // A read of the same second offer again adds nothing.
    expect(offerArrived(both, second, T + 4_000)).toBe(both);
    // The first runs out, is kept for a beat, goes; the second opens then, with ten seconds of its own.
    const kept = deskTicked(both, T + 10_000);
    expect(kept.card.kind).toBe('kept');
    const next = deskTicked(kept, T + 10_000 + KEPT_MS);
    expect(next.card).toMatchObject({ kind: 'open', drawnAt: T + 10_000 + KEPT_MS, offer: { id: second.id } });
    expect(next.waiting).toEqual([]);
    expect(secondsLeft(next.card, T + 10_000 + KEPT_MS)).toBe(10);
    // And once both have gone, neither comes back.
    expect(offerArrived(next, offer(), T + 20_000)).toBe(next);
  });

  test("a tap in the card's first second does nothing; from one second on Undo is taken, and the count is the same ten seconds (N1)", () => {
    const open = desk().card;
    expect(UNDO_GUARD_MS).toBe(1_000);
    for (const after of [0, 1, 500, 999]) expect(undoTapped(open, T + after)).toBe(open);
    expect(undoTapped(open, T + 1_000).kind).toBe('busy');
    expect(undoTapped(open, T + 9_999).kind).toBe('busy');
    expect(undoTapped(open, T + 10_000)).toBe(open);
    expect(secondsLeft(open, T + 500)).toBe(10);
    expect(drainShare(open, T + 5_000)).toBe(0.5);
  });

  test('Undo is taken only inside the count; its answer is said in words and the card goes after a beat', () => {
    const open = desk().card;
    expect(undoTapped(open, T + 10_000)).toBe(open);
    const busy = undoTapped(open, T + 4_000);
    expect(busy.kind).toBe('busy');
    expect(undoTapped(busy, T + 4_100)).toBe(busy);
    const undone = undoAnswered(busy, { state: 'removed', words: 'Removed from the family calendar.' }, T + 5_000);
    expect(undone).toMatchObject({ kind: 'answered', result: 'undone', words: 'Undone. It is off the family calendar.', until: T + 5_000 + ANSWER_MS });
    const refused = undoAnswered(busy, { state: 'not_removed', words: 'Undo has closed. A parent can remove it from Add event.' }, T + 5_000);
    expect(refused).toMatchObject({ result: 'kept', words: 'Undo has closed. A parent can remove it from Add event.' });
    // No answer at all (it was lost) is not known: never told as still on the calendar (digest #33, ISA line 3931).
    expect(undoAnswered(busy, null, T + 5_000)).toMatchObject({ result: 'unsure', words: expect.stringContaining('may be off the calendar') });
    expect(undoAnswered(busy, { state: 'not_sure', words: 'Not sure it was removed. Look again in a minute.' }, T + 5_000))
      .toMatchObject({ result: 'unsure', words: 'Not sure it was removed. Look again in a minute.' });
  });

  test('the card shows the event, whose faces it wears, and the seconds left in words', () => {
    const open = cardOf(offerArrived(EMPTY_DESK, offer('family:b0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', "Alma's pancake picnic"), T));
    const html = renderToStaticMarkup(createElement(WallFacesProvider, { people: PEOPLE, children: createElement(VoiceUndoCard, { state: open, now: T + 3_200, onUndo: () => undefined }) }));
    expect(READY).toBe(true);
    expect(html).toContain('Pat added it to the family calendar');
    expect(html).toContain('Alma&#x27;s pancake picnic');
    expect(html).toContain('Saturday 28 November · 9:00 AM – 10:00 AM');
    expect(html).toContain('Undo for 7 more seconds');
    expect(html).toMatch(/<button type="button" class="wall-voice-undo-btn" data-voice-undo-button=""[^>]*>.*Undo<\/button>/s);
    expect(html).toContain('data-event-faces="g-1"');
    expect(html).toContain('data-person-face=""');
  });

  test('undone is said in a word and the title is struck; "not sure" and "still on" are their own words, unstruck; a kept card has no Undo button', () => {
    const busy = undoTapped(desk().card, T + 1_000);
    const draw = (state: VoiceUndo) => renderToStaticMarkup(createElement(VoiceUndoCard, { state: state as Exclude<VoiceUndo, { kind: 'none' }>, now: T + 2_000, onUndo: () => undefined }));
    const undone = draw(undoAnswered(busy, { state: 'removed', words: '' }, T + 2_000));
    expect(undone).toContain('>Undone<');
    expect(undone).toContain('data-struck="true"');
    expect(undone).not.toContain('data-voice-undo-button');
    // Review S8: an Undo whose answer is "not sure" says so, and is not told as still on the calendar.
    const unsure = draw(undoAnswered(busy, { state: 'not_sure', words: 'Not sure it was removed. Look again in a minute.' }, T + 2_000));
    expect(unsure).toContain('>Not sure it was removed<');
    expect(unsure).not.toContain('Still on the family calendar');
    expect(unsure).not.toContain('data-struck');
    const still = draw(undoAnswered(busy, { state: 'not_removed', words: 'It changed on a phone. Look again.' }, T + 2_000));
    expect(still).toContain('>Still on the family calendar<');
    expect(still).not.toContain('data-struck');
    const kept = draw(ticked(desk().card, T + 10_000));
    expect(kept).toContain('Saved for good');
    expect(kept).not.toContain('data-voice-undo-button');
  });

  test('the shell mounts the card once and reads the panel the moment Pat\'s turn ends (ISC-124)', () => {
    const page = source('client/src/wall/WallPage.tsx');
    expect(page.match(/<VoiceUndoLayer panel=\{panel\} reload=\{reload\} \/>/g)).toHaveLength(1);
    expect(page).toMatch(/if \(patWasActive\.current && !pat\.active\) void reader\.read\(\);/);
  });

  test('the card\'s stylesheet: no text under 20 px, tokens only, no colour changes over time, and its place clear of the timers\' card', () => {
    const css = source('client/src/wall/views/add-event/wall-voice-undo.css');
    const sizes = [...css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(5);
    expect(sizes.filter((size) => size < 20)).toEqual([]);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(css).not.toMatch(/transition:[^;]*(background|color|border)/);
    // Review S5: the timers' "Timer set" card is at the top of the stage at z 110; this card sits at the foot, under z 110.
    const card = /\.wall-voice-undo \{([^}]*)\}/.exec(css)![1]!;
    expect(card).toMatch(/bottom: 40px/);
    expect(card).not.toMatch(/\btop:/);
    expect(Number(/z-index: (\d+)/.exec(card)![1])).toBeLessThan(110);
    expect(source('client/src/wall/wall-timers.css')).toMatch(/\.wall-timer-pop \{[^}]*z-index: 110; top: 150px;/);
  });
});

describe('the Undo layer, rendered and driven (review T7, S6)', () => {
  /** A tiny DOM with the layer's clock in the test's hands: each `tick` runs the card's 250 ms timer once. */
  async function mountLayer(answer: (id: string) => Promise<{ state: string; words: string }> = async () => ({ state: 'removed', words: '' })) {
    const intervals = new Map<number, () => void>();
    let nextTimer = 0;
    const dom = installTinyDom({
      setInterval: (fn: () => void) => { nextTimer += 1; intervals.set(nextTimer, fn); return nextTimer; },
      clearInterval: (id: number) => { intervals.delete(id); },
    });
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react');
    const root = createRoot(dom.container as unknown as HTMLElement);
    const shown: string[] = [];
    const undone: string[] = [];
    let reloads = 0;
    let currentVoice: CalendarVoiceAdd | null = null;
    let currentTimers: TimersState = initialTimersState(T);
    let shownAnswer: (id: string) => Promise<unknown> = async (id) => ({ id, until: new Date(T + 12_000).toISOString() });
    // The shell's one hold, recording every reason taken and not yet released.
    const holds = new Map<number, string>();
    let nextHold = 0;
    const wallHold: WallHold = {
      hold: (reason) => { nextHold += 1; const id = nextHold; holds.set(id, reason); return Object.assign(() => { holds.delete(id); }, { touch: () => undefined }); },
      held: () => holds.size > 0,
      subscribe: () => () => undefined,
    };
    const calls: VoiceUndoCalls = {
      shown: (id) => { shown.push(id); return shownAnswer(id); },
      undo: (id) => { undone.push(id); return answer(id); },
    };
    const panelWith = (voice: CalendarVoiceAdd | null) => ({ blocks: { calendar: { voice_add: voice } } }) as unknown as WallPanel;
    const render = async () => {
      await act(async () => {
        root.render(createElement(TimersShow, {
          state: currentTimers,
          children: createElement(WallHoldContext.Provider, {
            value: wallHold,
            children: createElement(VoiceUndoLayer, { panel: panelWith(currentVoice), reload: async () => { reloads += 1; }, calls }),
          }),
        }));
        await new Promise((r) => setTimeout(r, 0));
      });
    };
    // Each read waits out the promises it started (`shown`), inside act, as a real read of the panel would.
    const read = (voice: CalendarVoiceAdd | null) => { currentVoice = voice; return render(); };
    const setAlarm = (on: boolean) => {
      currentTimers = on
        ? {
            ...initialTimersState(T),
            ringing: {
              timers: [{ id: 't1', name: 'Pasta', totalSeconds: 60, endsAt: T }],
              startedAt: T, stopAsked: false, stopOwed: false, heard: false, rungByPage: [],
            },
          }
        : initialTimersState(T);
      return render();
    };
    const at = async (ms: number) => {
      setSystemTime(new Date(ms));
      await act(async () => { for (const fn of [...intervals.values()]) fn(); });
    };
    const card = () => dom.container.querySelector('div.wall-voice-undo');
    const title = () => card()?.querySelector('b.wall-voice-undo-title')?.textContent ?? null;
    const tap = async () => {
      const button = dom.container.querySelector('button.wall-voice-undo-btn')!;
      const props = Object.entries(button).find(([key]) => key.startsWith('__reactProps$'))![1] as { onClick: () => void };
      await act(async () => { props.onClick(); await new Promise((r) => setTimeout(r, 0)); });
    };
    const done = async () => { await act(() => { root.unmount(); }); dom.restore(); setSystemTime(); };
    return { read, setAlarm, at, card, title, tap, done, shown, undone, holding: () => [...holds.values()], reloads: () => reloads, refuseShown: (f: typeof shownAnswer) => { shownAnswer = f; } };
  }

  test('one `shown` per offer, Undo sends that offer\'s id, and an id seen once never opens again', async () => {
    setSystemTime(new Date(T));
    const layer = await mountLayer();
    try {
      await layer.read(null);
      expect(layer.card()).toBeNull();
      await layer.read(offer());
      expect(layer.card()?.getAttribute('data-voice-undo')).toBe('open');
      expect(layer.title()).toBe('Pancake picnic at the lake');
      // The panel is read again with the same offer: no second `shown`, no new count.
      await layer.at(T + 2_000);
      await layer.read({ ...offer(), until: new Date(T + 14_000).toISOString() });
      expect(layer.shown).toEqual([offer().id]);
      await layer.tap();
      expect(layer.undone).toEqual([offer().id]);
      expect(layer.card()?.getAttribute('data-voice-undo')).toBe('answered');
      expect(layer.card()?.getAttribute('data-undone')).toBe('true');
      expect(layer.reloads()).toBe(1);
      // The answer's beat ends and the card goes; the same id read again never reopens it.
      await layer.at(T + 2_000 + ANSWER_MS + 1);
      expect(layer.card()).toBeNull();
      await layer.read(null);
      await layer.read(offer());
      expect(layer.card()).toBeNull();
      expect(layer.shown).toEqual([offer().id]);
    } finally {
      await layer.done();
    }
  });

  test('a second voice add while the first card is up gets its own card after the first clears; neither is lost', async () => {
    setSystemTime(new Date(T));
    const layer = await mountLayer();
    const second = offer('family:b0bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'Second picnic');
    try {
      await layer.read(offer());
      await layer.at(T + 3_000);
      await layer.read(second);
      // The first keeps its card and its count; the second is not shown to the server until its own card draws.
      expect(layer.title()).toBe('Pancake picnic at the lake');
      expect(layer.card()?.textContent).toContain('Undo for 7 more seconds');
      expect(layer.shown).toEqual([offer().id]);
      await layer.at(T + 10_000);
      expect(layer.card()?.getAttribute('data-voice-undo')).toBe('kept');
      await layer.at(T + 10_000 + KEPT_MS);
      expect(layer.title()).toBe('Second picnic');
      expect(layer.card()?.getAttribute('data-voice-undo')).toBe('open');
      expect(layer.card()?.textContent).toContain('Undo for 10 more seconds');
      expect(layer.shown).toEqual([offer().id, second.id]);
      await layer.at(T + 10_000 + KEPT_MS + UNDO_GUARD_MS);
      await layer.tap();
      expect(layer.undone).toEqual([second.id]);
    } finally {
      await layer.done();
    }
  });

  test('Undo tapped while a newer voice add waits removes the one on the card, never the newest the panel offers (review T3, T7)', async () => {
    setSystemTime(new Date(T));
    const layer = await mountLayer();
    const second = offer('family:b0bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'Second picnic');
    try {
      await layer.read(offer());
      await layer.read(second);
      await layer.at(T + 1_000);
      await layer.tap();
      expect(layer.undone).toEqual([offer().id]);
      expect(layer.card()?.getAttribute('data-undone')).toBe('true');
      expect(layer.title()).toBe('Pancake picnic at the lake');
      await layer.at(T + 1_000 + ANSWER_MS);
      expect(layer.title()).toBe('Second picnic');
      expect(layer.shown).toEqual([offer().id, second.id]);
    } finally {
      await layer.done();
    }
  });

  test('a refused `shown` takes the card down, since its Undo can no longer act; an Undo answered "not sure" says so', async () => {
    setSystemTime(new Date(T));
    const layer = await mountLayer(async () => ({ state: 'not_sure', words: 'Not sure it was removed. Look again in a minute.' }));
    try {
      layer.refuseShown(async () => { throw Object.assign(new Error('Undo has closed'), { status: 409 }); });
      await layer.read(offer());
      await layer.at(T + 100);
      expect(layer.card()).toBeNull();
      layer.refuseShown(async () => { throw new TypeError('the network went away'); });
      const second = offer('family:b0bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'Second picnic');
      await layer.read(second);
      await layer.at(T + 200);
      // A shown that never reached the Burrow leaves the card up: the server's own window still stands.
      expect(layer.title()).toBe('Second picnic');
      await layer.at(T + 100 + UNDO_GUARD_MS);
      await layer.tap();
      expect(layer.card()?.textContent).toContain('Not sure it was removed');
      expect(layer.card()?.textContent).not.toContain('Still on the family calendar');
      expect(layer.card()?.getAttribute('data-undone')).toBeNull();
    } finally {
      await layer.done();
    }
  });

  test('an Undo whose answer is lost says it is not sure, never that the event is still on the calendar (digest #33)', async () => {
    for (const lost of [new TypeError('Load failed'), Object.assign(new Error('bad gateway'), { status: 502 })]) {
      setSystemTime(new Date(T));
      const layer = await mountLayer(async () => { throw lost; });
      try {
        await layer.read(offer());
        await layer.at(T + UNDO_GUARD_MS);
        await layer.tap();
        expect(layer.undone).toEqual([offer().id]);
        expect(layer.card()?.getAttribute('data-voice-undo')).toBe('answered');
        expect(layer.card()?.textContent).toContain('Not sure it was removed');
        expect(layer.card()?.textContent).toContain('may be off the calendar');
        expect(layer.card()?.textContent).not.toContain('Still on the family calendar');
        expect(layer.card()?.textContent).not.toContain('still on the calendar');
        expect(layer.card()?.getAttribute('data-undone')).toBeNull();
      } finally {
        await layer.done();
      }
    }
  });

  test("taps on the drawn Undo in the card's first second remove nothing and leave the count running; the next second's tap removes it (N1)", async () => {
    setSystemTime(new Date(T));
    const layer = await mountLayer();
    try {
      await layer.read(offer());
      // A finger already on its way to the keyboard under the card lands at once, then again half a second on.
      for (const after of [0, 500, UNDO_GUARD_MS - 1]) {
        await layer.at(T + after);
        await layer.tap();
        expect(layer.undone).toEqual([]);
        expect(layer.card()?.getAttribute('data-voice-undo')).toBe('open');
        expect(layer.card()?.querySelector('button.wall-voice-undo-btn')?.textContent).toBe('Undo');
      }
      expect(layer.card()?.textContent).toContain('Undo for 10 more seconds');
      expect(layer.reloads()).toBe(0);
      await layer.at(T + UNDO_GUARD_MS);
      expect(layer.card()?.textContent).toContain('Undo for 9 more seconds');
      await layer.tap();
      expect(layer.undone).toEqual([offer().id]);
      expect(layer.card()?.getAttribute('data-undone')).toBe('true');
    } finally {
      await layer.done();
    }
  });

  test('the card holds the wall while it is up, so a new build never reloads under it, and lets go when it has gone', async () => {
    setSystemTime(new Date(T));
    const layer = await mountLayer();
    try {
      await layer.read(null);
      expect(layer.holding()).toEqual([]);
      await layer.read(offer());
      expect(layer.card()?.getAttribute('data-voice-undo')).toBe('open');
      expect(layer.holding()).toEqual(['undo what Pat just added']);
      // Kept for its beat after the count: still one hold, never two.
      await layer.at(T + 10_000);
      expect(layer.card()?.getAttribute('data-voice-undo')).toBe('kept');
      expect(layer.holding()).toEqual(['undo what Pat just added']);
      await layer.at(T + 10_000 + KEPT_MS);
      expect(layer.card()).toBeNull();
      expect(layer.holding()).toEqual([]);
    } finally {
      await layer.done();
    }
  });

  test('while a timer alarm covers the screen, shown does not fire and the 10 s Undo countdown pauses until the alarm clears', async () => {
    setSystemTime(new Date(T));
    const layer = await mountLayer();
    try {
      // Case 1: offer arrives while alarm is already ringing -> no shown, no countdown until alarm clears.
      await layer.setAlarm(true);
      await layer.read(offer());
      expect(layer.shown).toEqual([]);
      expect(layer.card()).toBeNull();
      setSystemTime(new Date(T + 20_000));
      await layer.setAlarm(false);
      expect(layer.shown).toEqual([offer().id]);
      expect(layer.card()?.getAttribute('data-voice-undo')).toBe('open');
      expect(layer.card()?.textContent).toContain('Undo for 10 more seconds');

      // Case 2: alarm triggers 3 s into the countdown, lasts 15 s, then clears -> remaining 7 s are held whole.
      await layer.at(T + 23_000);
      expect(layer.card()?.textContent).toContain('Undo for 7 more seconds');
      await layer.setAlarm(true);
      setSystemTime(new Date(T + 38_000));
      await layer.at(T + 38_000);
      expect(layer.card()?.getAttribute('data-voice-undo')).toBe('open');
      await layer.setAlarm(false);
      expect(layer.card()?.getAttribute('data-voice-undo')).toBe('open');
      expect(layer.card()?.textContent).toContain('Undo for 7 more seconds');
      await layer.at(T + 44_999);
      expect(layer.card()?.getAttribute('data-voice-undo')).toBe('open');
      await layer.at(T + 45_000);
      expect(layer.card()?.getAttribute('data-voice-undo')).toBe('kept');
    } finally {
      await layer.done();
    }
  });
});

describe('"Put a face on it" (ISC-12, ISC-61)', () => {
  const people = chipPeople(FAMILY, PEOPLE);

  test('the chips are the family in the house\'s order, each with the names a title may call them', () => {
    expect(people.map(({ name, names }) => [name, names])).toEqual([['Papa', ['Papa']], ['Alma', ['Alma', 'Ally']], ['Beatrix', ['Beatrix']], ['Cora', ['Cora']]]);
    expect(chipPeople([{ id: 'x', name: 'Delia Fixture' }], [])).toEqual([{ id: 'x', name: 'Delia Fixture', names: ['Delia'] }]);
  });

  test('a tap writes the name in; two names in a row take "and"; one already in, or past the limit, changes nothing', () => {
    const [papa, alma, beatrix, cora] = people as [typeof people[0], typeof people[0], typeof people[0], typeof people[0]];
    expect(withPerson('', alma, people, 120)).toBe('Alma ');
    expect(withPerson('Piano with', beatrix, people, 120)).toBe('Piano with Beatrix ');
    expect(withPerson('Swim for Beatrix ', cora, people, 120)).toBe('Swim for Beatrix and Cora ');
    expect(withPerson('Swim for Beatrix', cora, people, 120)).toBe('Swim for Beatrix and Cora ');
    expect(withPerson("Ally's recital", alma, people, 120)).toBe("Ally's recital");
    expect(withPerson('x'.repeat(118), papa, people, 120)).toBe('x'.repeat(118));
    expect(namedInTitle(withPerson('Swim for Beatrix', cora, people, 120), people)).toEqual(['g-2', 'g-3']);
  });

  test('each chip is a person in a gold ring and their name; one the title names says "in it"', () => {
    const html = renderToStaticMarkup(createElement(WallFacesProvider, { people: PEOPLE,
      children: createElement(FaceChips, { title: "Ally's recital", family: FAMILY, max: 120, onChange: () => undefined }) }));
    expect(html).toContain('>Put a face on it<');
    expect(html.match(/<button type="button" class="wall-add-chip"/g)).toHaveLength(4);
    expect(html).toMatch(/aria-pressed="true" data-in="true">.*?<span>Alma<\/span><em>in it<\/em><\/button>/s);
    expect(html.match(/<em>in it<\/em>/g)).toHaveLength(1);
    // Alma's chosen face is drawn by the person mark; the others wear their letters.
    expect(html.match(/data-person-face=""/g)).toHaveLength(1);
    expect(html).toContain('data-face="letter"');
  });

  test('with no family read yet there are no chips, and with no panel people each chip still wears a letter ring', () => {
    expect(renderToStaticMarkup(createElement(FaceChips, { title: '', family: [], max: 120, onChange: () => undefined }))).toBe('');
    const html = renderToStaticMarkup(createElement(FaceChips, { title: '', family: FAMILY, max: 120, onChange: () => undefined }));
    expect(html.match(/data-face="letter"/g)).toHaveLength(4);
  });

  test('the chips\' styles: 64 px or taller, no text under 20 px, "in it" a word and a heavier line', () => {
    const css = source('client/src/wall/views/add-event/wall-add-event.css');
    const chips = css.slice(css.indexOf('/* ---------- What: "Put a face on it"'));
    expect(chips.length).toBeGreaterThan(200);
    expect(chips).toMatch(/\.wall-add-chip \{[^}]*height: 68px/);
    const sizes = [...chips.matchAll(/font-size:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(1);
    expect(sizes.filter((size) => size < 20)).toEqual([]);
    expect(chips).toMatch(/\.wall-add-chip\[data-in='true'\] \{[^}]*border-width: 4px/);
    // A row too wide drops its label rather than cut a chip off at the stage's edge (FaceChips.tsx measures it).
    expect(chips).toMatch(/\.wall-add-chips\[data-tight='true'\] > \.wall-kit-ask \{ display: none; \}/);
    expect(source('client/src/wall/views/add-event/FaceChips.tsx')).toContain("if (element.scrollWidth > element.clientWidth + 1) element.setAttribute('data-tight', 'true');");
  });
});
