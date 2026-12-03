/**
 * ISC-13 (run ISA burrow-wall-command-center): every block the wall shows today
 * is on the home board or one tap from it. The places live in the lanes'
 * contract (`WALL_BLOCK_PLACES`); the blocks come from the server's registry
 * (every module with a `panel`) and from the real GET /api/panel answer. A
 * future module that puts a block on the wall fails here until it is placed.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApp } from '../server/app.ts';
import type { BurrowModule } from '../server/module.ts';
import { MODULES } from '../server/modules/index.ts';
import { seedUsers } from '../server/seed.ts';
import type { MapDevice, MapPanelBlock } from '../client/src/api.ts';
import { musicCard } from '../client/src/wall/home/music.ts';
import { MusicCard } from '../client/src/wall/home/MusicCard.tsx';
import { WALL_BLOCK_PLACES, WALL_DOCK, type WallView } from '../client/src/wall/contract.ts';

const VIEWS: readonly WallView[] = ['home', 'day', 'family', 'house'];
const DOOR_IDS = WALL_DOCK.map((d) => d.id as string).filter((id) => id !== 'pat');

/** Modules that put a block on the wall and have no place on it. */
function unplaced(mods: readonly Pick<BurrowModule, 'id' | 'panel'>[], places: Record<string, readonly WallView[]>): string[] {
  return mods.filter((m) => typeof m.panel === 'function').map((m) => m.id).filter((id) => !(places[id]?.length));
}

let tmp: string;
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'burrow-wall-blocks-')); });
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('ISC-13 every wall block is on the home board or one tap away', () => {
  test('reachable: each registered module with a wall block has a place', () => {
    const withBlocks = MODULES.filter((m) => typeof m.panel === 'function').map((m) => m.id);
    expect(withBlocks.length, 'the registry corpus is not empty').toBeGreaterThan(5);
    expect(unplaced(MODULES, WALL_BLOCK_PLACES)).toEqual([]);
  });

  test('reachable: a new module with a wall block and no place is caught', () => {
    const future = { id: 'future-module', panel: () => ({}) } as Pick<BurrowModule, 'id' | 'panel'>;
    expect(unplaced([...MODULES, future], WALL_BLOCK_PLACES)).toEqual(['future-module']);
    // A module that stays off the wall needs no place.
    const offWall = { id: 'quiet-module' } as Pick<BurrowModule, 'id' | 'panel'>;
    expect(unplaced([...MODULES, offWall], WALL_BLOCK_PLACES)).toEqual([]);
  });

  test('reachable: every place is the home board or a door the dock opens, and none is stale', () => {
    const registered = new Set(MODULES.filter((m) => typeof m.panel === 'function').map((m) => m.id));
    for (const [id, places] of Object.entries(WALL_BLOCK_PLACES)) {
      expect(registered.has(id), `${id} is placed but has no wall block in the registry`).toBe(true);
      expect(places.length, `${id} has no place`).toBeGreaterThan(0);
      for (const place of places) {
        expect(VIEWS, `${id}: ${place} is not a wall view`).toContain(place);
        if (place !== 'home') expect(DOOR_IDS, `${id}: ${place} is not a dock door`).toContain(place);
      }
    }
  });

  test('reachable: every block in the real GET /api/panel answer is placed', async () => {
    const app = createApp(join(tmp, 'blocks.sqlite'));
    try {
      seedUsers(app.db);
      const res = await app.fetch(new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { blocks: Record<string, unknown> };
      const shown = Object.keys(body.blocks);
      expect(shown.length, 'the wall answer corpus is not empty').toBeGreaterThan(5);
      expect(shown.filter((id) => !(WALL_BLOCK_PLACES[id]?.length))).toEqual([]);
    } finally {
      app.db.close();
    }
  });
});

/** ISC-164: a speaker that is playing is the Music card, whatever title it reports. */
function speaker(state: string, extra: MapDevice['extra']): MapPanelBlock {
  const device: MapDevice = {
    entity_id: 'media_player.starter_kitchen', kind: 'media', room: 'Kitchen', floor: 1, x: null, y: null, hero: 0,
    room_x: null, room_y: null, display_name: 'Kitchen', state, extra,
  };
  return { devices: [device] } as MapPanelBlock;
}

describe('ISC-164 the Music card shows a playing speaker with no title', () => {
  test('no title: a playing speaker is the card with its pause control, and names no track', () => {
    for (const extra of [{ speaker: true }, { speaker: true, title: '   ' }]) {
      const map = speaker('playing', extra);
      expect(musicCard(map).kind).toBe('player');
      const html = renderToStaticMarkup(createElement(MusicCard, { map, busy: false, problem: '', onMedia: () => {} }));
      expect(html).toContain('aria-label="Pause"');
      expect(html).not.toContain('Nothing playing');
      expect(html).toContain('Playing');
    }
  });

  test('no title: Pause on a speaker with no title leaves it on the card, with Play to resume it', () => {
    // The reviewer's order: the card shows Pause for a speaker playing with no
    // title; after Pause the house reports it paused, still with no title.
    for (const extra of [{ speaker: true }, { speaker: true, title: '   ' }]) {
      const map = speaker('paused', extra);
      expect(musicCard(map)).toMatchObject({ kind: 'player', entityId: 'media_player.starter_kitchen', state: 'paused', title: 'Kitchen', by: 'Paused' });
      const html = renderToStaticMarkup(createElement(MusicCard, { map, busy: false, problem: '', onMedia: () => {} }));
      expect(html).toContain('aria-label="Play"');
      expect(html).not.toContain('Nothing playing');
      expect(html).not.toContain('<span>Playing</span>');
      expect(html).toContain('Kitchen · Paused');
    }
    // A speaker that is idle or off has nothing paused on it: the card says nothing is playing.
    for (const state of ['idle', 'off', 'standby']) expect(musicCard(speaker(state, { speaker: true })).kind).toBe('idle');
  });

  test('Pause keeps the card on the speaker it paused, even with another speaker in the house left paused', () => {
    // The same fault through the ranking: the house has a second speaker still
    // paused from yesterday, with a title. After Pause on the kitchen, the card
    // must not switch to that one, or Play would resume the wrong room.
    const kitchen = speaker('paused', { speaker: true }).devices[0]!;
    const living: MapDevice = { ...kitchen, entity_id: 'media_player.living', display_name: 'Living', room: 'Living', extra: { speaker: true, title: 'Yesterday' } };
    const map = { devices: [living, kitchen] } as MapPanelBlock;
    expect(musicCard(map, 'media_player.starter_kitchen')).toMatchObject({ kind: 'player', entityId: 'media_player.starter_kitchen', state: 'paused' });
    // Music starting anywhere else is still what the card shows.
    const elsewhere = { devices: [{ ...living, state: 'playing' }, kitchen] } as MapPanelBlock;
    expect(musicCard(elsewhere, 'media_player.starter_kitchen')).toMatchObject({ entityId: 'media_player.living', state: 'playing' });
    // The card hands in the player it showed last.
    const card = readFileSync(new URL('../client/src/wall/home/MusicCard.tsx', import.meta.url), 'utf8');
    expect(card).toContain('const view = musicCard(map, last);');
  });

  test('a titled paused speaker still shows, with Play', () => {
    expect(musicCard(speaker('paused', { title: 'Psalm 23' }))).toMatchObject({ kind: 'player', state: 'paused', title: 'Psalm 23' });
  });
});

describe('the Music card says "Nothing playing" only when a read says so', () => {
  const render = (map: MapPanelBlock | null | undefined) =>
    renderToStaticMarkup(createElement(MusicCard, { map, busy: false, problem: '', onMedia: () => {} }));

  test('the wall starts with the panel unreachable: no Map block, so the card does not know yet, and never claims silence', () => {
    for (const map of [undefined, null]) {
      expect(musicCard(map).kind).toBe('unknown');
      const html = render(map);
      expect(html).not.toContain('Nothing playing');
      expect(html).toContain('Not sure what is playing');
      expect(html).toContain('The speakers are not on the wall yet');
      expect(html).toContain('data-playing="false"');
      expect(html).not.toContain('<button');
    }
  });

  test('a read of the house with no speaker playing is the one that says "Nothing playing"', () => {
    for (const map of [{ devices: [] } as unknown as MapPanelBlock, speaker('idle', { speaker: true })]) {
      expect(musicCard(map).kind).toBe('idle');
      expect(render(map)).toContain('Nothing playing');
    }
  });
});
