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
  READY, PHOTOS_PATH, addingAfterMode, saveProblem, WallPhotosView, sectionNotice, sentBody, togglePick,
  type SentPick, type WallSourcesPage,
} from '../client/src/screens/wall-settings/WallPhotosSection.tsx';
import { createAnswerOrder } from '../client/src/answer-order.ts';
import { WALL_SETTINGS_SECTIONS, wallSettingsPage } from '../client/src/screens/wall-settings/sections.ts';

const pick = (kind: SentPick['kind'], role: SentPick['role'], id: string): SentPick => ({ server: 'primary', kind, role, id });
const row = (p: SentPick, name = p.id, missing = false) => ({ ...p, name, missing });

const page = (over: Partial<WallSourcesPage> = {}): WallSourcesPage => ({
  immich: 'ok', mode: 'matching', set: true, maxPicks: 20, picks: [],
  albums: [{ id: 'a1', name: 'Best of 2024', count: 12 }, { id: 'a2', name: 'Screenshots', count: 3 }],
  tags: [{ id: 't1', name: 'Family/Holidays' }], tagsSupported: true, filterSupported: true, people: [{ id: 'p1', name: 'Maya' }], ...over,
});

const view = (p: WallSourcesPage, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(WallPhotosView, { page: p, problem: '', busy: false, adding: null, onMode: () => {}, onAdding: () => {}, onPick: () => {}, onRemove: () => {}, onBack: () => {}, ...extra }));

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

  test('sentBody is exactly mode and the four-key picks', () => {
    expect(sentBody('all', [pick('person', 'include', 'p1')])).toEqual({ mode: 'all', picks: [{ server: 'primary', kind: 'person', role: 'include', id: 'p1' }] });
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
    const html = view(page({ picks: [row(pick('album', 'include', 'a1'), 'Best of 2024')] }), { adding: { kind: 'album', role: 'include' } });
    expect(html).toContain('Screenshots');
    expect(html).toContain('data-choice="a2"');
    expect(html).not.toContain('data-choice="a1"');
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
    expect(addingAfterMode({ kind: 'album', role: 'include' })).toBeNull();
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
