import { afterEach, expect, test } from 'bun:test';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser, mintToken, updateUser } from '../server/auth.ts';
import { recentAudit } from '../server/audit.ts';
import { configureHomeAssistant } from '../server/ha.ts';
import { sha256 } from '../server/lib/ids.ts';
import { MODULES } from '../server/modules/index.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { houseFixture } from './music-ha.test.ts';
import { music } from '../server/modules/music/index.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { readQueue } from '../server/modules/music/commands.ts';

export function musicApp() {
  const app = createApp(':memory:'); seedUsers(app.db);
  const cookies = new Map<string, string>();
  const call = async (path: string, body?: unknown, who = 'nora', status = 200) => {
    const id = app.db.query('SELECT id FROM users WHERE id=?').get(who) ? who : userId(who);
    if (!cookies.has(id)) { const token = `music-fixture-${id}`; app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)').run(sha256(token), id, new Date().toISOString(), '2099-01-01T00:00:00Z'); cookies.set(id, `${COOKIE}=${token}`); }
    const r = await app.fetch(new Request(`http://burrow.local/api/m/music${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { host: 'burrow.local', origin: 'http://burrow.local', cookie: cookies.get(id)!, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }));
    const value = await r.json() as any; expect(r.status, JSON.stringify(value)).toBe(status); return value;
  };
  return { app, call };
}
afterEach(() => configureHomeAssistant(null));
const item = { id: 'spotify:track:1234567890123456789012', type: 'track', title: 'Fixture song', subtitle: 'Fixture artist', art: null };

test('Music occupies index 4, hearts are private, stable Spotify ids persist, and guests cannot enter', async () => {
  const { app, call } = musicApp();
  try {
    expect(MODULES[4]!.id).toBe('music');
    expect(await call('/favorites', { item, saved: true })).toMatchObject({ favorites: [item] });
    expect(await call('/favorites', undefined, 'leo')).toEqual({ favorites: [] });
    expect(await call('/favorites', { item, saved: false })).toEqual({ favorites: [] });
    await call('/favorites', { item: { ...item, id: 'spotify--provider://track/1234567890123456789012' }, saved: true }, 'nora', 400);
    for (const field of ['title', 'subtitle']) {
      await call('/favorites', { item: { ...item, [field]: 'A\nB' }, saved: true }, 'nora', 400);
      expect((await call('/favorites')).favorites).toEqual([]);
    }
    const guest = createUser(app.db, { name: '__music_guest_fixture__', username: 'music.guest.fixture', role: 'guest', auth_kind: 'password', glyph: '🧪' });
    // Forced stale grant still must not authorize this family-only module.
    app.db.query('INSERT INTO module_grants(user_id,module_id,created_at) VALUES(?,?,?)').run(guest.id, 'music', new Date().toISOString());
    await call('/favorites', undefined, guest.id, 403);
  } finally { app.db.close(); }
});

test('recents are newest first and bounded at thirty; concurrent play is blocked and the shared Sonos ledger rejects an immediate Map control', async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    for (let i = 1; i <= 35; i++) { f.tick(); await call('/play', { room: f.sonos[0], item: { ...item, id: `spotify:track:${String(i).padStart(22, '0')}` } }); }
    const browse = await call('/browse'); expect(browse.recents).toHaveLength(30);
    expect(browse.recents[0].id).toBe('spotify:track:0000000000000000000035');
    expect(browse.recents.at(-1).id).toBe('spotify:track:0000000000000000000006');
    expect(await f.client.callService('map-fixture', f.sonos[0]!, 'media_player', 'media_pause')).toMatchObject({ ok: false, reason: 'entity_cooldown' });
    f.tick(); const release = f.holdPlay(); const first = call('/play', { room: f.sonos[0], item });
    while (!f.calls.some(c => c.path.endsWith('/play_media') && c.body.media_id === item.id)) await new Promise(resolve => setTimeout(resolve, 0));
    await call('/play', { room: f.sonos[0], item }, 'leo', 409); release(); expect((await first).outcome).toBe('confirmed');
  } finally { app.db.close(); f.client.stop(); }
});

test('search has four sections with real artwork, browse has saved playlists, and collection pages play as collections', async () => {
  process.env.BURROW_MUSIC_ASSISTANT_PROVIDER = 'spotify--fixture';
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    const result = await call('/search?q=fixture');
    expect(Object.keys(result.sections)).toEqual(['songs', 'artists', 'albums', 'playlists']);
    expect(result.sections.songs[0]).toEqual({ ...item, art: 'https://i.scdn.co/image/fixture' });
    expect((await call('/browse')).playlists[0].type).toBe('playlist');
    expect((await call('/collection?id=spotify:album:1234567890123456789012&title=Fixture%20album')).tracks[0].title).toBe('Fixture song');
    await call('/search?q=', undefined, 'nora', 400);
  } finally { delete process.env.BURROW_MUSIC_ASSISTANT_PROVIDER; app.db.close(); f.client.stop(); }
});

test('controls read back their final state; grouping and ungrouping read back membership, invalid input never dispatches', async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    const room = f.sonos[0];
    for (const [action, value] of [['pause', undefined], ['play', undefined], ['next', undefined], ['back', undefined], ['seek', 42], ['volume', .61], ['shuffle', true], ['repeat', 'all']] as const) {
      f.tick(); expect((await call('/control', { room, action, value })).outcome).toBe('confirmed');
    }
    expect(f.calls.filter(c => c.path.endsWith('/volume_set'))).toHaveLength(1);
    expect((await call(`/queue?room=${room}`)).queue).toMatchObject({ shuffle_enabled: true, repeat_mode: 'all' });
    f.tick(); f.states.get(room!)!.state = 'idle';
    expect((await call('/group', { room, rooms: [room, f.sonos[4]] })).outcome).toBe('confirmed');
    expect((await call('/rooms')).rooms[4].members).toEqual([room, f.sonos[4]]);
    f.tick(); expect((await call('/group', { room, ungroup: true })).outcome).toBe('confirmed');
    expect((await call('/rooms')).rooms[4].members).toEqual([f.sonos[4]]);
    const count = f.calls.length;
    await call('/control', { room, action: 'volume', value: 2 }, 'nora', 400);
    await call('/control', { room, action: 'raw_service', value: 'stop' }, 'nora', 400);
    await call('/control', { room, action: 'repeat', value: ['all'] }, 'nora', 400);
    await call('/play', { room, item, enqueue: ['replace'] }, 'nora', 400);
    await call('/play', { room: f.sonos[6], item }, 'nora', 400);
    expect(f.calls).toHaveLength(count);
  } finally { app.db.close(); f.client.stop(); }
});

test('a queue without a current item accepts index minus one, exposes the next song and count, and can start playback', async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    const room = f.sonos[0]!;
    f.queue.current_index = -1; f.queue.current_item = null;
    expect((await call(`/queue?room=${room}`)).queue).toMatchObject({ items: 0, current_index: -1, current_item: null });
    const queued = { queue_item_id: 'waiting-first', name: 'First queued song', media_item: { name: 'First queued song', uri: item.id } };
    f.queue.items = 1; f.queue.next_item = queued;
    expect((await call(`/queue?room=${room}`)).queue).toMatchObject({ items: 1, next_item: queued, current_index: -1, current_item: null });
    expect((await call('/play', { room, item })).outcome).toBe('confirmed');
    f.queue.current_index = -2; f.queue.current_item = null;
    await expect(readQueue(f.client, room)).rejects.toThrow('Up next could not be read');
    f.queue.current_index = -1; f.queue.current_item = queued;
    await expect(readQueue(f.client, room)).rejects.toThrow('Up next could not be read');
  } finally { app.db.close(); f.client.stop(); }
});

test('bound agents act only as their person and the audit names the mouth without private song metadata', async () => {
  const { app, call } = musicApp();
  try {
    const token = mintToken(app.db, '__music_agent_fixture__', ['music:read', 'music:write'], userId('nora'));
    const request = (path: string, body?: unknown) => app.fetch(new Request(`http://burrow.local/api/m/music${path}`, { method: body ? 'POST' : 'GET', headers: { host: 'burrow.local', authorization: `Bearer ${token.token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }));
    expect((await request('/favorites', { item, saved: true })).status).toBe(200);
    expect((await request(`/favorites?user=${userId('leo')}`)).status).toBe(403);
    expect((await call('/favorites', undefined, 'leo')).favorites).toEqual([]);
    const audit = recentAudit(app.db).find(row => row.action === 'music.heart')!;
    expect(audit.actor).toBe(`agent:${token.id}`); expect(audit.meta).toBe('{"saved":true}'); expect(audit.target).toBeNull();
  } finally { app.db.close(); }
});

test('outside playback pushed by HA appears in rooms and the personal Home widget', async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    await call('/target', { room: f.sonos[0] });
    const state = f.states.get(f.sonos[0]!)!; state.state = 'playing'; state.attributes.media_title = 'Outside fixture title'; state.attributes.media_artist = 'Outside fixture artist'; f.push(state.entity_id);
    expect((await call('/rooms')).rooms[0]).toMatchObject({ title: 'Outside fixture title', artist: 'Outside fixture artist', state: 'Playing' });
    expect(music.widget({ db: app.db, userId: userId('nora'), today: new Date() })).toMatchObject({ room: { title: 'Outside fixture title', playable: true } });
    state.attributes.entity_picture = '/api/media_player_proxy/fixture'; f.push(state.entity_id);
    const firstArt = (await call('/rooms')).rooms[0].art;
    state.attributes.media_title = 'Second outside fixture title'; f.push(state.entity_id);
    const secondArt = (await call('/rooms')).rooms[0].art;
    expect(secondArt).not.toBe(firstArt);
    expect(secondArt).toStartWith('/api/m/music/artwork?room=');
  } finally { app.db.close(); f.client.stop(); }
});

test('malformed durable restoration is atomic and transient choices never enter the export', async () => {
  const { app, call } = musicApp(); const second = musicApp();
  try {
    await call('/favorites', { item, saved: true });
    const files = music.exportContent(app.db);
    const broken = files.map(file => file.path === 'music/home-speakers.json' ? { ...file, content: '[{"user":"nobody.fixture","room":"media_player.starter_kitchen"}]' } : file);
    expect(() => music.restore!(second.app.db, broken, peopleInDb(second.app.db), new TextNormalization())).toThrow();
    expect((await second.call('/favorites')).favorites).toEqual([]);
    expect(files.map(file => file.path)).not.toContain('music/recents.json');
  } finally { app.db.close(); second.app.db.close(); }
});

test('a former family person keeps durable Music choices through restoration without receiving guest access', async () => {
  const { app, call } = musicApp(); const second = musicApp();
  try {
    await call('/favorites', { item, saved: true });
    await call('/home-speaker', { user_id: userId('nora'), room: 'media_player.starter_study' }, 'alex');
    updateUser(app.db, userId('nora'), { role: 'guest' });
    updateUser(second.app.db, userId('nora'), { role: 'guest' });
    await call('/favorites', undefined, 'nora', 403);
    const files = music.exportContent(app.db);
    music.restore!(second.app.db, files, peopleInDb(second.app.db), new TextNormalization());
    expect(music.exportContent(second.app.db)).toEqual(files);
    await second.call('/favorites', undefined, 'nora', 403);
  } finally { app.db.close(); second.app.db.close(); }
});

test('takeover names the owner, first confirm survives autofill, own/paused/idle never ask, and cancel sends nothing', async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  const play = { room: f.sonos[0], item };
  try {
    expect((await call('/play', play)).outcome).toBe('confirmed'); f.tick();
    expect((await call('/play', play)).outcome).toBe('confirmed'); f.tick();
    const count = f.calls.filter(c => c.path.endsWith('/play_media')).length;
    const prompt = await call('/play', play, 'leo');
    expect(prompt).toMatchObject({ outcome: 'takeover', question: { people: [{ room: 'Kitchen', name: 'Nora', title: 'Fixture song', tv: false }] } });
    expect(f.calls.filter(c => c.path.endsWith('/play_media'))).toHaveLength(count);
    // Cancel is local: ignoring the confirmation produces no command.
    f.queue.items++;
    expect((await call('/play', { ...play, confirmation: prompt.confirmation }, 'leo')).outcome).toBe('confirmed'); f.tick();
    f.states.get(f.sonos[0]!)!.state = 'paused';
    expect((await call('/play', play)).outcome).toBe('confirmed'); f.tick();
    f.states.get(f.sonos[0]!)!.state = 'idle';
    expect((await call('/play', play)).outcome).toBe('confirmed');
  } finally { app.db.close(); f.client.stop(); }
});

test('grouped takeover checks every member, names all rooms, and enqueue updates only the owner record', async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    const group = [f.sonos[0]!, f.sonos[4]!]; for (const id of group) f.states.get(id)!.attributes.group_members = group;
    f.states.get(f.sonos[4]!)!.state = 'playing'; f.states.get(f.sonos[4]!)!.attributes.media_title = 'Outside track';
    const prompt = await call('/play', { room: group[0], item });
    expect(prompt.question.rooms).toEqual(['Kitchen', 'Playroom']);
    expect(prompt.question.people[0].name).toBe('someone');
    expect((await call('/play', { room: group[0], item, confirmation: prompt.confirmation })).outcome).toBe('confirmed');
    for (const enqueue of ['next', 'add']) { f.tick(); expect((await call('/play', { room: group[0], item, enqueue })).outcome).toBe('confirmed'); }
    f.tick(); expect((await call('/play', { room: group[0], item })).outcome).toBe('confirmed');
    f.tick(); f.states.get(group[0]!)!.attributes.source = 'TV';
    expect((await call('/play', { room: group[0], item })).question.people.some((p: any) => p.tv)).toBe(true);
  } finally { app.db.close(); f.client.stop(); }
});

test('unchanged queues cannot confirm a collection; unknown playback never gains ownership or recents', async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    f.noConfirm();
    expect((await call('/play', { room: f.sonos[0], item })).outcome).toBe('unknown');
    expect((await call('/browse')).recents).toEqual([]);
    f.tick();
    expect((await call('/play', { room: f.sonos[0], item: { ...item, type: 'album', id: 'spotify:album:1234567890123456789012', title: 'Different collection title' } })).outcome).toBe('unknown');
    expect((await call('/browse')).recents).toEqual([]);
    f.states.get(f.sonos[0]!)!.state = 'playing'; f.tick();
    expect((await call('/play', { room: f.sonos[0], item })).question.people[0].name).toBe('someone');
  } finally { app.db.close(); f.client.stop(); }
});

test('collection ownership survives automatic forward movement but a replaced current queue item requires a new courtesy question', async () => {
  const f = houseFixture(3); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  const play = { room: f.sonos[0], item: { ...item, type: 'album', id: 'spotify:album:1234567890123456789012', title: 'Different collection title' } };
  try {
    expect((await call('/play', play)).outcome).toBe('confirmed'); f.tick();
    f.queue.current_index = 2; f.queue.current_item = { queue_item_id: 'auto-forward-2', name: 'Later collection track 2' }; f.queue.next_item = null; f.states.get(f.sonos[0]!)!.attributes.media_title = f.queue.current_item.name;
    expect((await call('/play', play, 'leo')).question.people[0].name).toBe('Nora');
    expect((await call('/play', play)).outcome).toBe('confirmed'); f.tick();
    f.queue.items++;
    f.queue.current_item.queue_item_id = 'outside-collection-replacement';
    expect((await call('/play', play)).question.people[0].name).toBe('someone');
  } finally { app.db.close(); f.client.stop(); }
});

test('all four play types confirm using a changed MA queue and the Sonos track title, with exactly one MA play', async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client);
  const { app, call } = musicApp();
  try {
    for (const type of ['track', 'album', 'playlist', 'artist']) {
      f.tick(); const result = await call('/play', { room: f.sonos[0], item: { ...item, id: `spotify:${type}:1234567890123456789012`, type, title: type === 'track' ? 'Fixture song' : 'Collection title differs' } });
      expect(result.outcome).toBe('confirmed');
      expect(f.calls.filter(c => c.path.endsWith('/play_media')).at(-1)?.body).toEqual({ entity_id: f.ma[0], media_id: `spotify:${type}:1234567890123456789012`, media_type: type, enqueue: 'replace' });
    }
    expect(f.calls.filter(c => c.path.endsWith('/play_media'))).toHaveLength(4);
    expect((await call('/browse')).recents).toHaveLength(4);
    expect((await call('/browse', undefined, 'leo')).recents).toEqual([]);
  } finally { app.db.close(); f.client.stop(); }
});

test('all eight rooms are honest, a parent sets the home speaker, last room wins, and durable content round trips', async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client);
  const { app, call } = musicApp(); const second = musicApp();
  try {
    const rooms = await call('/rooms');
    expect(rooms.rooms.map((r: any) => r.name)).toEqual(['Kitchen', 'Dining Room', 'Living Room', 'Study', 'Playroom', 'Primary Bedroom', 'Kids Room 1', 'Kids Room 2']);
    expect(rooms.rooms[6]).toMatchObject({ state: 'Offline', playable: false, player: null });
    await call('/home-speaker', { user_id: userId('nora'), room: f.sonos[0] }, 'nora', 403);
    await call('/home-speaker', { user_id: userId('nora'), room: f.sonos[0] }, 'alex');
    expect((await call('/rooms')).target).toBe(f.sonos[0]);
    await call('/target', { room: f.sonos[7] });
    expect((await call('/rooms')).target).toBe(f.sonos[7]);
    await call('/favorites', { item, saved: true });
    const exported = music.exportContent(app.db);
    expect(exported.map(file => file.path)).toEqual(['music/hearts.json', 'music/home-speakers.json']);
    music.restore!(second.app.db, exported, peopleInDb(second.app.db), new TextNormalization());
    expect(music.exportContent(second.app.db)).toEqual(exported);
    expect((await second.call('/rooms')).target).toBe(f.sonos[0]);
    expect(await second.call('/favorites')).toEqual({ favorites: [item] });
  } finally { app.db.close(); second.app.db.close(); f.client.stop(); }
});

test('BURROW_MUSIC_SPEAKERS env var overrides default speaker IDs and labels at runtime', async () => {
  const prev = process.env.BURROW_MUSIC_SPEAKERS;
  process.env.BURROW_MUSIC_SPEAKERS = JSON.stringify({
    'media_player.custom_den': 'Den Speaker',
    'media_player.custom_patio': 'Patio Speaker',
  });
  const { app, call } = musicApp();
  try {
    const rooms = await call('/rooms');
    expect(rooms.rooms.map((r: any) => [r.id, r.name])).toEqual([
      ['media_player.custom_den', 'Den Speaker'],
      ['media_player.custom_patio', 'Patio Speaker'],
    ]);
    await call('/home-speaker', { user_id: userId('nora'), room: 'media_player.custom_den' }, 'alex');
    expect((await call('/rooms')).target).toBe('media_player.custom_den');
  } finally {
    if (prev === undefined) delete process.env.BURROW_MUSIC_SPEAKERS;
    else process.env.BURROW_MUSIC_SPEAKERS = prev;
    app.db.close();
  }
});
