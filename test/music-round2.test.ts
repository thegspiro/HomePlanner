import { afterEach, expect, test } from 'bun:test';
import { configureHomeAssistant } from '../server/ha.ts';
import { requestTimeoutSeconds } from '../server/lib/request-timeout.ts';
import { userId } from '../server/seed.ts';
import { houseFixture } from './music-ha.test.ts';
import { musicApp } from './music.test.ts';
import autofillCapture from './fixtures/music-queue-autofill.json';

afterEach(() => configureHomeAssistant(null));
const item = { id: 'spotify:track:1234567890123456789012', type: 'track', title: 'Fixture song', subtitle: '', art: null };

for (const type of ['artist', 'playlist'] as const) test(`a cold ${type} play takes five seconds without cancellation and confirms`, async () => {
  const f = houseFixture(); f.delayPlay(5000);
  await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    const started = performance.now();
    const result = await call('/play', { room: f.sonos[1], item: { ...item, type, id: type === 'playlist' ? 'library://playlist/16' : 'spotify:artist:0000000000000000000201', title: 'Collection title' } }, 'leo');
    expect(result.outcome, `elapsed=${Math.round(performance.now() - started)}ms; aborted=${f.abortedPlays.join(',')}; queue=${f.queue.items}`).toBe('confirmed');
    expect(f.abortedPlays).toEqual([]);
    expect((await call('/rooms')).rooms[1]).toMatchObject({ state: 'Playing', title: 'First collection track' });
    expect(performance.now() - started).toBeGreaterThanOrEqual(4700);
    expect(performance.now() - started).toBeLessThan(requestTimeoutSeconds('POST', '/api/m/music/play')! * 1000);
  } finally { app.db.close(); f.client.stop(); }
}, 20000);

test('the captured one-song queue remains Leo\'s through MA autofill and her own next/add', async () => {
  const q = autofillCapture.service_response['media_player.living_room'];
  const f = houseFixture(); const tv = f.sonos[1]!;
  f.afterPlay(() => { Object.assign(f.queue, structuredClone(q), { items: 1, next_item: null }); f.states.get(tv)!.attributes.media_title = q.current_item.media_item.name; });
  await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    const song = { ...item, id: 'spotify:track:0000000000000000000103', title: 'Morning Light' };
    expect((await call('/play', { room: tv, item: song }, 'leo')).outcome).toBe('confirmed');
    f.tick(); f.tick(); Object.assign(f.queue, structuredClone(q), { items: 26, next_item: null });
    expect((await call('/play', { room: tv, item }, 'nora')).question.people[0].name).toBe('Leo');
    f.afterPlay(() => Object.assign(f.queue, structuredClone(q), { items: 27 }));
    const next = { ...item, id: 'spotify:track:0000000000000000000104', title: 'Kitchen Coffee' };
    expect((await call('/play', { room: tv, item: next, enqueue: 'next' }, 'leo')).outcome).toBe('confirmed');
    f.tick(); f.afterPlay(() => Object.assign(f.queue, structuredClone(q)));
    expect((await call('/play', { room: tv, item, enqueue: 'add' }, 'leo')).outcome).toBe('confirmed');
    expect((await call(`/queue?room=${tv}`)).queue.items).toBe(28);
    expect((await call('/play', { room: tv, item }, 'nora')).question.people[0].name).toBe('Leo');
    f.tick(); f.afterPlay(() => {});
    expect((await call('/play', { room: tv, item }, 'leo')).outcome).toBe('confirmed');
  } finally { app.db.close(); f.client.stop(); }
});

for (const mode of ['unchanged', 'failed'] as const) test(`${mode} replacement preserves ownership of the original music still playing`, async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp(); const body = { room: f.sonos[1], item };
  try {
    expect((await call('/play', body, 'leo')).outcome).toBe('confirmed'); f.tick();
    const original = (await call(`/queue?room=${f.sonos[1]}`)).queue.current_item.queue_item_id;
    if (mode === 'unchanged') f.noConfirm(); else f.playFailure(500);
    const prompt = await call('/play', body, 'nora'); expect(prompt.question.people[0].name).toBe('Leo');
    expect((await call('/play', { ...body, confirmation: prompt.confirmation }, 'nora')).outcome).toBe('unknown');
    expect((await call(`/queue?room=${f.sonos[1]}`)).queue.current_item.queue_item_id).toBe(original);
    expect((await call('/rooms')).rooms[1]).toMatchObject({ state: 'Playing', title: 'Fixture song' });
    expect((await call('/play', body, 'nora')).question.people[0].name).toBe('Leo');
    expect((await call('/browse', undefined, 'nora')).recents).toEqual([]);
    expect((await call('/browse', undefined, 'leo')).recents).toEqual([item]);
  } finally { app.db.close(); f.client.stop(); }
}, 10000);

test('queue anchors follow observed auto-advance; another person adding keeps the original owner', async () => {
  const f = houseFixture(12); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  const body = { room: f.sonos[1], item };
  try {
    expect((await call('/play', { ...body, item: { ...item, type: 'album', id: 'spotify:album:1234567890123456789012' } }, 'leo')).outcome).toBe('confirmed');
    f.queue.current_index = 1; f.queue.current_item = structuredClone(f.queue.next_item);
    f.queue.next_item = { ...f.queue.current_item, queue_item_id: 'observed-second-next' };
    expect((await call('/play', body, 'nora')).question.people[0].name).toBe('Leo');
    f.queue.current_index = 2; f.queue.current_item = structuredClone(f.queue.next_item);
    f.queue.next_item = null;
    expect((await call('/play', body, 'nora')).question.people[0].name).toBe('Leo');
    f.tick(); expect((await call('/play', { ...body, enqueue: 'add' }, 'nora')).outcome).toBe('confirmed');
    expect((await call('/play', body, 'nora')).question.people[0].name).toBe('Leo');
    f.tick(); const prompt = await call('/play', body, 'nora');
    expect((await call('/play', { ...body, confirmation: prompt.confirmation }, 'nora')).outcome).toBe('confirmed');
    expect((await call('/play', body, 'leo')).question.people[0].name).toBe('Nora');
  } finally { app.db.close(); f.client.stop(); }
});

for (const change of ['current', 'next', 'reset', 'regroup', 'outside'] as const) test(`an observed ${change} change invalidates ownership even if the earlier snapshot returns`, async () => {
  const f = houseFixture(12); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  const tv = f.sonos[1]!; const body = { room: tv, item };
  try {
    expect((await call('/play', { ...body, item: { ...item, type: 'album', id: 'spotify:album:1234567890123456789012' } }, 'leo')).outcome).toBe('confirmed');
    if (change === 'reset') {
      f.queue.current_index = 1; f.queue.current_item = structuredClone(f.queue.next_item);
      expect((await call('/play', body, 'nora')).question.people[0].name).toBe('Leo');
    }
    const oldQueue = structuredClone(f.queue); const oldMembers = structuredClone(f.states.get(tv)!.attributes.group_members);
    if (change === 'current') { f.queue.items += 20; f.queue.current_item.queue_item_id = 'outside-current'; }
    if (change === 'next') { f.queue.current_index++; f.queue.current_item.queue_item_id = 'unexpected-next'; }
    if (change === 'reset') f.queue.current_index = 0;
    if (change === 'regroup') f.states.get(tv)!.attributes.group_members = [tv, f.sonos[4]!];
    if (change === 'outside') Object.assign(f.states.get(f.ma[1]!)!.attributes, { app_id: 'Spotify', active_queue: null });
    expect((await call('/play', body, 'nora')).question.people.find((p: { room: string }) => p.room === 'Dining Room').name).toBe('someone');
    Object.assign(f.queue, oldQueue); f.states.get(tv)!.attributes.group_members = oldMembers;
    Object.assign(f.states.get(f.ma[1]!)!.attributes, { app_id: 'music_assistant', active_queue: 'RINCON_FIXTURE' });
    expect((await call('/play', body, 'nora')).question.people[0].name).toBe('someone');
  } finally { app.db.close(); f.client.stop(); }
});

test('a caller can still cancel a cold MA play before it reaches the speaker', async () => {
  const f = houseFixture(); f.delayPlay(5000); await f.client.start();
  const controller = new AbortController();
  try {
    const pending = f.client.musicService(f.sonos[1]!, 'music_assistant', 'play_media', { media_id: 'spotify:artist:0000000000000000000201', media_type: 'artist', enqueue: 'replace' }, controller.signal);
    setTimeout(() => controller.abort(new Error('Fixture caller cancelled')), 30);
    await expect(pending).rejects.toThrow('Fixture caller cancelled');
    expect(f.abortedPlays).toEqual(['artist']); expect(f.queue.items).toBe(0);
  } finally { f.client.stop(); }
});

test('an upgraded record without queue anchors is someone until a new play confirms', async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  const room = f.sonos[1]!; const body = { room, item };
  try {
    f.states.get(room)!.state = 'playing'; f.states.get(room)!.attributes.media_title = 'Fixture song';
    f.queue.items = 1; f.queue.current_item = { queue_item_id: 'legacy-current', name: 'Fixture song' };
    app.db.query('INSERT INTO music_play_records(room,user_id,queue_count,queue_index,members) VALUES(?,?,?,?,?)').run(room, userId('leo'), 1, 0, JSON.stringify([room]));
    const prompt = await call('/play', body, 'nora');
    expect(prompt.question.people[0].name).toBe('someone');
    expect((await call('/play', { ...body, confirmation: prompt.confirmation }, 'nora')).outcome).toBe('confirmed');
    expect((await call('/play', body, 'leo')).question.people[0].name).toBe('Nora');
  } finally { app.db.close(); f.client.stop(); }
});
