// The Keeper's Desk Connections tab (client/src/screens/ConnectionsKeeper.tsx): the summary line, each card's
// pill, address, facts, problem and variables, Print my day for the signed-in person only, desk links that switch
// the tab in place, the /admin#connections hash, and the tab's CSS rules.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AdminConnection } from '../client/src/api.ts';
import { adminViewFromHash } from '../client/src/screens/Admin.tsx';
import {
  AddServerRow, addWhy, connectionsSummary, ConnectionCardView, ImmichFormView, RemoveConfirmView, TestResultView, testWords,
  type ConnectionCardViewProps, type ImmichFormViewProps,
} from '../client/src/screens/ConnectionsKeeper.tsx';

const conn = (over: Partial<AdminConnection> = {}): AdminConnection => ({
  id: 'immich', state: 'live', address: 'http://immich.local:2283', facts: [{ label: 'Address', value: 'http://immich.local:2283' }],
  problem: null, vars: [], ...over,
});
const props = (over: Partial<ConnectionCardViewProps> = {}): ConnectionCardViewProps => ({
  connection: conn(), me: { user_id: 'user_alex', name: 'Alex' }, busy: false, note: null,
  onOpenArea: () => {}, onPrintMine: () => {}, ...over,
});
const html = (p: ConnectionCardViewProps) => renderToStaticMarkup(createElement(ConnectionCardView, p));

function elements(node: unknown): { type: unknown; props: Record<string, any> }[] {
  const found: { type: unknown; props: Record<string, any> }[] = [];
  (function walk(n: unknown): void {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== 'object' || !('props' in n)) return;
    const el = n as { type: unknown; props: Record<string, any> };
    found.push(el);
    walk(el.props.children);
  })(node);
  return found;
}

describe('the summary', () => {
  test('counts live, demo, need attention and not set up; the in-app card counts as none of them', () => {
    expect(connectionsSummary([conn({ state: 'live' }), conn({ state: 'live' }), conn({ state: 'demo' }), conn({ state: 'problem' }),
      conn({ state: 'waiting' }), conn({ state: 'off' }), conn({ state: 'house' })])).toBe('2 live · 1 in demo mode · 2 need attention · 1 not set up');
    expect(connectionsSummary([conn({ state: 'problem' }), conn({ state: 'house' })])).toBe('1 needs attention');
    expect(connectionsSummary([conn({ state: 'house' })])).toBe('Nothing to connect');
  });
});

describe('a card', () => {
  test('live: the Live pill, the address, no variables', () => {
    const out = html(props());
    expect(out).toContain('Immich photos');
    expect(out).toContain('>Live<');
    expect(out).toContain('http://immich.local:2283');
    expect(out).not.toContain('not set');
  });

  test('demo: the Demo pill, what to set, and each variable by name with set or not set', () => {
    const out = html(props({ connection: conn({ state: 'demo', address: null, facts: [], vars: [{ name: 'BURROW_IMMICH_URL', set: false }, { name: 'BURROW_IMMICH_KEY', set: true }] }) }));
    expect(out).toContain('>Demo<');
    expect(out).toContain('demo data');
    expect(out).toContain('BURROW_IMMICH_URL');
    expect(out).toContain('not set');
    expect(out).toContain('✓ set');
  });

  test('a problem shows the server\'s words in the card and marks the card', () => {
    const out = html(props({ connection: conn({ state: 'problem', problem: 'Immich answered 500.' }) }));
    expect(out).toContain('>Problem<');
    expect(out).toContain('Immich answered 500.');
    expect(out).toContain('data-state="problem"');
    // One announcement per read comes from the summary; a card's problem is not a live region of its own.
    expect(out).not.toContain('role="status"');
  });

  test('the printer has Print my day for the person signed in, and only then', () => {
    const printer = conn({ id: 'printer', state: 'live', address: null, facts: [{ label: 'Daily slips', value: 'Alex 06:30' }] });
    expect(html(props({ connection: printer }))).toContain('Print my day');
    expect(html(props({ connection: printer, me: null }))).not.toContain('Print my day');
    expect(html(props({ connection: conn() }))).not.toContain('Print my day');
    expect(html(props({ connection: conn({ id: 'printer', state: 'waiting', address: null }) }))).toContain('>Slip waiting<');
  });

  test('Print my day sends once per tap, and is held while busy', () => {
    let taps = 0;
    const printer = conn({ id: 'printer', state: 'live', address: null });
    const button = elements(ConnectionCardView(props({ connection: printer, onPrintMine: () => { taps += 1; } })))
      .find((el) => el.type === 'button' && el.props.children === 'Print my day')!;
    button.props.onClick();
    expect(taps).toBe(1);
    const held = elements(ConnectionCardView(props({ connection: printer, busy: true })))
      .find((el) => el.type === 'button' && el.props['data-print-mine'] !== undefined)!;
    expect(held.props.disabled).toBe(true);
  });

  test('a link to another desk tab switches it in place; other links are plain links', () => {
    const opened: string[] = [];
    const printer = conn({ id: 'printer', state: 'live', address: null });
    const found = elements(ConnectionCardView(props({ connection: printer, onOpenArea: (id) => opened.push(id) })));
    const desk = found.find((el) => el.type === 'a' && el.props.children === 'Daily printout settings')!;
    expect(desk.props.href).toBe('/admin#printer');
    let prevented = false;
    desk.props.onClick({ button: 0, preventDefault: () => { prevented = true; } });
    expect(opened).toEqual(['printer']);
    expect(prevented).toBe(true);
    // A modified or middle click is the browser's: a new tab or window, not a switch in place.
    for (const held of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      let stopped = false;
      desk.props.onClick({ button: 0, ...held, preventDefault: () => { stopped = true; } });
      expect(stopped).toBe(false);
    }
    expect(opened).toEqual(['printer']);
    const guide = found.find((el) => el.type === 'a' && el.props.children === 'Setup guide')!;
    expect(guide.props.onClick).toBeUndefined();
    expect(guide.props.href).toStartWith('https://github.com/thegspiro/HomePlanner/blob/main/docs/');
    expect(guide.props.rel).toBe('noreferrer');
  });

  test('text from the server is escaped, never markup', () => {
    const out = html(props({ connection: conn({ state: 'problem', problem: '<img src=x onerror=alert(1)>' }) }));
    expect(out).not.toContain('<img');
    expect(out).toContain('&lt;img');
  });
});

describe('Immich servers (mockup frames A to F)', () => {
  const env = conn({ server: { id: 'primary', name: 'Upstairs', source: 'env', problem: null, settings: ['BURROW_IMMICH_NAME', 'BURROW_IMMICH_URL', 'BURROW_IMMICH_KEY'] }, facts: [{ label: 'Address', value: 'http://immich-up.lan:2283' }, { label: 'Last sync', value: '9 min ago' }] });
  const page = (over: Partial<AdminConnection> = {}) => conn({
    server: { id: 's2', name: 'Downstairs', source: 'page', problem: null }, address: 'http://immich-down.lan:2283',
    facts: [{ label: 'Address', value: 'http://immich-down.lan:2283' }, { label: 'Last sync', value: '2 min ago' }], ...over,
  });
  const buttons = (node: unknown) => elements(node).filter((el) => el.type === 'button');
  const words = (el: { props: Record<string, any> }) => [el.props.children].flat().join('');

  test('the .env server: its name, Set in .env, and where to change it; no page buttons', () => {
    const out = html(props({ connection: env }));
    expect(out).toContain('Immich · Upstairs');
    expect(out).toContain('Photos and faces');
    expect(out).toContain('>Set in .env<');
    expect(out).toContain('Rename or remove it there (<code>BURROW_IMMICH_NAME</code>, <code>BURROW_IMMICH_URL</code>, <code>BURROW_IMMICH_KEY</code>).');
    expect(out).not.toContain('data-server-action');
  });

  test('a page server: Edit and Remove, each sent once per tap', () => {
    const asked: string[] = [];
    const found = buttons(ConnectionCardView(props({ connection: page(), onServer: (a) => asked.push(a) })));
    expect(found.map(words)).toEqual(['Edit', 'Remove']);
    found.forEach((b) => b.props.onClick());
    expect(asked).toEqual(['edit', 'remove']);
    expect(html(props({ connection: page(), onServer: () => {} }))).not.toContain('Setup guide');
  });

  test('an unreadable key: Needs a key, the words, and Enter the key again', () => {
    const c = page({ state: 'problem', problem: 'Key can\'t be read, enter it again.', server: { id: 's2', name: 'Downstairs', source: 'page', problem: 'unreadable' } });
    const out = html(props({ connection: c, onServer: () => {} }));
    expect(out).toContain('>Needs a key<');
    expect(out).toContain('Key can&#x27;t be read, enter it again.');
    expect(buttons(ConnectionCardView(props({ connection: c, onServer: () => {} }))).map(words)).toEqual(['Enter the key again', 'Remove']);
  });

  test('a server not answering: Offline, with Test, Edit and Remove', () => {
    const c = page({ state: 'problem', problem: 'Immich isn\'t answering. Showing the last photos it sent, from 3 h ago.', server: { id: 's2', name: 'Downstairs', source: 'page', problem: null, trouble: 'offline' } });
    expect(html(props({ connection: c, onServer: () => {} }))).toContain('>Offline<');
    expect(buttons(ConnectionCardView(props({ connection: c, onServer: () => {} }))).map(words)).toEqual(['Test', 'Edit', 'Remove']);
  });

  test('a refused key: Needs a key, with Enter the key again; any other problem keeps the Problem pill and its words', () => {
    const refused = page({ state: 'problem', problem: 'Immich answered 401: the API key was refused.', server: { id: 's2', name: 'Downstairs', source: 'page', problem: null, trouble: 'refused' } });
    expect(html(props({ connection: refused, onServer: () => {} }))).toContain('>Needs a key<');
    expect(buttons(ConnectionCardView(props({ connection: refused, onServer: () => {} }))).map(words)).toEqual(['Enter the key again', 'Edit', 'Remove']);
    const other = page({ state: 'problem', problem: 'Immich answered 500.', server: { id: 's2', name: 'Downstairs', source: 'page', problem: null, trouble: 'other' } });
    const out = html(props({ connection: other, onServer: () => {} }));
    expect(out).toContain('>Problem<');
    expect(out).toContain('Immich answered 500.');
  });

  const form = (over: Partial<ImmichFormViewProps> = {}): ImmichFormViewProps => ({
    editing: null, name: 'Downstairs', url: 'http://immich-down.lan:2283', keyValue: '', replacing: false, result: null, busy: false, confirming: false,
    onField: () => {}, onReplace: () => {}, onTest: () => {}, onSave: () => {}, onCancel: () => {}, onRemove: () => {}, onConfirmRemove: () => {}, onKeep: () => {}, ...over,
  });
  const formHtml = (p: ImmichFormViewProps) => renderToStaticMarkup(createElement(ImmichFormView, p));

  test('the add form: a password key never filled in, and the Test answer as the mockup says it', () => {
    const out = formHtml(form({ keyValue: 'typed', result: { ok: true, version: '1.135.3', albums: 12, tags: 9, people: 7 } }));
    expect(out).toContain('type="password"');
    expect(out).toContain('Never shown again after you save.');
    expect(out).toContain('<b>Test passed.</b> Immich 1.135.3 answered with this key and can see 12 albums, 9 tags and 7 people.');
    expect(buttons(ImmichFormView(form())).map(words)).toEqual(['Test', 'Save', 'Cancel']);
    expect(testWords({ ok: true, version: '1.120.0', albums: 1, tags: null, people: 1 })).toBe('Immich 1.120.0 answered with this key and can see 1 album and 1 person (this Immich has no tags).');
    expect(html(props({ connection: { ...conn(), state: 'waiting', server: { id: 'new', name: 'New server', source: 'page', problem: null } }, pill: 'Not saved' }))).toContain('>Not saved<');
  });

  test('the edit form: Key is set with Replace, and Remove; Replace opens an empty key field', () => {
    const editing = { id: 's2', name: 'Downstairs' };
    const out = formHtml(form({ editing }));
    expect(out).toContain('Key is set');
    expect(out).not.toContain('type="password"');
    let replaced = 0;
    const found = buttons(ImmichFormView(form({ editing, onReplace: () => { replaced += 1; } })));
    expect(found.map(words)).toEqual(['Replace', 'Test', 'Save', 'Cancel', 'Remove']);
    found[0]!.props.onClick();
    expect(replaced).toBe(1);
    expect(formHtml(form({ editing, replacing: true }))).toContain('type="password" autoComplete="new-password"');
  });

  test('Remove asks first and says what goes with the server', () => {
    const out = renderToStaticMarkup(createElement(RemoveConfirmView, { name: 'Downstairs', busy: false, onRemove: () => {}, onKeep: () => {} }));
    expect(out).toContain('role="alertdialog"');
    expect(out).toContain('<b>Remove Downstairs?</b>');
    expect(out).toContain('Its photos leave the house&#x27;s screens. Its face links and wall picks are deleted. The photos in Immich itself are not touched.');
    expect(out).not.toContain('next sync');
    expect(out).toContain('>Remove Downstairs<');
    expect(out).toContain('>Keep it<');
    expect(formHtml(form({ editing: { id: 's2', name: 'Downstairs' }, confirming: true }))).toContain('Remove Downstairs?');
  });

  test('a failed Test says why', () => {
    const out = renderToStaticMarkup(createElement(TestResultView, { result: { ok: false, problem: 'Immich answered 401: the API key was refused.' } }));
    expect(out).toContain('Test failed.');
    expect(out).toContain('the API key was refused');
  });

  test('Add an Immich server: off without a master key, with a key that is not valid, and at four servers', () => {
    const ready = { secretsReady: true, secretKeySet: true, canAdd: true, max: 4 };
    expect(addWhy(ready)).toBeNull();
    expect(addWhy({ ...ready, secretsReady: false, secretKeySet: false, canAdd: false })).toBe('Set BURROW_SECRET_KEY in .env to add servers here.');
    expect(addWhy({ ...ready, secretsReady: false, canAdd: false })).toContain('BURROW_SECRET_KEY is set but not valid');
    expect(addWhy({ ...ready, canAdd: false })).toBe('Four servers is the most; remove one to add another.');
    const off = renderToStaticMarkup(createElement(AddServerRow, { setup: { ...ready, canAdd: false }, adding: false, onAdd: () => {} }));
    expect(off).toContain('disabled');
    expect(off).toContain('Four servers is the most');
    const on = renderToStaticMarkup(createElement(AddServerRow, { setup: ready, adding: false, onAdd: () => {} }));
    expect(on).toContain('>Add an Immich server<');
    expect(on).not.toContain('disabled');
  });

  test('the foot says where keys live', () => {
    const src = readFileSync(new URL('../client/src/screens/ConnectionsKeeper.tsx', import.meta.url), 'utf8');
    expect(src).toContain('Keys in .env stay in .env. Keys added on this page are encrypted with BURROW_SECRET_KEY and never shown again.');
  });
});

describe('the desk', () => {
  test('/admin#connections opens the tab', () => {
    expect(adminViewFromHash('#connections')).toBe('connections');
  });

  test('the tab\'s CSS uses tokens only and never transitions a background', () => {
    const css = readFileSync(new URL('../client/src/screens/connections-keeper.css', import.meta.url), 'utf8');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/transition:[^;]*background/);
  });
});
