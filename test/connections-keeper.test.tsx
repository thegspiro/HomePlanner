// The Keeper's Desk Connections tab (client/src/screens/ConnectionsKeeper.tsx): the summary line, each card's
// pill, address, facts, problem and variables, Print my day for the signed-in person only, desk links that switch
// the tab in place, the /admin#connections hash, and the tab's CSS rules.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AdminConnection } from '../client/src/api.ts';
import { adminViewFromHash } from '../client/src/screens/Admin.tsx';
import { connectionsSummary, ConnectionCardView, type ConnectionCardViewProps } from '../client/src/screens/ConnectionsKeeper.tsx';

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
