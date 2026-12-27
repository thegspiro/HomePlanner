/**
 * The note board's Send (client/src/wall/note/SendNote.tsx, send-flow.ts, send-calls.ts): who it offers, what each
 * tap asks of the house, and what the sheet says. Made-up names only.
 */
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { NotePerson } from '../client/src/api.ts';
import { askRequest } from '../client/src/wall/note/send-calls.ts';
import { answered, offWords, sentWords, slipWords, type SendAsk, type SendState } from '../client/src/wall/note/send-flow.ts';
import { SendNote, SendSheet } from '../client/src/wall/note/SendNote.tsx';
import { canPrintDraft, composePayload, printHint, printWords } from '../client/src/screens/Owlery.tsx';
import { losesLetters } from '../server/printer/receipt.ts';
import { line, source } from './wall-note-rig.ts';

const MAYA: NotePerson = { user_id: 'user_maya', name: 'Maya', next: { day: 'tomorrow', time: '6:30 AM' } };
const ALEX: NotePerson = { user_id: 'user_alex', name: 'Alex', next: null };
const SAM: NotePerson = { user_id: 'user_sam', name: 'Sam', next: { day: 'waiting', time: null } };
const person = (one: NotePerson) => ({ kind: 'person', person: one }) as const;
const all = { kind: 'everyone', people: [MAYA, ALEX, SAM] } as const;
const sheet = (state: SendState) => renderToStaticMarkup(createElement(SendSheet, {
  state, strokes: [line('lineAAAA1')], onAsk: () => {}, onState: () => {}, onClose: () => {}, onTouch: () => {},
}));
const labels = (html: string) => [...html.matchAll(/<button[^>]*class="wall-pr-done[^"]*"[^>]*>([^<]+)</g)].map((m) => m[1]);

describe('the button', () => {
  const button = (strokes: number, owed: number) => renderToStaticMarkup(createElement(SendNote, {
    note: { strokes: Array.from({ length: strokes }, (_, i) => line(`lineAAAA${i}`)), owed },
  }));
  test('it says why it waits: nothing written, or a line still on its way', () => {
    expect(button(0, 0)).toMatch(/data-note-send="" disabled=""[^]*nothing to send/);
    expect(button(1, 1)).toMatch(/data-note-send="" disabled=""[^]*wait, still saving/);
    expect(button(1, 0)).toContain('print it for someone');
    expect(button(1, 0)).not.toContain('disabled');
  });
});

describe('what is said', () => {
  test('under each name, when their slip prints', () => {
    expect([MAYA, ALEX, SAM].map(slipWords)).toEqual(['tomorrow 6:30 AM', 'morning slip is off', 'slip waiting to print']);
  });
  test('once sent', () => {
    expect(sentWords(person(MAYA)).title).toBe('Maya gets it tomorrow at 6:30 AM');
    expect(sentWords(person(ALEX)).title).toBe("Alex gets it on the first slip after it's turned on");
    expect(sentWords(all).body).toBe("Maya tomorrow at 6:30 AM. Alex on the first slip after it's turned on. Sam on the slip waiting to print.");
  });
  test('while a slip is off', () => {
    expect(offWords(person(ALEX))).toEqual({ title: "Alex's morning slip is off", body: "Print the note by itself now, or later on the first slip after it's turned on." });
    expect(offWords(all).body).toBe("Print the note for everyone now, or send it to each next slip and keep it for Alex until it's turned on.");
  });
});

describe('the sheet', () => {
  test('the picker shows the note, each person and everyone; one person alone is offered no Everyone', () => {
    const html = sheet({ step: 'pick', people: [MAYA, ALEX] });
    expect([...html.matchAll(/data-send-to="([^"]+)"/g)].map((m) => m[1])).toEqual(['user_maya', 'user_alex', 'everyone']);
    expect(html).toContain('The note stays on the wall too.');
    expect(sheet({ step: 'pick', people: [MAYA] })).not.toContain('everyone');
  });
  test('a household past two rows is shown in pages, with Everyone on each', () => {
    const many = (n: number) => sheet({ step: 'pick', people: Array.from({ length: n }, (_, i) => ({ ...MAYA, user_id: `user_${i}` })) });
    const places = (html: string) => [...html.matchAll(/data-send-(?:to|more)="/g)].length;
    expect(places(many(11))).toBe(12);
    expect(many(11)).not.toContain('data-send-more');
    for (const n of [12, 13, 25]) {
      expect(places(many(n))).toBe(12);
      expect(many(n)).toContain('data-send-to="everyone"');
    }
    expect(many(25)).toContain('page 1 of 3');
  });
  test('each answer offers what can still be done', () => {
    expect(labels(sheet({ step: 'off', to: person(ALEX) }))).toEqual(['Cancel', 'Print it later', 'Print it now']);
    expect(labels(sheet({ step: 'sent', id: 'send_0001', to: person(MAYA) }))).toEqual(['Take it back', 'Print it now', 'Done']);
    expect(labels(sheet({ step: 'printing', to: person(MAYA) }))).toEqual(['Done']);
    expect(labels(sheet({ step: 'failed', reason: null, again: { kind: 'load' } }))).toEqual(['Close', 'Try again']);
    expect(sheet({ step: 'closed' })).toBe('');
  });
});

describe('asking the house', () => {
  const send: SendAsk = { kind: 'send', id: 'send_0001', to: person(MAYA), now: false };
  test('each ask is one request', () => {
    expect(askRequest({ kind: 'load' })).toEqual({ path: '/api/panel/print/notes', body: null });
    expect(askRequest(send).body).toEqual({ id: 'send_0001', to: 'user_maya', now: false });
    expect(askRequest({ ...send, to: all }).body).toMatchObject({ to: 'everyone' });
    expect(askRequest({ kind: 'back', id: 'send_0001' }).path).toBe('/api/panel/print/notes/send_0001/back');
  });
  test('an unheard house is asked again under the same id; a refusal is not', () => {
    expect(answered(send, { ok: false, status: null, reason: null })).toEqual({ step: 'failed', reason: null, again: send });
    expect(answered(send, { ok: false, status: 400, reason: 'no' })).toEqual({ step: 'failed', reason: 'no', again: null });
    expect(answered({ kind: 'back', id: 'send_0001' }, { ok: false, status: 404, reason: 'no such note' })).toEqual({ step: 'back' });
  });
  test('a sent note says the time the house answered, not the one first shown', () => {
    const now: NotePerson = { ...MAYA, next: { day: 'today', time: '6:45 PM' } };
    expect(answered(send, { ok: true, people: [now] })).toEqual({ step: 'sent', id: 'send_0001', to: person(now) });
    expect(answered({ ...send, now: true }, { ok: true, people: [now] })).toMatchObject({ step: 'printing' });
  });
});

test('the sheet holds the wall, and its styles use tokens only', () => {
  expect(source('client/src/wall/note/SendNote.tsx')).toContain("useWallHold(open, 'sending the note', touches);");
  expect(source('client/src/wall/note/wall-note.css').split('---------- Send:')[1]).not.toMatch(/#[0-9a-f]{3,8}\b|transition/i);
});

describe('a letter\'s "print it too"', () => {
  test('it says when the reader\'s slip prints, and is not offered for someone who cannot get one', () => {
    const slips = [MAYA, ALEX, SAM];
    expect(printWords('user_maya', slips)).toBe("Maya's next one prints tomorrow at 6:30 AM.");
    expect(printWords('user_alex', slips)).toBe("Alex's morning slip is off, so it waits for the first one after it's turned on.");
    expect(printWords('user_sam', slips)).toContain('waiting for the printer now');
    expect(printWords('everyone', slips)).toContain('A copy for each');
    expect([printWords('user_guest', slips), printWords('everyone', []), printWords('', slips)]).toEqual([null, null, null]);
  });
  test('the letter asks for paper only when ticked, and never for a voice alone', () => {
    const voice = { media_id: 'm1', seconds: 3 } as never;
    expect(composePayload('user_maya', 'Hi', [], [], null, [], [0, 0], true).print).toBe(true);
    expect(composePayload('user_maya', 'Hi', [], [], null)).not.toHaveProperty('print');
    expect(composePayload('user_maya', '', [], [], voice, [], [0, 0], true)).not.toHaveProperty('print');
  });
});

describe('what the composer says a letter loses on paper', () => {
  const voice = { media_id: 'media_1', seconds: 4 } as Parameters<typeof printHint>[3];
  const stroke = { p: [[0, 0], [1, 1]] as [number, number][] };
  test('a voice alone cannot be ticked; words or a drawing beside it can', () => {
    expect(canPrintDraft('  ', [])).toBe(false);
    expect(printHint('Soon.', ' ', [], voice)).toContain("can't be printed");
    for (const [text, strokes] of [['Hi', []], ['', [stroke]]] as const) {
      expect(canPrintDraft(text, strokes)).toBe(true);
      expect(printHint('Soon.', text, strokes, voice)).toBe('Soon. Anyone at the printer can read it. Your voice stays in the Owlery.');
    }
  });
  test('it warns of exactly the words the slip would print as ?', () => {
    for (const text of ['Plain?', 'Café “Noël” — 48°… • ½ ß æ Ø\u00a0\n\tok', 'また', 'Привет', 'Love ❤️', 'x\u200dy', '€5', 'ﬁne']) {
      expect([text, printHint('Soon.', text, [], null).includes('print as ?')]).toEqual([text, losesLetters(text)]);
    }
  });
});
