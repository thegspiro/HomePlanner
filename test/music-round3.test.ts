import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from '../server/app.ts';
import { configureHomeAssistant } from '../server/ha.ts';
import { music } from '../server/modules/music/index.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { musicApp } from './music.test.ts';
import { houseFixture } from './music-ha.test.ts';

afterEach(() => configureHomeAssistant(null));
const item = { id: 'spotify:track:1234567890123456789012', type: 'track', title: 'Fixture song', subtitle: 'Fixture artist', art: null };

test('a historical heart outside today\'s artwork allowlist exports unchanged and the no-push backup completes', () => {
  const folder = join(import.meta.dir, '../.build/music', `round-3-backup-${randomUUID()}`);
  mkdirSync(folder, { recursive: true });
  const source = join(folder, 'source.sqlite'); const app = createApp(source); seedUsers(app.db);
  const historical = { ...item, art: 'https://old-cover.fixture.invalid/art.jpg' };
  const at = '2026-10-11T00:00:00.000Z';
  try {
    app.db.query('INSERT INTO music_hearts VALUES(?,?,?,?)').run(userId('leo'), item.id, JSON.stringify(historical), at);
    app.db.query('INSERT INTO music_home_speakers VALUES(?,?)').run(userId('leo'), 'media_player.retired_fixture');
    const files = music.exportContent(app.db);
    expect(JSON.parse(files.find(f => f.path === 'music/hearts.json')!.content!)).toEqual([{ user: 'leo', item: historical, at }]);
    expect(JSON.parse(files.find(f => f.path === 'music/home-speakers.json')!.content!)).toEqual([{ user: 'leo', room: 'media_player.retired_fixture' }]);
  } finally { app.db.close(); }
  const result = Bun.spawnSync(['bun', 'server/export.ts'], {
    cwd: join(import.meta.dir, '..'), timeout: 20000,
    env: { ...process.env, BURROW_DB: source, BURROW_MEDIA: join(folder, 'media'), BURROW_BACKUP: join(folder, 'snapshots'), BURROW_EXPORT: join(folder, 'export') },
  });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(result.stdout.toString()).toContain('Exported');
  expect(JSON.parse(readFileSync(join(folder, 'export/music/hearts.json'), 'utf8'))).toEqual([{ user: 'leo', item: historical, at }]);
}, 25000);

test('restore names the bad Music file and zero-based row while keeping earlier rows atomic', () => {
  const { app } = musicApp();
  try {
    const rows = [{ user: 'leo', item, at: '2026-10-11T00:00:00.000Z' }, { user: 'nora', item: { ...item, art: 'https://old-cover.fixture.invalid/art.jpg' }, at: '2026-10-11T00:00:00.000Z' }];
    const files = [{ path: 'music/hearts.json', content: JSON.stringify(rows) }, { path: 'music/home-speakers.json', content: '[]' }];
    expect(() => music.restore!(app.db, files, peopleInDb(app.db), new TextNormalization())).toThrow('music/hearts.json row 1');
    expect(music.exportContent(app.db)).toEqual([]);
    files[0]!.content = '[]'; files[1]!.content = JSON.stringify([{ user: 'leo', room: 'media_player.retired_fixture' }]);
    expect(() => music.restore!(app.db, files, peopleInDb(app.db), new TextNormalization())).toThrow('music/home-speakers.json row 0');
    expect(music.exportContent(app.db)).toEqual([]);
  } finally { app.db.close(); }
});

test('a grouped courtesy confirmation survives song advance on the first tap', async () => {
  const f = houseFixture(4); const group = [f.sonos[0]!, f.sonos[4]!];
  for (const id of group) f.states.get(id)!.attributes.group_members = group;
  await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    const album = { ...item, type: 'album', id: 'spotify:album:1234567890123456789012' };
    expect((await call('/play', { room: group[0], item: album }, 'leo')).outcome).toBe('confirmed'); f.tick();
    const request = { room: group[0], rooms: [...group, f.sonos[1]!] };
    const prompt = await call('/group', request, 'nora');
    expect(prompt.question.people.map((p: any) => p.name)).toEqual(['Leo', 'Leo']);
    f.queue.current_index++; f.queue.current_item = structuredClone(f.queue.next_item); f.queue.items += 25;
    for (const id of group) f.states.get(id)!.attributes.media_title = f.queue.current_item.name;
    expect((await call('/group', { ...request, confirmation: prompt.confirmation }, 'nora')).outcome).toBe('confirmed');
    expect(f.calls.filter(c => c.path.endsWith('/join'))).toHaveLength(1);
  } finally { app.db.close(); f.client.stop(); }
});

for (const advance of [false, true]) test(`an album-add confirmation survives the owner inserting a song${advance ? ' and advancing into it' : ''}`, async () => {
  const f = houseFixture(4); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp(); const room = f.sonos[0]!;
  try {
    expect((await call('/play', { room, item: { ...item, type: 'album', id: 'spotify:album:1234567890123456789012' } }, 'leo')).outcome).toBe('confirmed'); f.tick();
    const request = { room, item: { ...item, type: 'album', id: 'spotify:album:1234567890123456789012' }, enqueue: 'add' };
    const prompt = await call('/play', request, 'nora');
    expect(prompt.outcome).toBe('takeover');
    expect((await call('/play', { room, item, enqueue: 'next' }, 'leo')).outcome).toBe('confirmed'); f.tick();
    if (advance) {
      f.queue.current_index++; f.queue.current_item = structuredClone(f.queue.next_item);
      f.states.get(room)!.attributes.media_title = f.queue.current_item.name;
    }
    expect((await call('/play', { ...request, confirmation: prompt.confirmation }, 'nora')).outcome).toBe('confirmed');
    expect((await call('/play', { room, item }, 'nora')).question.people[0].name).toBe('Leo');
  } finally { app.db.close(); f.client.stop(); }
});

test('Music refusal wording gives a child a next step without registry or payload jargon', async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    expect((await call('/favorites', { item, saved: 'yes' }, 'nora', 400)).message).toBe('Choose Save or Unsave for this favorite.');
    expect((await call('/group', { room: f.sonos[0], ungroup: 'yes' }, 'nora', 400)).message).toBe('Choose Group or Ungroup.');
    await f.client.musicPlayers(); f.refuseRegistries();
    for (let i = 0; i < 31; i++) f.tick();
    for (const [path, body] of [['/rooms', undefined], ['/play', { room: f.sonos[0], item }], ['/group', { room: f.sonos[0], rooms: [f.sonos[0], f.sonos[4]] }], ['/control', { room: f.sonos[0], action: 'pause' }]] as const) {
      expect((await call(path, body, 'nora', 503)).message).toBe('The speakers could not be paired. Ask a parent to check the house connection.');
    }
    expect(f.calls).toHaveLength(0);
  } finally { app.db.close(); f.client.stop(); }
});

for (const enqueue of ['next', 'add'] as const) test(`${enqueue} asks for another person's album, artist or playlist, but not one song or own/idle/paused music`, async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  const room = f.sonos[0]!;
  try {
    expect((await call('/play', { room, item }, 'leo')).outcome).toBe('confirmed');
    for (const type of ['track', 'album', 'artist', 'playlist']) {
      f.tick(); expect((await call('/play', { room, item }, 'leo')).outcome).toBe('confirmed');
      const collection = { ...item, type, id: `spotify:${type}:1234567890123456789012`, title: type === 'track' ? 'Fixture song' : 'Jesus Loves' };
      f.tick(); const count = f.calls.filter(c => c.path.endsWith('/play_media')).length;
      const request = { room, item: collection, enqueue };
      const result = await call('/play', request, 'nora');
      if (type === 'track') expect(result.outcome).toBe('confirmed');
      else {
        expect(result).toMatchObject({ outcome: 'takeover', question: { action: 'add', requested: 'Jesus Loves', rooms: ['Kitchen'], people: [{ name: 'Leo', title: 'Fixture song' }] } });
        expect(f.calls.filter(c => c.path.endsWith('/play_media'))).toHaveLength(count);
        expect((await call('/play', { ...request, confirmation: result.confirmation }, 'nora')).outcome).toBe('confirmed');
      }
      expect(f.calls.filter(c => c.path.endsWith('/play_media'))).toHaveLength(count + 1);
      expect((await call('/play', { room, item }, 'nora')).question.people[0].name).toBe('Leo');
      f.tick(); expect((await call('/play', request, 'leo')).outcome).toBe('confirmed');
      for (const state of ['idle', 'paused']) {
        f.states.get(room)!.state = state; f.tick();
        expect((await call('/play', request, 'nora')).outcome).toBe('confirmed');
      }
    }
  } finally { app.db.close(); f.client.stop(); }
});

for (const enqueue of ['next', 'add'] as const) test(`grouped ${enqueue} collections name both rooms and preserve their original owner`, async () => {
  const f = houseFixture(); const rooms = [f.sonos[0]!, f.sonos[4]!];
  for (const id of rooms) f.states.get(id)!.attributes.group_members = rooms;
  await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    expect((await call('/play', { room: rooms[0], item }, 'leo')).outcome).toBe('confirmed'); f.tick();
    const request = { room: rooms[0], item: { ...item, type: 'album', id: 'spotify:album:1234567890123456789012', title: 'Jesus Loves' }, enqueue };
    const prompt = await call('/play', request, 'nora');
    expect(prompt.question).toMatchObject({ action: 'add', rooms: ['Kitchen', 'Playroom'], people: [{ room: 'Kitchen', name: 'Leo' }, { room: 'Playroom', name: 'Leo' }] });
    expect(prompt.question.grouped_message).toContain('added'); expect(prompt.question.grouped_message).not.toContain('switch');
    expect((await call('/play', { ...request, confirmation: prompt.confirmation }, 'nora')).outcome).toBe('confirmed');
    expect((await call('/play', { room: rooms[0], item }, 'nora')).question.people.map((p: any) => p.name)).toEqual(['Leo', 'Leo']);
  } finally { app.db.close(); f.client.stop(); }
});

for (const enqueue of ['next', 'add'] as const) test(`Spotify-app ${enqueue} asks before a whole collection and reports someone`, async () => {
  const f = houseFixture(); const room = f.sonos[1]!;
  f.states.get(room)!.state = 'playing'; f.states.get(room)!.attributes.media_title = 'Outside Spotify song';
  Object.assign(f.states.get(f.ma[1]!)!.attributes, { app_id: 'Spotify', active_queue: null });
  await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    const request = { room, item: { ...item, type: 'playlist', id: 'library://playlist/16' }, enqueue };
    const prompt = await call('/play', request);
    expect(prompt).toMatchObject({ outcome: 'takeover', question: { action: 'add', people: [{ name: 'someone', title: 'Outside Spotify song' }] } });
    expect(f.calls.filter(c => c.path.endsWith('/play_media'))).toHaveLength(0);
    expect((await call('/play', { ...request, confirmation: prompt.confirmation })).outcome).toBe('confirmed');
    expect(f.calls.filter(c => c.path.endsWith('/play_media'))).toHaveLength(1);
  } finally { app.db.close(); f.client.stop(); }
});

for (const change of ['autofill', 'advance'] as const) test(`first confirmation survives MA ${change} in the same owned queue`, async () => {
  const f = houseFixture(4); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  const body = { room: f.sonos[0], item: { ...item, type: 'album', id: 'spotify:album:1234567890123456789012' } };
  try {
    expect((await call('/play', body, 'leo')).outcome).toBe('confirmed'); f.tick();
    const prompt = await call('/play', body, 'nora'); expect(prompt.question.people[0].name).toBe('Leo');
    if (change === 'autofill') f.queue.items += 25;
    else {
      f.queue.current_index++; f.queue.current_item = structuredClone(f.queue.next_item);
      f.states.get(f.sonos[0]!)!.attributes.media_title = f.queue.current_item.name;
      f.queue.next_item = { ...f.queue.current_item, queue_item_id: 'later-next' };
    }
    const count = f.calls.filter(c => c.path.endsWith('/play_media')).length;
    expect((await call('/play', { ...body, confirmation: prompt.confirmation }, 'nora')).outcome).toBe('confirmed');
    expect(f.calls.filter(c => c.path.endsWith('/play_media'))).toHaveLength(count + 1);
    expect((await call('/play', body, 'leo')).question.people[0].name).toBe('Nora');
  } finally { app.db.close(); f.client.stop(); }
});

for (const change of ['replace', 'regroup', 'outside', 'person', 'item', 'consumed'] as const) test(`a ${change} invalidates the old confirmation and sends nothing`, async () => {
  const f = houseFixture(4); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  const room = f.sonos[0]!; const body = { room, item: { ...item, type: 'album', id: 'spotify:album:1234567890123456789012' } };
  try {
    expect((await call('/play', body, 'leo')).outcome).toBe('confirmed'); f.tick();
    const prompt = await call('/play', body, 'nora');
    if (change === 'replace') {
      expect((await call('/play', body, 'leo')).outcome).toBe('confirmed'); f.tick();
      // A fresh Burrow queue advanced beyond the old next anchor still replaced the old queue.
      f.queue.current_index = 3; f.queue.current_item.queue_item_id = 'replacement-advanced';
    }
    if (change === 'regroup') f.states.get(room)!.attributes.group_members = [room, f.sonos[4]!];
    if (change === 'outside') f.queue.current_item.queue_item_id = 'outside-replacement';
    if (change === 'consumed') {
      const changed = { ...body, item: { ...body.item, title: 'Changed request' }, confirmation: prompt.confirmation };
      expect((await call('/play', changed, 'nora')).outcome).toBe('takeover');
    }
    const count = f.calls.filter(c => c.path.endsWith('/play_media') || c.path.endsWith('/join')).length;
    const result = await call('/play', { ...body, item: change === 'item' ? { ...body.item, title: 'Changed request' } : body.item, confirmation: prompt.confirmation }, change === 'person' ? 'eli' : 'nora');
    expect(result.outcome).toBe('takeover');
    if (change === 'outside') expect(result.question.people[0].name).toBe('someone');
    expect(f.calls.filter(c => c.path.endsWith('/play_media') || c.path.endsWith('/join'))).toHaveLength(count);
  } finally { app.db.close(); f.client.stop(); }
});

test('HA 404 for Littles makes only Littles Offline while Kitchen play and healthy grouping confirm', async () => {
  const f = houseFixture();
  const littles = f.sonos[6]!;
  f.states.get(littles)!.state = 'idle';
  f.entities.push({ entity_id: 'media_player.returned_littles', device_id: 'm6', platform: 'music_assistant' });
  f.devices.push({ id: 'm6', identifiers: [['music_assistant', 'RINCON_FIXTURE_6']] });
  f.states.set('media_player.returned_littles', { entity_id: 'media_player.returned_littles', state: 'idle', attributes: {} });
  await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    expect((await call('/rooms')).rooms[6]).toMatchObject({ state: 'Idle', playable: true });
    f.states.delete(littles); // The transport now answers an actual 404, after a successful bootstrap.
    expect((await call('/play', { room: f.sonos[0], item })).outcome).toBe('confirmed');
    expect((await call('/rooms')).rooms[6]).toMatchObject({ state: 'Offline', playable: false });
    f.tick();
    expect((await call('/group', { room: f.sonos[0], rooms: [f.sonos[0], f.sonos[4]] })).outcome).toBe('confirmed');
    const count = f.calls.filter(c => c.path.endsWith('/play_media') || c.path.endsWith('/join')).length;
    await call('/play', { room: littles, item }, 'nora', 400);
    await call('/group', { room: littles, rooms: [littles, f.sonos[4]] }, 'nora', 400);
    expect(f.calls.filter(c => c.path.endsWith('/play_media') || c.path.endsWith('/join'))).toHaveLength(count);
  } finally { app.db.close(); f.client.stop(); }
});
