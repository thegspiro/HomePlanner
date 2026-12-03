import { afterEach, expect, test } from 'bun:test';
import { configureHomeAssistant } from '../server/ha.ts';
import { houseFixture } from './music-ha.test.ts';
import { musicApp } from './music.test.ts';
import capturedQueue from './fixtures/music-queue.json';
const item = { id: 'spotify:track:1234567890123456789012', type: 'track', title: 'Fixture song', subtitle: '', art: null };

// Captured get_queue shape: numeric items, only current_item and next_item.
afterEach(() => configureHomeAssistant(null));
test('captured 95-song queue reads safely and a replacement confirms without an item array', async () => {
  const f = houseFixture(); Object.assign(f.queue, structuredClone(capturedQueue));
  Object.assign(f.queue.current_item!, { stream_details: { provider: 'spotify--sample', item_id: '0000000000000000000101', content_type: 'ogg', sample_rate: 44100, bit_depth: 16, bit_rate: 320 } });
  expect(f.queue.current_item).toHaveProperty('stream_details');
  await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    const queue = (await call(`/queue?room=${f.sonos[0]}`)).queue;
    expect(queue.items).toBe(95); expect(queue.current_index).toBe(0);
    expect(queue.next_item.media_item.uri).toBe('spotify:track:0000000000000000000102');
    expect(queue.current_item.item).toMatchObject({ id: 'spotify:track:0000000000000000000101', type: 'track', title: 'Sunday Morning Jazz', subtitle: 'Warm Hearth Trio', art: expect.stringContaining('https://i.scdn.co/image/') });
    expect(JSON.stringify(queue)).not.toContain('stream_details');
    expect((await call('/play', { room: f.sonos[0], item: { id: 'spotify:track:1234567890123456789012', type: 'track', title: 'Fixture song', subtitle: '', art: null } })).outcome).toBe('confirmed');
  } finally { app.db.close(); f.client.stop(); }
});

test('captured Spotify-app 500 asks someone, cancel sends nothing, and confirm creates the MA queue', async () => {
  const f = houseFixture();
  Object.assign(f.states.get(f.ma[0]!)!.attributes, { app_id: 'Spotify', active_queue: null });
  f.states.get(f.sonos[0]!)!.state = 'playing'; f.states.get(f.sonos[0]!)!.attributes.media_title = 'Outside fixture song';
  Object.assign(f.states.get(f.ma[0]!)!.attributes, { media_title: 'Outside fixture song', media_artist: 'Outside artist', media_content_id: 'spotify:track:AAAAAAAAAAAAAAAAAAAAAA' });
  await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    expect((await call(`/queue?room=${f.sonos[0]}`)).queue).toMatchObject({ source: 'spotify', current_item: null });
    expect((await call('/rooms')).rooms[0].item).toMatchObject({ id: 'spotify:track:AAAAAAAAAAAAAAAAAAAAAA', title: 'Outside fixture song' });
    const body = { room: f.sonos[0], item }; const prompt = await call('/play', body);
    expect(prompt).toMatchObject({ outcome: 'takeover', question: { people: [{ name: 'someone' }] } });
    expect(f.calls.filter(c => c.path.endsWith('/play_media'))).toHaveLength(0);
    expect((await call('/play', { ...body, confirmation: prompt.confirmation })).outcome).toBe('confirmed');
    expect(f.calls.filter(c => c.path.endsWith('/play_media'))).toHaveLength(1);
    expect((await call('/browse')).recents).toEqual([item]);
  } finally { app.db.close(); f.client.stop(); }
});

test('other queue failures refuse before dispatch, including Spotify with an active queue or HTTP 503', async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    for (const [status, appId, active] of [[500, 'music_assistant', null], [500, 'Spotify', 'active'], [503, 'Spotify', null]]) {
      f.queueFailure(status as number); Object.assign(f.states.get(f.ma[0]!)!.attributes, { app_id: appId, active_queue: active });
      const error = await call('/play', { room: f.sonos[0], item }, 'nora', 503);
      expect(error.message).toContain('No command was sent');
      const readError = await call(`/queue?room=${f.sonos[0]}`, undefined, 'nora', 503);
      expect(readError.message).toContain('queue');
    }
    expect(f.calls.filter(c => c.path.endsWith('/play_media'))).toHaveLength(0);
  } finally { app.db.close(); f.client.stop(); }
});

test('enqueue confirms count growth; a song played next also needs the right next_item', async () => {
  const f = houseFixture(); Object.assign(f.queue, structuredClone(capturedQueue));
  await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    expect((await call('/play', { room: f.sonos[0], item, enqueue: 'add' })).outcome).toBe('confirmed');
    expect(f.queue.items).toBe(96); f.tick();
    expect((await call('/play', { room: f.sonos[0], item, enqueue: 'next' })).outcome).toBe('confirmed');
    expect(f.queue.items).toBe(97); f.tick();
    f.afterPlay(() => { f.queue.next_item = { queue_item_id: 'wrong', name: 'Wrong song', media_item: { uri: 'spotify:track:AAAAAAAAAAAAAAAAAAAAAA', name: 'Wrong song' } }; });
    expect((await call('/play', { room: f.sonos[0], item, enqueue: 'next' })).outcome).toBe('unknown');
    f.tick();
    f.afterPlay(() => { f.queue.next_item = { queue_item_id: 'same-title-wrong-id', name: item.title, media_item: { uri: 'spotify:track:AAAAAAAAAAAAAAAAAAAAAA', name: item.title } }; });
    expect((await call('/play', { room: f.sonos[0], item, enqueue: 'next' })).outcome).toBe('unknown');
    f.tick();
    f.afterPlay(() => { f.queue.next_item = { queue_item_id: 'provider-next-id', name: item.title, media_item: { uri: 'spotify--sample://track/1234567890123456789012', name: item.title } }; });
    expect((await call('/play', { room: f.sonos[0], item, enqueue: 'next' })).outcome).toBe('confirmed');
    f.tick();
    f.afterPlay(() => { f.queue.next_item = { queue_item_id: 'title-only-next', name: item.title }; });
    expect((await call('/play', { room: f.sonos[0], item, enqueue: 'next' })).outcome).toBe('confirmed');
  } finally { app.db.close(); f.client.stop(); }
});

test('TV Speaker playback and grouped Spotify-app takeover confirm on their actual paired destinations', async () => {
  const f = houseFixture(); await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    const tv = f.sonos[1]!; f.states.get(tv)!.state = 'playing'; f.states.get(tv)!.attributes.source = 'TV';
    const prompt = await call('/play', { room: tv, item }); expect(prompt.question.people[0].tv).toBe(true);
    expect((await call('/play', { room: tv, item, confirmation: prompt.confirmation })).outcome).toBe('confirmed');
    expect(f.calls.filter(c => c.path.endsWith('/play_media')).at(-1)!.body.entity_id).toBe(f.ma[1]);
    f.tick(); const members = [f.sonos[0]!, f.sonos[4]!];
    for (const id of members) { Object.assign(f.states.get(id)!.attributes, { group_members: members, media_title: 'Outside song' }); f.states.get(id)!.state = 'playing'; Object.assign(f.states.get(f.ma[f.sonos.indexOf(id)]!)!.attributes, { app_id: 'Spotify', active_queue: null }); }
    const grouped = await call('/play', { room: members[1], item }); expect(grouped.question.rooms).toEqual(['Kitchen', 'Playroom']);
    expect(grouped.question.people).toHaveLength(2);
    expect((await call('/play', { room: members[1], item, confirmation: grouped.confirmation })).outcome).toBe('confirmed');
    expect(f.calls.filter(c => c.path.endsWith('/play_media'))).toHaveLength(2);
    expect(f.calls.filter(c => c.path.endsWith('/play_media')).at(-1)!.body.entity_id).toBe(f.ma[4]);
  } finally { app.db.close(); f.client.stop(); }
});

test('invalid queue counts refuse reads and playback before any command', async () => {
  const f = houseFixture(); Object.assign(f.queue, structuredClone(capturedQueue));
  await f.client.start(); configureHomeAssistant(f.client); const { app, call } = musicApp();
  try {
    for (const count of [0, -1, 10001, [], 1.5]) {
      f.queue.items = count as number;
      await call(`/queue?room=${f.sonos[0]}`, undefined, 'nora', 503);
      await call('/play', { room: f.sonos[0], item }, 'nora', 503);
    }
    expect(f.calls.filter(c => c.path.endsWith('/play_media'))).toHaveLength(0);
  } finally { app.db.close(); f.client.stop(); }
});
