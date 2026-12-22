// The Google Calendar card on the Connections tab (client/src/screens/CalendarConnection.tsx): each step of the approved
// mockup, what a save sends, and the four calendar colors measured on every season's cards and grounds.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CALENDAR_COLORS, type AdminCalendarChoices, type AdminCalendarPage, type AdminConnection } from '../client/src/api.ts';
import {
  CalendarHomeView, ChoosingView, DisconnectView, OtherAccountView, SigningInView, draftFrom, refreshed, saveBody, toggled,
  type CalendarHomeProps, type ChoosingProps, type Draft, type SigningInProps,
} from '../client/src/screens/CalendarConnection.tsx';
import { ConnectionCardView } from '../client/src/screens/ConnectionsKeeper.tsx';

const html = <P extends object>(view: ComponentType<P>, props: P) => renderToStaticMarkup(createElement(view, props));
const nothing = () => {};
const page = (over: Partial<AdminCalendarPage> = {}): AdminCalendarPage => ({
  env: [], needs: ['HOUSE_CALENDAR_CLIENT_ID', 'HOUSE_CALENDAR_CLIENT_SECRET', 'BURROW_SECRET_KEY'].map((name) => ({ name, set: true })),
  blocked: null, signed_in: false, account: null, sign_in_trouble: null, calendars: [], wall: null, ...over,
});
const row = (over: Partial<AdminCalendarPage['calendars'][number]> = {}) => ({
  id: 'family', name: 'House', color: 'green' as const, house: true, people: [], last_synced_at: 'x', synced: '2 min ago', paused: false, stale: false, trouble: null, ...over,
});
const home = (over: Partial<CalendarHomeProps> = {}) => html(CalendarHomeView, { page: page(), problem: null, busy: false, trouble: null, onConnect: nothing, onAllowWall: nothing, onChoose: nothing, onDisconnect: nothing, ...over });

const choices = (over: Partial<AdminCalendarChoices> = {}): AdminCalendarChoices => ({
  account: 'house@example.com', chosen: [], house: null, max: 4, people: [{ id: 'u1', name: 'Alex' }, { id: 'u2', name: 'Sam' }],
  offers: [
    { google_id: 'house', name: 'House', how: 'owned' }, { google_id: 'joint', name: 'Alex & Sam', how: 'shared' },
    { google_id: 'days', name: 'Holidays', how: 'google' }, { google_id: 'busy', name: 'Work', how: 'busy' },
  ], ...over,
});
const offer = (id: string) => choices().offers.find(({ google_id }) => google_id === id)!;
const empty: Draft = { house: null, picks: {} };
const choosing = (over: Partial<ChoosingProps> = {}) => html(ChoosingView, {
  choices: choices(), draft: empty, busy: false, trouble: null, onDraft: nothing, onSave: nothing, onRefresh: nothing, onCancel: nothing, ...over,
});

describe('before and after connecting', () => {
  test('a missing setting is named, and Connect waits for it', () => {
    const out = home({ page: page({ blocked: 'BURROW_SECRET_KEY, which locks the Google sign-in before it is stored.', needs: [{ name: 'BURROW_SECRET_KEY', set: false }] }) });
    expect(out).toContain('Still needed');
    expect(out).toContain('— not set');
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>Connect the house account/);
    expect(home()).not.toContain('disabled');
  });

  test('connected: each calendar, whose it is and when it synced, or why it did not', () => {
    const out = home({ page: page({ signed_in: true, calendars: [row(), row({ id: 'c1', name: 'Alex & Sam', house: false, people: ['Alex', 'Sam'], color: 'plum', trouble: 'It may no longer be shared.' })] }) });
    expect(out).toContain('Whole house · synced 2 min ago');
    expect(out).toContain('Alex &amp; Sam');
    expect(out).toContain('It may no longer be shared.');
    expect(out.match(/House calendar/g)).toHaveLength(1);
    expect(out).toContain('>Disconnect<');
  });

  test('signed in with nothing chosen yet still offers signing in again, in case Google has ended it', () => {
    expect(home({ page: page({ signed_in: true }) })).toContain('Sign in again');
    expect(home({ page: page({ signed_in: true, calendars: [row()] }) })).not.toContain('Sign in again');
  });

  test('adding at the wall is offered once, named for the house calendar, and says when it is on, off or not working', () => {
    const wall = (state: 'off' | 'on' | 'paused' | 'trouble', problem: string | null = null) => home({ page: page({ signed_in: true, calendars: [row({ name: 'Home base' })], wall: { state, problem } }) });
    expect(wall('off')).toContain('The wall can then add to Home base, and to nothing else.');
    expect(wall('off')).toContain('>Allow wall adds<');
    expect(wall('on')).toContain('The wall can add events to Home base.');
    expect(wall('on')).not.toContain('Allow wall adds');
    expect(wall('paused')).toContain('turned off in <a href="/wall-settings">');
    expect(wall('trouble', 'It was refused.')).toContain('It was refused.');
    expect(wall('trouble', 'It was refused.')).toContain('Sign in again for the wall');
    expect(home({ page: page({ signed_in: true }) })).not.toContain('wall');
  });

  test('a stopped sign-in offers signing in again, and says the choices are kept', () => {
    const out = home({ page: page({ signed_in: true, sign_in_trouble: 'stopped', calendars: [row()] }), problem: 'stopped' });
    expect(out).toContain('Sign in again');
    expect(out).toContain('choices are kept');
    expect(out).not.toContain('Choose calendars');
  });

  test('a house calendar set in .env keeps the old card and names the lines to remove', () => {
    const connection: AdminConnection = { id: 'calendar', state: 'live', address: null, facts: [], problem: null, vars: [], page: page({ env: ['HOUSE_CALENDAR_ID'] }) };
    const out = renderToStaticMarkup(createElement(ConnectionCardView, { connection, me: null, busy: false, note: null, onOpenArea: nothing, onPrintMine: nothing }));
    expect(out).toContain('HOUSE_CALENDAR_ID');
    expect(out).toContain('remove those lines');
    expect(out).not.toContain('Connect the house account');
  });
});

describe('signing in', () => {
  const signing = (over: Partial<SigningInProps> = {}) => html(SigningInView, {
    url: 'https://accounts.google.com/x?a=1&b=2', address: '', busy: false, trouble: null, spent: false, wall: false, onAddress: nothing, onContinue: nothing, onRestart: nothing, onCancel: nothing, ...over,
  });
  test('opens Google in a new tab that learns nothing of this page, and waits for an address', () => {
    const out = signing();
    expect(out).toMatch(/<a[^>]*href="https:\/\/accounts\.google\.com\/x\?a=1&amp;b=2"[^>]*target="_blank"[^>]*rel="noreferrer"/);
    expect(out).toMatch(/type="submit" disabled=""/);
    expect(signing({ address: 'http://127.0.0.1:8788/?code=x' })).not.toMatch(/type="submit" disabled/);
  });
  test('a spent link offers only a new one', () => {
    const out = signing({ spent: true, trouble: { title: 'That sign-in has expired', problem: 'Start again.' } });
    expect(out).toContain('role="alert"');
    expect(out).toContain('Start again');
    expect(out).not.toContain('<input');
  });
  test('another account is named against the one in use, and Disconnect says what goes', () => {
    const other = html(OtherAccountView, { account: 'b@example.com', was: 'a@example.com', busy: false, trouble: null, onReplace: nothing, onKeep: nothing });
    expect(other).toContain('Use b@example.com');
    expect(other).toContain('Keep a@example.com');
    expect(html(DisconnectView, { busy: false, trouble: null, onDisconnect: nothing, onKeep: nothing })).toContain('Nothing in Google changes');
  });
});

describe('choosing calendars', () => {
  test('a first tick fills in Google\'s name, a color not in use, and the house calendar', () => {
    const one = toggled(empty, offer('house'));
    const two = toggled(one, offer('joint'));
    expect(two.house).toBe('house');
    expect(two.picks.joint).toEqual({ on: true, name: 'Alex & Sam', people: [], color: 'plum' });
    expect(saveBody(two, choices())).toEqual({ house: 'house', calendars: [
      { google_id: 'house', name: 'House', color: 'green', people: [] }, { google_id: 'joint', name: 'Alex & Sam', color: 'plum', people: [] }] });
  });
  test('unticking the house calendar moves it, and ticking again keeps what was typed', () => {
    let draft = toggled(toggled(empty, offer('house')), offer('joint'));
    draft = { ...draft, picks: { ...draft.picks, house: { ...draft.picks.house!, name: 'Our house' } } };
    draft = toggled(draft, offer('house'));
    expect(draft.house).toBe('joint');
    expect(toggled(draft, offer('house')).picks.house!.name).toBe('Our house');
    expect(saveBody(toggled(draft, offer('joint')), choices())).toBeNull();
  });
  test('a refreshed list unticks what can no longer be read, and keeps the rest and a house calendar', () => {
    let draft = toggled(toggled(empty, offer('house')), offer('joint'));
    draft = { ...draft, picks: { ...draft.picks, joint: { ...draft.picks.joint!, name: 'Ours' } } };
    const gone = choices({ offers: choices().offers.filter(({ google_id }) => google_id !== 'house') });
    const busy = choices({ offers: choices().offers.map((one) => (one.google_id === 'house' ? { ...one, how: 'busy' as const } : one)) });
    for (const now of [gone, busy]) {
      expect(saveBody(refreshed(draft, now), now)).toEqual({ house: 'joint', calendars: [{ google_id: 'joint', name: 'Ours', color: 'plum', people: [] }] });
    }
    expect(refreshed(draft, choices())).toEqual(draft);
  });
  test('a person since turned off is offered only on a calendar already theirs', () => {
    const now = choices({ people: [{ id: 'u1', name: 'Alex' }, { id: 'u2', name: 'Sam', only: ['house'] }] });
    expect(choosing({ choices: now, draft: toggled(empty, offer('house')) })).toContain('>Sam</button>');
    expect(choosing({ choices: now, draft: toggled(empty, offer('joint')) })).not.toContain('>Sam</button>');
  });
  test('free/busy calendars cannot be ticked, nor a fifth one', () => {
    expect(choosing()).toMatch(/<input type="checkbox" disabled=""\/><span><b>Work/);
    const full = choices({ max: 1 });
    expect(choosing({ choices: full, draft: toggled(empty, offer('house')) })).toContain('1 calendars is the most');
  });
  test('says when a chosen calendar is gone, and when the house calendar changes', () => {
    const chosen = [{ google_id: 'house', name: 'House', color: 'green' as const, people: [] }, { google_id: 'gone', name: 'Old club', color: 'blue' as const, people: [] }];
    const now = choices({ chosen, house: 'house' });
    const draft = draftFrom(now);
    expect(Object.keys(draft.picks)).toEqual(['house']);
    expect(choosing({ choices: now, draft })).toContain('Old club is no longer shared');
    expect(choosing({ choices: now, draft })).not.toContain('A different house calendar');
    expect(choosing({ choices: now, draft: { ...toggled(draft, offer('joint')), house: 'joint' } })).toContain('A different house calendar');
  });
});

describe('the four colors', () => {
  const tokens = readFileSync(new URL('../design/tokens.css', import.meta.url), 'utf8');
  const all = (name: string) => [...tokens.matchAll(new RegExp(`^\\s*${name}:\\s*(#[0-9a-f]{6})`, 'gm'))].map((m) => m[1]!);
  const light = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
  const contrast = (a: string, b: string) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05); };
  test('read as text on every season\'s cards and grounds', () => {
    const cards = ['--surface', '--surface-2', '--surface-3'].flatMap(all);
    const grounds = ['--bg', '--bg-2'].flatMap(all);
    expect(cards.length).toBeGreaterThanOrEqual(24);
    expect(grounds.length).toBeGreaterThanOrEqual(16);
    const weak: string[] = [];
    for (const color of CALENDAR_COLORS) {
      for (const [name, papers] of [[`--cal-${color}`, cards], [`--on-cal-${color}`, grounds]] as const) {
        const ink = all(name);
        expect(ink).toHaveLength(1);
        for (const paper of papers) if (contrast(ink[0]!, paper) < 4.5) weak.push(`${name} on ${paper}: ${contrast(ink[0]!, paper).toFixed(2)}`);
      }
    }
    expect(weak).toEqual([]);
  });

  test('carry the wall\'s light words in every season: a bar\'s title in the card color, a block\'s time in the light accent', () => {
    const words = ['--surface', '--on-accent'].flatMap(all);
    expect(words.length).toBeGreaterThanOrEqual(16);
    const weak = CALENDAR_COLORS.flatMap((color) => words.map((word) => [color, word, contrast(all(`--cal-${color}`)[0]!, word)] as const)).filter(([, , ratio]) => ratio < 4.5);
    expect(weak).toEqual([]);
  });
});
