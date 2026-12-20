// The parents' hub at /wall-settings: the ready sections, in their order, as rows on two cream
// cards (the coin's own name, then "The wall"), each row naming its section and the line its
// own page opens with. Before this the hub had no styles and read as browser-blue links on the
// dark ground.
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Person } from '../client/src/api.ts';
import { setWords } from '../client/src/words.ts';
import { WallSettings } from '../client/src/screens/wall-settings/WallSettings.tsx';
import { WALL_SETTINGS_SECTIONS } from '../client/src/screens/wall-settings/sections.ts';

const ROOT = join(import.meta.dir, '..');
const me = { id: 'u1', name: 'Alex', role: 'admin' } as unknown as Person;
const hub = () => renderToStaticMarkup(createElement(WallSettings, { me, page: 'hub', go: () => {} }));

afterEach(() => setWords({}));

describe('the wall settings hub', () => {
  test('every section carries a note and a group, and the Koin group is lane G exactly', () => {
    for (const s of WALL_SETTINGS_SECTIONS) {
      expect(s.note.trim().length, s.id).toBeGreaterThan(0);
      expect(['koin', 'wall']).toContain(s.group);
    }
    expect(WALL_SETTINGS_SECTIONS.filter((s) => s.group === 'koin').map((s) => s.id))
      .toEqual(WALL_SETTINGS_SECTIONS.filter((s) => s.lane === 'G').map((s) => s.id));
  });

  test('the page has a title, and the two groups are headed by the coin name and "The wall"', () => {
    const html = hub();
    expect(html).toContain('<h1 class="page-title">The kitchen wall</h1>');
    expect(html).toContain('class="page-subtitle"');
    const heads = [...html.matchAll(/<h2 class="ws-hub-head">([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(heads).toEqual(['Burrow Koin', 'The wall']);
  });

  test('the group heading follows the house\'s coin name', () => {
    setWords({ branding: { coinName: 'Silver Pennies' } });
    expect(hub()).toContain('<h2 class="ws-hub-head">Silver Pennies</h2>');
  });

  test('the ready sections are rows in their order, each linking to its page with its name and note', () => {
    const html = hub();
    const ready = WALL_SETTINGS_SECTIONS.filter((s) => s.ready);
    const ids = [...html.matchAll(/data-wall-setting="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(ready.map((s) => s.id));
    for (const s of ready) {
      expect(html).toContain(`href="/wall-settings/${s.id}"`);
      const row = html.slice(html.indexOf(`data-wall-setting="${s.id}"`));
      expect(row).toMatch(new RegExp(`^[^]*?<span class="ws-hub-name">${s.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</span>`));
      expect(row.slice(0, 400)).toContain('class="ws-hub-note"');
    }
  });

  test('a group with no ready section is not drawn', () => {
    const saved = WALL_SETTINGS_SECTIONS.map((s) => s.ready);
    const list = WALL_SETTINGS_SECTIONS as unknown as { ready: boolean; group: string }[];
    try {
      for (const s of list) if (s.group === 'koin') s.ready = false;
      const html = hub();
      expect(html).not.toContain('Burrow Koin');
      expect(html).toContain('<h2 class="ws-hub-head">The wall</h2>');
    } finally {
      list.forEach((s, i) => { s.ready = saved[i]!; });
    }
  });

  test('the hub\'s stylesheet: tokens only, no background transition, 64 px rows, and the screen imports it', () => {
    const css = readFileSync(join(ROOT, 'client/src/screens/wall-settings/wall-settings.css'), 'utf8');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/transition:[^;]*background/);
    expect(css).toMatch(/\.ws-hub-list a\s*\{[^}]*min-height:\s*64px/);
    expect(css).toMatch(/\.ws-hub-list\s*\{[^}]*background:\s*var\(--surface\)/);
    expect(css).toMatch(/\.ws-hub-head\s*\{[^}]*color:\s*var\(--on-bg/);
    const tsx = readFileSync(join(ROOT, 'client/src/screens/wall-settings/WallSettings.tsx'), 'utf8');
    expect(tsx).toContain("import './wall-settings.css';");
  });
});
