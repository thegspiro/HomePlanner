import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MobileNavigation } from '../client/src/App.tsx';
import type { NavItem } from '../client/src/api.ts';
import { navigation } from '../server/modules/index.ts';

// tracked issue: a girl who opens /tasks/family (parents only) is shown Today, but the bottom bar
// read the requested path and underlined More, the sheet door that owns /tasks. The App now
// resolves every unmatched or not-permitted URL through ONE seam: the route chain yields null,
// one effect rewrites the address to "/" and the path state with it, and Today renders from
// that. The seven hand-written per-route redirects above it are now covered by the same seam.
const NAV: NavItem[] = navigation();
const bar = (path: string) => renderToStaticMarkup(createElement(MobileNavigation, {
  nav: NAV, path, open: false, onOpenChange: () => undefined, onNavigate: () => undefined,
}));
// The pinned doors mark themselves with aria-current; the More trigger is a button marked with data-active.
const current = (html: string) => [...html.matchAll(/<(?:a|button) ([^>]*)>(?:(?!<\/a>|<\/button>).)*?<span class="nm">([^<]*)<\/span>/gs)]
  .filter((m) => /aria-current="page"|data-active="true"/.test(m[1]!)).map((m) => m[2]);

test('the bar marks More for a parents-only path and Today for "/", so the seam must land on "/"', () => {
  expect(current(bar('/calendar/keeper'))).toEqual(['More']);
  expect(current(bar('/'))).toEqual(['Today']);
});

test('App resolves a URL nobody may open through one seam that lands on "/"', () => {
  const source = readFileSync(new URL('../client/src/App.tsx', import.meta.url), 'utf8');
  // The route chain ends in null, never in a Home render that leaves the path behind.
  expect(source).toContain("    ) : path === '/admin' && me.role === 'admin' ? (\n      <Admin remembrall={me.remembrall} go={go} />\n    ) : null);");
  expect(source).not.toMatch(/\) : \(\n\s+<Home key=/);
  // Today renders inside HomeDoor, the one seam that rewrites the address and the path state together.
  expect(source).toContain("const screen = routed ?? (\n    <HomeDoor path={path} land={() => { window.history.replaceState({}, '', '/'); setPath('/'); }}>");
  const door = source.slice(source.indexOf('export function HomeDoor('));
  expect(door.slice(0, door.indexOf('return <>{children}</>;'))).toContain("if (path !== '/') landRef.current();");
  // The parents-only Tasks door is still gated in the chain itself.
  expect(source).toContain("path === '/tasks/family' && me.role === 'admin'");
});
