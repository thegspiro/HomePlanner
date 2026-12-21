/**
 * The "Wall photos" section of /wall-settings (Pensieve wall photo sources,
 * Task 8; approved mockup var/mockup-wall-photos.html). The rules are pure and
 * driven here; the screens are rendered as markup.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  READY, PHOTOS_PATH, addingAfterMode, saveProblem, WallPhotosSection, WallPhotosView, sectionNotice, sentBody, togglePick,
  type SentPick, type WallSourcesPage, type WallSourcesServer,
} from '../client/src/screens/wall-settings/WallPhotosSection.tsx';
import { createAnswerOrder } from '../client/src/answer-order.ts';
import { installTinyDom } from './fixtures/tiny-dom.ts';
import { WALL_SETTINGS_SECTIONS, wallSettingsPage } from '../client/src/screens/wall-settings/sections.ts';

const pick = (kind: SentPick['kind'], role: SentPick['role'], id: string): SentPick => ({ server: 'primary', kind, role, id });
const row = (p: SentPick, name = p.id, missing = false) => ({ ...p, name, missing });

/** One server's section; `page` below is the one-server house the page drew before there could be more. */
const page = (over: Partial<WallSourcesServer> = {}): WallSourcesServer => ({
  server: 'primary', name: 'Immich', immich: 'ok', mode: 'matching', set: true, picks: [],
  albums: [{ id: 'a1', name: 'Best of 2024', count: 12 }, { id: 'a2', name: 'Screenshots', count: 3 }],
  tags: [{ id: 't1', name: 'Family/Holidays' }], tagsSupported: true, filterSupported: true, people: [{ id: 'p1', name: 'Maya' }], ...over,
});
const house = (...servers: WallSourcesServer[]): WallSourcesPage => ({ maxPicks: 20, picksUsed: servers.reduce((n, s) => n + s.picks.length, 0), servers });

const view = (p: WallSourcesServer | WallSourcesPage, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(WallPhotosView, { page: 'servers' in p ? p : house(p), problem: '', busy: false, adding: null, onMode: () => {}, onAdding: () => {}, onPick: () => {}, onRemove: () => {}, onBack: () => {}, ...extra }));

describe('picks, as the section sends them', () => {
  test('togglePick adds, removes, and moves an album from Show to Keep off', () => {
    const show = pick('album', 'include', 'a1');
    const added = togglePick([], show);
    expect(added).toEqual([show]);
    expect(togglePick(added, show)).toEqual([]);
    const moved = togglePick(added, pick('album', 'exclude', 'a1'));
    expect(moved).toEqual([pick('album', 'exclude', 'a1')]);
    // the same id as another kind is a different pick
    expect(togglePick(added, pick('tag', 'exclude', 'a1'))).toHaveLength(2);
  });

  test('the cap: an add past 20 is refused', () => {
    const full = Array.from({ length: 20 }, (_, i) => pick('album', 'include', `a${i}`));
    expect(togglePick(full, pick('tag', 'include', 'new'))).toBe(full);
    expect(togglePick(full, full[0]!)).toHaveLength(19);
  });

  test('sentBody is exactly the server, the mode and the four-key picks', () => {
    expect(sentBody('primary', 'all', [pick('person', 'include', 'p1')])).toEqual({ server: 'primary', mode: 'all', picks: [{ server: 'primary', kind: 'person', role: 'include', id: 'p1' }] });
    const s2: SentPick = { server: 's2', kind: 'album', role: 'exclude', id: 'b1' };
    expect(sentBody('s2', 'matching', [s2])).toEqual({ server: 's2', mode: 'matching', picks: [s2] });
  });

  test("the cap counts the other servers' picks too", () => {
    const some = Array.from({ length: 5 }, (_, i) => pick('album', 'include', `a${i}`));
    expect(togglePick(some, pick('tag', 'include', 'new'), 15)).toBe(some);
    expect(togglePick(some, pick('tag', 'include', 'new'), 14)).toHaveLength(6);
    // Moving a pick from Show to Keep off is no add.
    expect(togglePick(some, pick('album', 'exclude', 'a0'), 15)).toHaveLength(5);
  });
});

describe('the section\'s state lines', () => {
  test('sectionNotice gives the approved line for each mockup state', () => {
    const inc = [pick('album', 'include', 'a1')];
    expect(sectionNotice(page({ immich: 'offline' }), 'matching', inc)).toBe("Immich isn't answering right now.");
    expect(sectionNotice(page({ immich: 'not_connected' }), 'matching', inc)).toBe('Immich is not connected.');
    expect(sectionNotice(page(), 'matching', [])).toBe('Nothing is chosen, so the wall shows no photos.');
    expect(sectionNotice(page(), 'matching', [pick('album', 'exclude', 'a2')])).toBe('Nothing is chosen, so the wall shows no photos.');
    expect(sectionNotice(page(), 'matching', inc)).toBeNull();
    expect(sectionNotice(page(), 'all', [])).toBeNull();
  });
});

describe('renders the approved states', () => {
  test('whole library hides Show on the wall, keeps Keep off, and says phones see everything', () => {
    const html = view(page({ mode: 'all', picks: [row(pick('album', 'include', 'a1'), 'Best of 2024'), row(pick('album', 'exclude', 'a2'), 'Screenshots')] }));
    expect(html).not.toContain('Show on the wall');
    expect(html).toContain('Keep off the wall');
    expect(html).toContain('Screenshots');
    expect(html).toContain('2 of 20 picks used.');
    expect(html).toContain('Phones still see every photo.');
    expect(html).toContain('aria-pressed="true">Whole library');
  });

  test('matching with a missing pick and no picks of its own', () => {
    const html = view(page({ picks: [row(pick('album', 'include', 'gone'), "Grandma's visits", true)] }));
    expect(html).toContain('Missing in Immich');
    expect(html).toContain('aria-label="Remove Grandma&#x27;s visits"');
    expect(view(page())).toContain('Nothing is chosen, so the wall shows no photos.');
  });

  test('offline: the banner, the words, and every Add disabled while Remove and the modes stay on', () => {
    const html = view(page({ immich: 'offline', albums: null, tags: null, tagsSupported: null, people: [], picks: [row(pick('album', 'include', 'a1'), 'Best of 2024')] }));
    expect(html).toContain("Immich isn&#x27;t answering right now.");
    expect(html).toContain('You can still switch modes or remove picks.');
    const adds = html.match(/<button[^>]*class="wp-add"[^>]*>/g) ?? [];
    expect(adds.length).toBeGreaterThan(0);
    expect(adds.every((tag) => tag.includes('disabled'))).toBe(true);
    expect(html).not.toMatch(/<button[^>]*class="wp-rm"[^>]*disabled/);
    expect(html).not.toMatch(/<button[^>]*class="wp-mode"[^>]*disabled/);
  });

  test('tags unsupported', () => {
    const html = view(page({ tags: null, tagsSupported: false }));
    expect(html).toContain('Not available');
    expect(html).toContain("This Immich doesn&#x27;t support tags.");
  });

  test('an Immich older than 1.135: says so; Add and Only matching photos are off while Whole library and Remove stay usable', () => {
    const html = view(page({ filterSupported: false, picks: [row(pick('album', 'include', 'a1'), 'Best of 2024')] }));
    expect(html).toContain('Choosing photos for the wall needs Immich 1.135 or newer.');
    const adds = html.match(/<button[^>]*class="wp-add"[^>]*>/g) ?? [];
    expect(adds.length).toBeGreaterThan(0);
    for (const add of adds) expect(add).toContain('disabled');
    expect(html).not.toMatch(/<button[^>]*class="wp-rm"[^>]*disabled/);
    expect(html).not.toMatch(/<button[^>]*class="wp-mode"[^>]*disabled[^>]*>Whole library</);
    expect(html).toMatch(/<button[^>]*class="wp-mode"[^>]*disabled[^>]*>Only matching photos</);
    expect(view(page())).not.toContain('needs Immich 1.135');
    expect(view(page())).not.toMatch(/<button[^>]*class="wp-mode"[^>]*disabled/);
  });

  test('an Immich older than 1.135 while matching with a Keep off pick: Whole library and Remove stay usable', () => {
    const html = view(page({ filterSupported: false, mode: 'matching', picks: [row(pick('album', 'exclude', 'a1'), 'Screenshots')] }));
    expect(html).toMatch(/<button[^>]*class="wp-mode"[^>]*aria-pressed="false"[^>]*>Whole library</);
    expect(html).not.toMatch(/<button[^>]*class="wp-mode"[^>]*disabled[^>]*>Whole library</);
    expect(html).toContain('aria-label="Remove Screenshots"');
    expect(html).not.toMatch(/<button[^>]*class="wp-rm"[^>]*disabled/);
  });

  test('not connected: a short line, and nothing can be edited', () => {
    const html = view(page({ immich: 'not_connected', albums: null, tags: null, tagsSupported: null, people: [] }));
    expect(html).toContain('Immich is not connected.');
    const buttons = html.match(/<button[^>]*class="wp-(add|mode|rm)"[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every((tag) => tag.includes('disabled'))).toBe(true);
  });

  test('Add opens an inline list of what is not yet picked', () => {
    const html = view(page({ picks: [row(pick('album', 'include', 'a1'), 'Best of 2024')] }), { adding: { server: 'primary', kind: 'album', role: 'include' } });
    expect(html).toContain('Screenshots');
    expect(html).toContain('data-choice="a2"');
    expect(html).not.toContain('data-choice="a1"');
  });
});

describe('one section per server', () => {
  const today = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/wall-photos-one-server.json'), 'utf8')) as Record<string, string>;
  const fullest = page({ picks: [row(pick('album', 'include', 'a1'), 'Best of 2024'), row(pick('album', 'exclude', 'gone'), 'Gone', true)] });
  const s2 = (over: Partial<WallSourcesServer> = {}) => page({
    server: 's2', name: 'Downstairs', mode: 'matching', albums: [{ id: 'b1', name: 'Cabin', count: 4 }],
    picks: [row({ server: 's2', kind: 'album', role: 'include', id: 'b1' }, 'Cabin')], ...over,
  });

  test("one server renders exactly as today's page", () => {
    // Pinned from the page as it was drawn before there could be more than one server.
    expect(view(fullest, { adding: { server: 'primary', kind: 'album', role: 'include' } })).toBe(today.matchingWithAddOpen!);
    expect(view(page({ ...fullest, immich: 'offline', albums: null, tags: null, tagsSupported: null, filterSupported: null, people: [] }))).toBe(today.offline!);
    expect(view(fullest)).not.toContain('wp-srv');
  });

  test("two servers: each headed by its name, with where it was set, and the count across both", () => {
    const html = view(house(page({ name: 'Upstairs', mode: 'all', picks: [row(pick('album', 'exclude', 'a2'), 'Screenshots')] }), s2()));
    expect(html).toContain('<h2 class="wp-srv">Upstairs<small>Set in .env</small></h2>');
    expect(html).toContain('<h2 class="wp-srv">Downstairs<small>Added on the Keeper&#x27;s Desk</small></h2>');
    expect(html.indexOf('Upstairs')).toBeLessThan(html.indexOf('Downstairs'));
    expect(html).toContain('<h3>Which photos</h3>');
    expect(html).not.toContain('<h2>Which photos</h2>');
    expect(html.match(/<h3>Which photos<\/h3>/g)).toHaveLength(2);
    expect(html.match(/<h3>Show on the wall<\/h3>/g)).toHaveLength(1);
    expect(html.match(/<h3>Keep off the wall<\/h3>/g)).toHaveLength(2);
    expect(html).toContain('2 of 20 picks used across both servers.');
    expect(html.match(/Phones still see every photo\./g)).toHaveLength(1);
    expect(view(house(page(), s2(), s2({ server: 's3', name: 'Attic' })))).toContain('picks used across all 3 servers.');
  });

  test('two servers, one away: its own line, only its Add buttons stop', () => {
    const html = view(house(page({ name: 'Upstairs', mode: 'all' }), s2({ immich: 'offline', albums: null, tags: null, tagsSupported: null, filterSupported: null, people: [] })));
    expect(html).toContain('<p class="wp-warn" role="alert">Downstairs isn&#x27;t answering right now. You can still switch its mode or remove its picks.</p>');
    expect(html).not.toContain('Immich isn&#x27;t answering');
    expect(html).not.toContain('You can still switch modes or remove picks.');
    const [up, down] = html.split('<h2 class="wp-srv">Downstairs');
    expect((up!.match(/<button[^>]*class="wp-add"[^>]*>/g) ?? []).every((tag) => !tag.includes('disabled'))).toBe(true);
    const downAdds = down!.match(/<button[^>]*class="wp-add"[^>]*>/g) ?? [];
    expect(downAdds.length).toBeGreaterThan(0);
    expect(downAdds.every((tag) => tag.includes('disabled'))).toBe(true);
    expect(down).not.toMatch(/<button[^>]*class="wp-(rm|mode)"[^>]*disabled/);
  });

  test('an Add list opens under its own server only; the house cap turns every Add off', () => {
    const both = house(page({ name: 'Upstairs' }), s2({ picks: [] }));
    const html = view(both, { adding: { server: 's2', kind: 'album', role: 'include' } });
    expect(html).toContain('data-choice="b1"');
    expect(html).not.toContain('data-choice="a1"');
    // The house is full when every server's picks together reach the cap: each Add is off.
    const full = { ...house(page({ name: 'Upstairs' }), s2()), picksUsed: 20 };
    const adds = view(full).match(/<button[^>]*class="wp-add"[^>]*>/g) ?? [];
    expect(adds.length).toBeGreaterThan(0);
    expect(adds.every((tag) => tag.includes('disabled'))).toBe(true);
  });
});

describe('a house whose only server is a page server', () => {
  const only = page({ server: 's2', name: 'Downstairs', mode: 'all', picks: [row({ server: 's2', kind: 'album', role: 'exclude', id: 'b1' }, 'Cabin')] });

  test('it draws as the one-server page: no heading', () => {
    const html = view(only);
    expect(html).not.toContain('wp-srv');
    expect(html).toContain('<h2>Which photos</h2>');
    expect(html).toContain('1 of 20 picks used.');
  });

  test("its saves send server: 's2'", async () => {
    const dom = installTinyDom();
    const original = globalThis.fetch;
    const sent: { method: string; body: unknown }[] = [];
    const answer: WallSourcesPage = house(only);
    globalThis.fetch = (async (_path: unknown, init: RequestInit = {}) => {
      sent.push({ method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : null });
      return Response.json(answer);
    }) as typeof fetch;
    try {
      const { createRoot } = await import('react-dom/client');
      const { act } = await import('react');
      const root = createRoot(dom.container as unknown as HTMLElement);
      await act(async () => { root.render(createElement(WallPhotosSection, { go: () => {} } as never)); });
      await act(async () => { await Promise.resolve(); });
      const reactProps = <T,>(el: unknown) => Object.entries(el as object).find(([key]) => key.startsWith('__reactProps$'))![1] as T;
      const remove = dom.container.querySelector('[aria-label="Remove Cabin"]');
      expect(remove).not.toBeNull();
      await act(async () => { reactProps<{ onClick: () => void }>(remove).onClick(); await Promise.resolve(); });
      const modes = dom.container.querySelectorAll('.wp-mode');
      await act(async () => { reactProps<{ onClick: () => void }>(modes[1]).onClick(); await Promise.resolve(); });
      const puts = sent.filter((s) => s.method === 'PUT').map((s) => s.body);
      expect(puts).toEqual([
        { server: 's2', mode: 'all', picks: [] },
        { server: 's2', mode: 'matching', picks: [{ server: 's2', kind: 'album', role: 'exclude', id: 'b1' }] },
      ]);
      await act(async () => { root.unmount(); });
    } finally {
      globalThis.fetch = original;
      dom.restore();
    }
  });
});

describe('where the section lives', () => {
  test('the section is listed on /wall-settings for a parent only', () => {
    expect(READY).toBe(true);
    expect(PHOTOS_PATH).toBe('/api/m/pensieve/wall-sources');
    const ids = WALL_SETTINGS_SECTIONS.map((s) => s.id);
    expect(ids.indexOf('photos')).toBe(ids.indexOf('night') - 1);
    expect(wallSettingsPage('/wall-settings/photos', 'admin')).toBe('photos');
    expect(wallSettingsPage('/wall-settings/photos', 'member')).toBeNull();
  });

  test('its css has no raw colours and no background transitions', () => {
    const css = readFileSync(join(import.meta.dir, '../client/src/screens/wall-settings/wall-photos.css'), 'utf8');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/transition:[^;]*background/);
    expect(css).not.toContain('overflow-x: hidden');
  });
});

describe('edge states', () => {
  test('offline with matching and no include picks says both lines', () => {
    const html = view(page({ immich: 'offline', albums: null, tags: null, tagsSupported: null, people: [] }));
    expect(html).toContain('Immich isn&#x27;t answering right now.');
    expect(html).toContain('Nothing is chosen, so the wall shows no photos.');
  });

  test('a mode switch closes the open Add list', () => {
    expect(addingAfterMode({ server: 'primary', kind: 'album', role: 'include' })).toBeNull();
  });

  test('a stale failed save says nothing; the newest failed save does', () => {
    const order = createAnswerOrder();
    const older = order.ask();
    const newer = order.ask();
    // a newer save's answer is shown first; the older one then fails late
    expect(order.show(newer)).toBe(true);
    expect(saveProblem(order, older, new Error('old'))).toBeNull();
    const latest = order.ask();
    expect(saveProblem(order, latest, new Error('new'))).toBe('new');
  });
});
