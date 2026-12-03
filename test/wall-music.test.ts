import { afterEach, expect, test } from 'bun:test';
import { configureHomeAssistant } from '../server/ha.ts';
import { houseFixture } from './music-ha.test.ts';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser } from '../server/auth.ts';
import { recentAudit } from '../server/audit.ts';
import { sha256 } from '../server/lib/ids.ts';
import { seedUsers, userId } from '../server/seed.ts';

// The kitchen wall's music routes (run ISA burrow-wall-command-center F5, pass 2).
afterEach(() => configureHomeAssistant(null));

const id22 = (n: number) => String(n).padStart(22, '0');
const playlist = (n: number, title = `Playlist ${n}`) => ({ id: `spotify:playlist:${id22(n)}`, type: 'playlist', title, subtitle: 'Fixture', art: null });
const album = (n: number) => ({ id: `spotify:album:${id22(n)}`, type: 'album', title: `Album ${n}`, subtitle: 'Fixture', art: null });
const track = (n: number) => ({ id: `spotify:track:${id22(n)}`, type: 'track', title: `Song ${n}`, subtitle: 'Fixture', art: null });

// The Music page's own signed-in calls, as test/music.test.ts makes them (copied, so that file's tests do not run twice).
function musicApp() {
  const app = createApp(':memory:'); seedUsers(app.db);
  const cookies = new Map<string, string>();
  const call = async (path: string, body?: unknown, who = 'nora', status = 200) => {
    const id = userId(who);
    if (!cookies.has(id)) { const token = `wall-music-fixture-${id}`; app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)').run(sha256(token), id, new Date().toISOString(), '2099-01-01T00:00:00Z'); cookies.set(id, `${COOKIE}=${token}`); }
    const r = await app.fetch(new Request(`http://burrow.local/api/m/music${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { host: 'burrow.local', origin: 'http://burrow.local', cookie: cookies.get(id)!, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }));
    const value = await r.json() as any; expect(r.status, JSON.stringify(value)).toBe(status); return value;
  };
  return { app, call };
}

async function setup() {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client);
  const m = musicApp();
  const wall = async (path: string, body?: unknown, status = 200) => {
    const r = await m.app.fetch(new Request(`http://burrow.local/api/panel/m/music${path}`, {
      method: body === undefined ? 'GET' : 'POST', headers: { host: 'burrow.local', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    const value = await r.json() as any; expect(r.status, JSON.stringify(value)).toBe(status); return value;
  };
  const heart = (item: unknown, who = 'nora') => m.call('/favorites', { item, saved: true }, who);
  const plays = () => f.calls.filter(c => c.path.endsWith('/play_media'));
  const done = () => { m.app.db.close(); f.client.stop(); };
  return { f, ...m, wall, heart, plays, done };
}

test('state: every room with its state in words, unavailable ones not playable, and everyone\'s hearted lists newest first', async () => {
  const s = await setup();
  try {
    await s.heart(playlist(1), 'nora'); s.f.tick();
    await s.heart(album(2), 'leo'); s.f.tick();
    await s.heart(track(3), 'leo'); s.f.tick();
    await s.heart(playlist(1), 'maya'); s.f.tick();
    // Hearts a millisecond apart can share a time: pin them, oldest first, so "newest first" is tested and not luck.
    const at = (who: string, id: string, minutes: number) => s.app.db.query('UPDATE music_hearts SET at=? WHERE user_id=? AND spotify_id=?').run(new Date(Date.UTC(2026, 10, 24, 7, minutes)).toISOString(), userId(who), id);
    at('nora', playlist(1).id, 1); at('leo', album(2).id, 2); at('leo', track(3).id, 3); at('maya', playlist(1).id, 4);
    const guest = createUser(s.app.db, { name: '__wall_music_guest__', username: 'wall.music.guest', role: 'guest', auth_kind: 'password', glyph: '🧪' });
    s.app.db.query('INSERT INTO music_hearts VALUES(?,?,?,?)').run(guest.id, playlist(9).id, JSON.stringify(playlist(9)), new Date(Date.now() + 60_000).toISOString());
    const state = await s.wall('/state');
    expect(state.rooms).toHaveLength(8);
    expect(state.lists.map((l: any) => l.id)).toEqual([playlist(1).id, album(2).id]);
    expect(state.lists[0]).toEqual({ id: playlist(1).id, type: 'playlist', title: 'Playlist 1', subtitle: 'Fixture' });
    const kids_1 = state.rooms.find((r: any) => r.name === 'Kids Room 1');
    expect(kids_1).toMatchObject({ state: 'Offline', playable: false });
    expect(kids_1.reason).toBeTruthy();
    expect(state.rooms.find((r: any) => r.name === 'Kitchen')).toMatchObject({ playable: true, state: 'Idle' });
    expect(JSON.stringify(state)).not.toContain('nora');
  } finally { s.done(); }
});

test('idle start: a hearted list tapped with no room chosen plays in the Kitchen, and the wall leaves no owner, recent or last room', async () => {
  const s = await setup();
  try {
    await s.heart(playlist(1)); s.f.tick();
    expect((await s.wall('/play', { id: playlist(1).id })).outcome).toBe('confirmed');
    expect(s.plays().at(-1)!.body).toMatchObject({ entity_id: 'media_player.kitchen_2', media_id: playlist(1).id, media_type: 'playlist', enqueue: 'replace' });
    expect(s.app.db.query('SELECT COUNT(*) n FROM music_play_records').get()).toEqual({ n: 0 });
    expect(s.app.db.query('SELECT COUNT(*) n FROM music_recents').get()).toEqual({ n: 0 });
    expect(s.app.db.query('SELECT COUNT(*) n FROM music_last_room').get()).toEqual({ n: 0 });
  } finally { s.done(); }
});

test('only hearted: a list nobody hearted, or a hearted song, is refused and the house hears nothing', async () => {
  const s = await setup();
  try {
    await s.heart(track(3)); s.f.tick();
    await s.wall('/play', { id: playlist(7).id }, 400);
    await s.wall('/play', { id: track(3).id }, 400);
    await s.wall('/play', { id: 'media-source://tts?message=Dinner' }, 400);
    expect(s.plays()).toHaveLength(0);
  } finally { s.done(); }
});

test('no announce: the wall has only play, pause, next, back and volume, and nothing else reaches a speaker', async () => {
  const s = await setup();
  try {
    const before = s.f.calls.length;
    for (const action of ['seek', 'mute', 'shuffle', 'repeat', 'announce', 'tts', 'play_media']) {
      await s.wall('/control', { room: s.f.sonos[0], action, value: true }, 400);
    }
    await s.wall('/announce', { message: 'Dinner' }, 404);
    expect(s.f.calls.length).toBe(before);
  } finally { s.done(); }
});

test('controls: play, pause, next and back act on the house player and read back', async () => {
  const s = await setup();
  try {
    await s.heart(playlist(1)); s.f.tick();
    await s.wall('/play', { id: playlist(1).id }); s.f.tick();
    for (const action of ['pause', 'play', 'next', 'back']) {
      s.f.tick(); expect((await s.wall('/control', { room: s.f.sonos[0], action })).outcome).toBe('confirmed');
    }
    const services = s.f.calls.map(c => c.path.split('/').at(-1));
    for (const service of ['media_pause', 'media_play', 'media_next_track', 'media_previous_track']) expect(services).toContain(service);
  } finally { s.done(); }
});

test('volume: each room turns up and down from the wall, all the way to full', async () => {
  const s = await setup();
  try {
    s.f.tick(); expect((await s.wall('/control', { room: s.f.sonos[0], action: 'volume', value: 1 })).outcome).toBe('confirmed');
    s.f.tick(); expect((await s.wall('/control', { room: s.f.sonos[4], action: 'volume', value: 0.05 })).outcome).toBe('confirmed');
    expect(s.f.states.get(s.f.sonos[0]!)!.attributes.volume_level).toBe(1);
    expect(s.f.states.get(s.f.sonos[4]!)!.attributes.volume_level).toBe(0.05);
    await s.wall('/control', { room: s.f.sonos[0], action: 'volume', value: 1.5 }, 400);
  } finally { s.done(); }
});

test('rooms and unavailable: a list plays to the chosen rooms, and a chosen unavailable speaker is left out instead of stopping the rest', async () => {
  const s = await setup();
  try {
    await s.heart(album(2)); s.f.tick();
    const [kitchen, , , , study, kids_2] = s.f.sonos;
    expect((await s.wall('/play', { id: album(2).id, rooms: [kitchen, study, kids_2] })).outcome).toBe('confirmed');
    const join = s.f.calls.find(c => c.path.endsWith('/join'))!;
    expect(join.body).toEqual({ entity_id: kitchen, group_members: [study] });
    expect(s.plays().at(-1)!.body.media_id).toBe(album(2).id);
    await s.wall('/play', { id: album(2).id, rooms: [kids_2] }, 400);
  } finally { s.done(); }
});

test('rooms: what is playing moves into more rooms from the picker', async () => {
  const s = await setup();
  try {
    await s.heart(playlist(1)); s.f.tick();
    await s.wall('/play', { id: playlist(1).id }); s.f.tick();
    const [kitchen, , , , study] = s.f.sonos;
    expect((await s.wall('/group', { room: kitchen, rooms: [study] })).outcome).toBe('confirmed');
    expect(s.f.states.get(study!)!.attributes.group_members).toEqual([kitchen, study]);
  } finally { s.done(); }
});

test('takeover: a list tapped over a family member\'s music names her and plays only after Replace', async () => {
  const s = await setup();
  try {
    await s.heart(playlist(1)); s.f.tick();
    expect((await s.call('/play', { room: s.f.sonos[0], item: { id: 'spotify:track:1234567890123456789012', type: 'track', title: 'Fixture song', subtitle: 'Fixture artist', art: null } }, 'nora')).outcome).toBe('confirmed'); s.f.tick();
    const count = s.plays().length;
    const prompt = await s.wall('/play', { id: playlist(1).id });
    expect(prompt).toMatchObject({ outcome: 'takeover', question: { people: [{ room: 'Kitchen', name: 'Nora' }], requested: 'Playlist 1' } });
    expect(s.plays()).toHaveLength(count);
    s.f.queue.items++;
    expect((await s.wall('/play', { id: playlist(1).id, confirmation: prompt.confirmation })).outcome).toBe('confirmed');
    expect(s.plays()).toHaveLength(count + 1);
    expect(s.app.db.query('SELECT COUNT(*) n FROM music_play_records').get()).toEqual({ n: 0 });
  } finally { s.done(); }
});

test('the wall plays as the kitchen panel in the audit log, never as a person', async () => {
  const s = await setup();
  try {
    await s.heart(playlist(1)); s.f.tick();
    await s.wall('/play', { id: playlist(1).id });
    const row = recentAudit(s.app.db).find(r => r.action.startsWith('music.panel.'));
    expect(row?.action).toBe('music.panel.play');
    expect(JSON.stringify(row)).toContain('panel');
  } finally { s.done(); }
});

test('unavailable: a speaker the house cannot reach that is still listed in the Kitchen\'s group never stops a wall play there', async () => {
  const s = await setup();
  try {
    await s.heart(playlist(1)); s.f.tick();
    // The Study stops answering while the Kitchen still lists it in its group (the fixture's own unavailable rooms have no player to stand in).
    const [kitchen, , , , study] = s.f.sonos;
    const kids_2 = study;
    s.f.states.get(study!)!.state = 'unavailable';
    s.f.states.get(kitchen!)!.attributes.group_members = [kitchen, study];
    s.f.push(kitchen!); s.f.push(study!); s.f.tick();
    expect((await s.wall('/play', { id: playlist(1).id })).outcome).toBe('confirmed');
    expect(s.f.calls.some(c => c.path.endsWith('/join') && JSON.stringify(c.body).includes(kids_2!))).toBe(false);
  } finally { s.done(); }
});

test('the wall\'s play, control and group keep the Music page\'s 30 s allowance over Bun\'s 10 s', async () => {
  const { requestTimeoutSeconds } = await import('../server/lib/request-timeout.ts');
  for (const action of ['play', 'control', 'group']) expect(requestTimeoutSeconds('POST', `/api/panel/m/music/${action}`)).toBe(30);
  expect(requestTimeoutSeconds('GET', '/api/panel/m/music/state')).toBeNull();
});
