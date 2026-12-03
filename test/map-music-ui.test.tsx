import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { api, type MapDevice } from '../client/src/api.ts';
import { MapMusicModal, mapMusicSelectionBody, mapMusicDestinationLabel, captureMapMusicViewport } from '../client/src/screens/MapMusic.tsx';
import { readFileSync } from 'node:fs';

const device = { entity_id: 'media_player.starter_kitchen', kind: 'media', display_name: 'Kitchen speaker', state: 'playing', room: 'kitchen', floor: 1, x: 20, y: 20, hero: 1, room_x: null, room_y: null } as MapDevice;
test('music card opens with an explicit room destination and disabled commands until current permission/state arrives', () => {
  const html = renderToStaticMarkup(<MapMusicModal device={device} onClose={() => {}} />);
  expect(html).toContain('role="dialog"'); expect(html).toContain('aria-modal="true"');
  expect(html).toContain('These controls change the real house speakers.');
  expect(html).toContain('<option value="room" selected="">This room');
  expect(html).toContain('All mapped speakers'); expect(html).toContain('Search Spotify songs and playlists');
  expect(html).toContain('<button type="button" disabled="">Resume this room</button>');
  expect(html).toContain('<button type="button" disabled="">Pause this room</button>');
});
test('Map music uses root shared routes, safely encodes queries, and passes request cancellation', async () => {
  const original = globalThis.fetch; const calls: Array<{ path: string; init: RequestInit }> = [];
  globalThis.fetch = (async (path, init = {}) => { calls.push({ path: String(path), init }); return Response.json({ ok: true, items: [], next_offset: null }); }) as typeof fetch;
  try {
    const controller = new AbortController();
    await api.mapMusicLibrary(20, controller.signal);
    await api.mapMusicSearch('song & ? /', 0, controller.signal);
    expect(calls.map(c => c.path)).toEqual(['/api/m/map/music/library?offset=20', '/api/m/map/music/search?q=song%20%26%20%3F%20%2F&offset=0']);
    expect(calls.every(c => !c.init.body && c.init.signal === controller.signal)).toBe(true);
    await api.mapMusicPlay({ entity_id: device.entity_id, selection: 'opaque-fixture', target: 'room', topology: 'topology-fixture' }, controller.signal);
    expect(calls[2].init.method).toBe('POST'); expect(JSON.parse(String(calls[2].init.body))).toEqual({ entity_id: device.entity_id, selection: 'opaque-fixture', target: 'room', topology: 'topology-fixture' });
  } finally { globalThis.fetch = original; }
});
test('music card uses defined design tokens and contains no color transitions', () => {
  const css = readFileSync(new URL('../client/src/screens/map-music.css', import.meta.url), 'utf8');
  const tokens = readFileSync(new URL('../design/tokens.css', import.meta.url), 'utf8');
  const references = [...css.matchAll(/var\((--[\w-]+)\)/g)].map(match => match[1]);
  expect(references.length).toBeGreaterThan(10);
  for (const reference of references) expect(tokens).toContain(`${reference}:`);
  expect(css).not.toMatch(/transition:[^;]*(background|color)/);
});
test('a music choice pins the reviewed topology and cannot silently target changed rooms or playback', () => {
  const choice = { item: { selection: 'chosen-fixture', title: 'Song', artist: 'Artist', type: 'track' as const }, topology: 'reviewed-topology' };
  expect(mapMusicSelectionBody(device.entity_id, choice, 'reviewed-topology', 'all', false)).toMatchObject({ selection: 'chosen-fixture', topology: 'reviewed-topology', target: 'all' });
  expect(mapMusicSelectionBody(device.entity_id, choice, 'changed-topology', 'all', false)).toBeNull();
  expect(mapMusicSelectionBody(device.entity_id, null, 'changed-topology', 'room', false)).toBeNull();
});
test('destination preview matches availability and the explicit TV takeover choice', () => {
  expect(mapMusicDestinationLabel(device, false)).toBe('Kitchen speaker · included');
  expect(mapMusicDestinationLabel({ ...device, extra: { tv_audio: true } }, false)).toBe('Kitchen speaker · TV or line-in audio · excluded');
  expect(mapMusicDestinationLabel({ ...device, extra: { tv_audio: true } }, true)).toBe('Kitchen speaker · TV or line-in audio will be replaced');
  expect(mapMusicDestinationLabel({ ...device, state: 'unavailable', extra: { tv_audio: true } }, true)).toBe('Kitchen speaker · unavailable · excluded');
});
test('music rerenders preserve modal and catalogue scroll and recover focus when the command is disabled or an item is replaced', () => {
  const focusCalls: Array<{ target: string; options: FocusOptions }> = [];
  const page = { activeElement: null as unknown, body: {} };
  const list = { scrollTop: 112, scrollLeft: 0 };
  const button = { disabled: false, isConnected: true, matches: () => button.disabled, focus: (options: FocusOptions) => { focusCalls.push({ target: 'button', options }); page.activeElement = button; } };
  const modal = { isConnected: true, ownerDocument: page, scrollTop: 420, scrollLeft: 0, querySelectorAll: () => [list], contains: (element: unknown) => element === modal || element === button && button.isConnected, focus: (options: FocusOptions) => { focusCalls.push({ target: 'dialog', options }); page.activeElement = modal; } };
  page.activeElement = button;
  const restorePending = captureMapMusicViewport(modal as unknown as HTMLElement);
  button.disabled = true; page.activeElement = page.body; modal.scrollTop = 0; list.scrollTop = 0;
  restorePending();
  expect(focusCalls).toEqual([{ target: 'dialog', options: { preventScroll: true } }]);
  expect(page.activeElement).toBe(modal); expect(modal.scrollTop).toBe(420); expect(list.scrollTop).toBe(112);
  button.disabled = false; page.activeElement = button;
  const restoreCatalogue = captureMapMusicViewport(modal as unknown as HTMLElement);
  button.isConnected = false; page.activeElement = page.body; modal.scrollTop = 0;
  restoreCatalogue();
  expect(page.activeElement).toBe(modal); expect(modal.scrollTop).toBe(420);
  button.isConnected = true; page.activeElement = button;
  captureMapMusicViewport(modal as unknown as HTMLElement)();
  expect(focusCalls.at(-1)).toEqual({ target: 'button', options: { preventScroll: true } });
  const closed = captureMapMusicViewport(modal as unknown as HTMLElement);
  modal.isConnected = false; page.activeElement = page.body;
  const count = focusCalls.length; closed(); expect(focusCalls.length).toBe(count);
});
