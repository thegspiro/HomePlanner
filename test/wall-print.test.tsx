/**
 * The kitchen wall's Print button (client/src/wall/print/; spec
 * docs/superpowers/specs/2026-12-09-daily-printout-ui-design.md §4): an 80 by 80 place after the Timer control that
 * steps out of the header with the weather, a picker of everyone the panel names, one request a tap, and three
 * answers in the same sheet. Every name here is made up.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WallPerson } from '../client/src/api.ts';
import { WALL_PLACES, wallPlacesOn, wallPlacesToday } from '../client/src/wall/home/places.ts';
import { WallHeader, headerPrintOn } from '../client/src/wall/home/WallHeader.tsx';
import { headerRoom } from '../client/src/wall/weather/HeaderRoom.tsx';
import type { TimersFront } from '../client/src/wall/timers/front.ts';
import * as control from '../client/src/wall/print/PrintControl.tsx';
import { CLOSED, answerStep, printAnswered, printTap, type PrintSheetState } from '../client/src/wall/print/flow.ts';
import { PrintButtonView, PrintSheetView } from '../client/src/wall/print/PrintSheet.tsx';

const MAYA = { id: 'user_maya', name: 'Maya' };
const PEOPLE: WallPerson[] = [
  { id: 'user_alex', name: 'Alex', names: ['Alex'], face: null },
  { id: 'user_maya', name: 'Maya', names: ['Maya'], face: null },
];
const front = (running: number, missed: string | null = null) =>
  ({ running: Array.from({ length: running }, () => ({})), alarm: false, missed } as unknown as TimersFront);
const sheet = (state: PrintSheetState) => renderToStaticMarkup(createElement(PrintSheetView, { state, people: PEOPLE, onTap: () => {}, onTouch: () => {} }));

describe('the place', () => {
  test('switched on, 80 by 80, in the header', () => {
    expect(control.READY).toBe(true);
    expect(wallPlacesOn()).toContain('print');
    expect(WALL_PLACES.print).toMatchObject({ in: 'header', width: 80, height: 80 });
  });

  test('a wall that names nobody draws no Print button', () => {
    const day = '2026-12-12';
    expect(wallPlacesToday(['print'], null, day, undefined, undefined, [])).toEqual([]);
    expect(wallPlacesToday(['print'], null, day, undefined, undefined, null)).toEqual([]);
    expect(wallPlacesToday(['print'], null, day, undefined, undefined, PEOPLE)).toEqual(['print']);
  });

  test('while the house is lost and a timer runs it steps out, as the weather does, so the timers keep their room', () => {
    expect(headerPrintOn(['print'], headerRoom(front(1)), 'Lost the house · last heard 2:00 PM')).toBe(false);
    expect(headerPrintOn(['print'], headerRoom(front(0)), 'Lost the house · last heard 2:00 PM')).toBe(true);
  });

  test('it shares the header with no timer or one; two or more, or the quiet notice, and it steps out', () => {
    expect(headerPrintOn(['print'], headerRoom(front(0)))).toBe(true);
    expect(headerPrintOn(['print'], headerRoom(front(1)))).toBe(true);
    expect(headerPrintOn(['print'], headerRoom(front(2)))).toBe(false);
    expect(headerPrintOn(['print'], headerRoom(front(0, 'Pasta is done')))).toBe(false);
    expect(headerPrintOn([], headerRoom(front(0)))).toBe(false);
  });

  test('the header draws it right after the Timer control', () => {
    const html = renderToStaticMarkup(createElement(WallHeader, { now: new Date('2026-12-12T15:00:00Z'), lost: null, places: ['timer', 'print'] }));
    expect(html).toContain('data-place="print"');
    expect(html.indexOf('data-place="timer"')).toBeLessThan(html.indexOf('data-place="print"'));
  });

  test('the button is an HTML button with a name, its picture only a picture', () => {
    const html = renderToStaticMarkup(createElement(PrintButtonView, { onOpen: () => {} }));
    expect(html).toMatch(/^<button[^>]*type="button"/);
    expect(html).toContain('aria-label="Print someone&#x27;s day"');
    expect(html).toContain('aria-hidden="true"');
  });
});

describe('the sheet', () => {
  test('the picker lists exactly the people the wall names, each a button', () => {
    const html = sheet({ open: true, step: 'pick' });
    expect(html).toContain('Print whose day?');
    expect((html.match(/data-print-person="/g) ?? []).length).toBe(2);
    expect(html).toContain('data-print-person="user_alex"');
    expect(html).toContain('>Maya<');
  });

  test('the three answers, in words', () => {
    expect(sheet({ open: true, step: 'sent', person: MAYA, ask: 1 })).toContain('Maya&#x27;s day is on its way');
    expect(sheet({ open: true, step: 'waiting', person: MAYA, ask: 1 })).toContain('Maya&#x27;s slip is already waiting');
    const failed = sheet({ open: true, step: 'failed', person: MAYA, reason: 'printing is asked for at the kitchen wall', ask: 1 });
    expect(failed).toContain('That didn&#x27;t reach the house');
    expect(failed).toContain('printing is asked for at the kitchen wall');
  });

  test('a closed sheet draws nothing', () => {
    expect(sheet(CLOSED)).toBe('');
  });
});

describe('one tap, one slip', () => {
  test('a pick sends once; a second pick while it is on its way sends nothing', () => {
    const opened = printTap(CLOSED, { kind: 'open' });
    expect(opened.send).toBeNull();
    const first = printTap(opened.state, { kind: 'pick', person: MAYA });
    expect(first.send).toEqual(MAYA);
    expect(first.state).toMatchObject({ open: true, step: 'sending', person: MAYA });
    expect(typeof first.ask).toBe('number');
    expect(printTap(first.state, { kind: 'pick', person: MAYA }).send).toBeNull();
  });

  test('a job asked for now is on its way; one asked for earlier was already waiting', () => {
    const tapped = Date.parse('2026-12-12T15:00:00Z');
    expect(answerStep(tapped, '2026-12-12T15:00:00.300Z')).toBe('sent');
    expect(answerStep(tapped, '2026-12-12T14:55:00.000Z')).toBe('waiting');
  });

  test('an answer lands only on the sheet that asked', () => {
    const sending: PrintSheetState = { open: true, step: 'sending', person: MAYA, ask: 7 };
    const tapped = Date.parse('2026-12-12T15:00:00Z');
    expect(printAnswered(sending, { ok: true, job: { requested_at: '2026-12-12T15:00:00.100Z' } }, tapped, 7)).toEqual({ open: true, step: 'sent', person: MAYA, ask: 7 });
    expect(printAnswered(sending, { ok: false, reason: null }, tapped, 7)).toEqual({ open: true, step: 'failed', person: MAYA, reason: null, ask: 7 });
    expect(printAnswered(CLOSED, { ok: false, reason: null }, tapped, 7)).toEqual(CLOSED);
  });

  test('an answer to a request the sheet gave up on never lands on a newer one', () => {
    const opened = printTap(CLOSED, { kind: 'open' }).state;
    const alex = printTap(opened, { kind: 'pick', person: { id: 'user_alex', name: 'Alex' } });
    const reopened = printTap(printTap(alex.state, { kind: 'close' }).state, { kind: 'open' }).state;
    const maya = printTap(reopened, { kind: 'pick', person: MAYA });
    expect(maya.ask).not.toBe(alex.ask);
    const tapped = Date.parse('2026-12-12T15:00:00Z');
    expect(printAnswered(maya.state, { ok: true, job: { requested_at: '2026-12-12T15:00:00.100Z' } }, tapped, alex.ask!)).toBe(maya.state);
    expect(printAnswered(maya.state, { ok: false, reason: 'no' }, tapped, maya.ask!)).toEqual({ open: true, step: 'failed', person: MAYA, reason: 'no', ask: maya.ask! });
  });

  test('closing from any step closes', () => {
    expect(printTap({ open: true, step: 'sent', person: MAYA, ask: 1 }, { kind: 'close' }).state).toEqual(CLOSED);
  });
});

describe('the styles', () => {
  test('tokens only, no background transition, no text under 20 px', () => {
    const css = readFileSync(new URL('../client/src/wall/print/wall-print.css', import.meta.url), 'utf8');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/transition:[^;]*background/);
    for (const [, size] of css.matchAll(/font(?:-size)?:[^;]*?(\d+(?:\.\d+)?)px/g)) expect(Number(size)).toBeGreaterThanOrEqual(20);
  });
});
