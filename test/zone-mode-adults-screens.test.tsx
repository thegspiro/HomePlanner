// Zone Mode's screens with the kids switch off, and that with it on they say what they always said.
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TaskPerson } from '../client/src/tasks-client.ts';
import { TaskPin } from '../client/src/screens/TaskPin.tsx';
import { ZoneDoneButton } from '../client/src/screens/ZoneMode.tsx';
import { ZoneWall, ZoneWallEnd } from '../client/src/screens/ZoneWall.tsx';
import { zoneEnding, zoneTeam, type ZoneLast, type ZoneSession } from '../client/src/zone-mode.ts';
import { setKids } from '../client/src/words.ts';

afterEach(() => setKids('on'));

const T0 = Date.parse('2026-12-22T14:00:00.000Z'), iso = (at: number) => new Date(at).toISOString(), noop = () => {};
const PEOPLE = ['Ada', 'Ben', 'Cy'].map(name => ({ id: `u_${name}`, name, glyph: 'x' }));
const session = (n: number): ZoneSession => ({
  id: 'z', part: 'morning', minutes: 30, started_at: iso(T0), ends_at: iso(T0 + 1_800_000), now: iso(T0), seconds_left: 1800, started_by_name: 'Ada', via: 'wall',
  girls: PEOPLE.slice(0, n).map(p => ({ user_id: p.id, name: p.name, glyph: p.glyph, finished_at: null, open: [{ task_id: 't', name: 'Kitchen zone' }], done_count: 0, total: 1 })),
  house: { lights: 'off', voice: 'off', music: 'off' },
});
const LAST: ZoneLast = { id: 'z', ended_at: iso(T0 + 600_000), ends_at: iso(T0 + 1_800_000), outcome: 'swept', ended_by_name: null, girls: PEOPLE.slice(0, 2).map(p => ({ user_id: p.id, name: p.name, glyph: p.glyph, finished_at: iso(T0 + 600_000), open: [] })) };
const foot = (keepers?: TaskPerson[]) => ({ parent: null, controls: [], busy: false, problem: '', onAct: noop, onParent: noop, keepers });
const running = (n: number, keepers?: TaskPerson[]) => renderToStaticMarkup(createElement(ZoneWall, { screen: { kind: 'running', session: session(n) }, serverNow: T0, onFace: noop, foot: foot(keepers) }));
const over = () => renderToStaticMarkup(createElement(ZoneWall, { screen: { kind: 'swept', last: LAST, until: T0 + 700_000 }, serverNow: T0, onFace: noop, foot: foot(PEOPLE.slice(0, 2)) }));

test('kids off: the doors carry the Keepers’ names and nothing speaks of kids or parents', () => {
  setKids('off');
  const html = running(2, PEOPLE.slice(0, 1)) + over();
  expect(html).toContain('Open with Ada’s PIN');
  expect(running(2, PEOPLE.slice(0, 1))).not.toContain('Open with Ben’s PIN');
  expect(running(2, PEOPLE.slice(0, 2))).toContain('Open with Ben’s PIN');
  expect(html).toContain('>Keeper<');
  expect(html).toContain('Well done, everyone.');
  expect(html).not.toMatch(/kids?\b|parent<|mommy|daddy/i);
  expect(zoneTeam(session(2)).words).toBe('0 of 2 done');
  expect(zoneEnding(LAST).sub).toBe('2 of 2 finished · 20 minutes early');
  // Before the board answers no Keeper is known: no door, and no label over nothing.
  expect(running(2)).not.toContain('>Keeper<');
});

test('kids off: one or two cards fill the width, three keep the shipped grid', () => {
  setKids('off');
  expect(running(1)).toContain('zw-cols-1');
  expect(running(2)).toContain('zw-cols-2');
  expect(running(3)).not.toContain('zw-cols');
});

test('kids on: the shipped doors, words and grid, whatever Keepers are passed', () => {
  const html = running(2, PEOPLE) + over();
  for (const text of ['Open with Mommy’s PIN', 'Open with Daddy’s PIN', '>Parent<', 'Well done, kids.', '0 of 2 kids done', '2 of 2 kids finished']) expect(html).toContain(text);
  expect(html).not.toContain('zw-cols');
  expect(html).not.toContain('Open with Ada’s PIN');
});

test('a Keeper opening the controls is asked for their own PIN, not a parent PIN over someone’s list', () => {
  setKids('off');
  const [ada, ben] = PEOPLE as [TaskPerson, TaskPerson];
  const pin = (person: TaskPerson, parentEntry?: TaskPerson) => renderToStaticMarkup(createElement(TaskPin, { person, parentEntry, onOpened: noop, onBack: noop }));
  expect(pin(ada, ada)).toContain('Ada, your PIN');
  expect(pin(ada, ada)).toContain('Four numbers open the controls.');
  expect(pin(ben, ada)).toContain('your parent PIN');
  // TasksWall sends a Keeper to their own list, never the first person's (its effects need a browser; the rule is read here).
  expect(readFileSync(new URL('../client/src/screens/TasksWall.tsx', import.meta.url), 'utf8')).toContain('kidsOff()?board?.lists.find(list=>list.id===person.id):board?.lists[0]');
});

test('after the buzzer, each Done acts on the person of its own row, even when two share a name', () => {
  const sams = [{ id: 'u_keeper', zone: 'Kitchen' }, { id: 'u_member', zone: 'Hall' }];
  const last: ZoneLast = { ...LAST, outcome: 'buzzer', girls: sams.map(s => ({ user_id: s.id, name: 'Sam', glyph: 'x', finished_at: null, open: [{ task_id: s.zone, name: `${s.zone} zone` }] })) };
  const lock = { state: 'locked' as const, since: iso(T0), lifted_at: null, reason: null, lifted_by_name: null, house: 'ok' as const, open: sams.map(s => ({ user_id: s.id, name: 'Sam', glyph: 'x', zones: [s.zone] })) };
  const sent: string[] = [];
  const buttons = (node: ReactNode): ReactElement<{ onDone: () => void }>[] => Children.toArray(node).flatMap(child => !isValidElement<{ children?: ReactNode }>(child) ? []
    : child.type === ZoneDoneButton ? [child as unknown as ReactElement<{ onDone: () => void }>] : buttons(child.props.children));
  const found = buttons(ZoneWallEnd({ last, until: T0, lock, done: { ids: sams.map(s => s.id), busy: false, onDone: id => { sent.push(id); } } }));
  for (const button of found) button.props.onDone();
  expect(sent).toEqual(['u_keeper', 'u_member']);
});
