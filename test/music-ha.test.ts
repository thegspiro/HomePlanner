import { expect, test } from 'bun:test';
import { HomeAssistantClient } from '../server/ha.ts';

// HA's transport boundary, with no network or long-running fixture server.
export function houseFixture(collectionSize = 1) {
  let clock = 0;
  let timerId = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const sonos = ['starter_kitchen', 'starter_dining_room', 'starter_living_room', 'starter_study', 'starter_playroom', 'starter_primary_bedroom', 'starter_kids_room_1', 'starter_kids_room_2'].map(id => `media_player.${id}`);
  const ma = ['kitchen_2', 'living_room', 'living_room_ma', 'master_bathroom', 'study_2', '', '', 'kids_room_2_ma'].map(id => id ? `media_player.${id}` : '');
  const entities = sonos.flatMap((id, i) => [{ entity_id: id, device_id: `s${i}`, platform: 'sonos' }, ...(ma[i] ? [{ entity_id: ma[i], device_id: `m${i}`, platform: 'music_assistant' }] : [])]);
  const devices = sonos.flatMap((_, i) => [{ id: `s${i}`, identifiers: [['sonos', `RINCON_FIXTURE_${i}`]] }, ...(ma[i] ? [{ id: `m${i}`, identifiers: [['music_assistant', `RINCON_FIXTURE_${i}`]] }] : [])]);
  const states = new Map(sonos.map((id, i) => [id, { entity_id: id, state: i === 5 || i === 6 ? 'unavailable' : 'idle', attributes: { group_members: [id], volume_level: .3, media_title: '', media_artist: '' } as Record<string, unknown> }]));
  for (const id of ma.filter(Boolean)) states.set(id, { entity_id: id, state: 'idle', attributes: { app_id: 'music_assistant', active_queue: 'RINCON_FIXTURE' } });
  const queue = { items: 0, current_index: 0, current_item: null as any, next_item: null as any, shuffle_enabled: false, repeat_mode: 'off' };
  const calls: { path: string; body: any }[] = [];
  const catalogue = ['track', 'album', 'artist', 'playlist'].map(type => ({ uri: `spotify--fixture://` + type + '/1234567890123456789012', media_type: type, name: type === 'track' ? 'Fixture song' : `Fixture ${type}`, artists: [{ name: 'Fixture artist', uri: 'spotify--fixture://artist/1234567890123456789012' }], album: { name: 'Fixture album', uri: 'spotify--fixture://album/1234567890123456789012' }, image: 'https://i.scdn.co/image/fixture' }));
  let searchResponse: unknown = { changed_states: [], service_response: { tracks: [catalogue[0]], albums: [catalogue[1]], artists: [catalogue[2]], playlists: [catalogue[3]] } };
  let libraryResponse: unknown = { changed_states: [], service_response: { items: [catalogue[3]] } };
  let confirms = true;
  let queueStatus = 200;
  let afterPlay: (() => void) | undefined;
  let registriesAllowed = true;
  let playGate: Promise<void> | null = null;
  let playDelayMs = 0;
  let playStatus = 200;
  const abortedPlays: string[] = [];
  let socket: Socket | undefined; let subscription = 0;
  class Socket {
    readyState = 1;
    onmessage: ((e: { data: string }) => void) | null = null;
    onopen = null; onerror = null; onclose = null;
    constructor() { socket = this; queueMicrotask(() => this.emit({ type: 'auth_required' })); }
    emit(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
    send(raw: string) {
      const m = JSON.parse(raw);
      if (m.type === 'subscribe_events') subscription = m.id;
      queueMicrotask(() => {
        if (m.type === 'auth') this.emit({ type: 'auth_ok' });
        else if (m.type === 'ping') this.emit({ type: 'pong', id: m.id });
        else this.emit({ id: m.id, type: 'result', success: !m.type.startsWith('config/') || registriesAllowed, result: m.type === 'config/entity_registry/list_for_display' ? { entities: entities.map(e => ({ ei: e.entity_id, pl: e.platform, di: e.device_id })) } : m.type === 'config/device_registry/list' ? devices : null });
      });
    }
    close() { this.readyState = 3; }
  }
  const client = new HomeAssistantClient('http://ha.fixture.invalid', 'fixture-only', {
    now: () => clock, WebSocket: Socket as unknown as typeof WebSocket,
    setTimeout: (run, delay) => { const id = ++timerId; timers.set(id, { at: clock + delay, run }); return id; }, clearTimeout: id => { timers.delete(id as number); }, setInterval: () => 1, clearInterval: () => {},
    fetch: (async (input: any, init: any) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/states') return Response.json([...states.values()]);
      if (path.startsWith('/api/states/')) {
        const state = states.get(decodeURIComponent(path.slice(12)));
        return state ? Response.json(state) : new Response('Fixture entity not found', { status: 404 });
      }
      const body = JSON.parse(init.body); calls.push({ path, body });
      if (path.endsWith('/play_media') && playDelayMs) await new Promise<void>((resolve, reject) => {
        const aborted = () => { clearTimeout(timer); abortedPlays.push(body.media_type); reject(init.signal.reason); };
        const timer = setTimeout(() => { init.signal.removeEventListener('abort', aborted); resolve(); }, playDelayMs);
        if (init.signal.aborted) aborted(); else init.signal.addEventListener('abort', aborted, { once: true });
      });
      if (path.endsWith('/play_media') && playGate) await playGate;
      if (path.endsWith('/play_media') && playStatus !== 200) return new Response('Fixture play refused', { status: playStatus });
      if (path.endsWith('/search')) return Response.json(searchResponse);
      if (path.endsWith('/get_library')) return Response.json(libraryResponse);
      if (path.endsWith('/get_queue')) {
        const attrs = states.get(body.entity_id)?.attributes;
        const status = queueStatus !== 200 ? queueStatus : attrs?.app_id === 'Spotify' && attrs.active_queue === null ? 500 : 200;
        if (status !== 200) return new Response('500 Internal Server Error\nServer got itself in trouble', { status });
        return Response.json({ changed_states: [], service_response: { [body.entity_id]: { queue_id: 'RINCON_FIXTURE', active: true, name: 'Fixture room', elapsed_time: 0, ...structuredClone(queue) } } });
      }
      if (path.endsWith('/play_media') && confirms) {
        const item = { queue_item_id: `q${calls.length}`, name: body.media_type === 'track' ? 'Fixture song' : 'First collection track', media_item: { name: body.media_type === 'track' ? 'Fixture song' : 'First collection track', uri: body.media_id } };
        if (body.enqueue === 'next') { queue.items++; queue.next_item = item; }
        else if (body.enqueue === 'add') { queue.items++; if (!queue.next_item) queue.next_item = item; }
        else {
          queue.items = body.media_type === 'track' ? 1 : collectionSize; queue.current_index = 0; queue.current_item = item;
          queue.next_item = queue.items > 1 ? { ...item, queue_item_id: `${item.queue_item_id}-1`, name: 'Later collection track 1' } : null;
          const target = sonos[ma.indexOf(body.entity_id)]!;
          for (const id of states.get(target)!.attributes.group_members as string[]) {
            const state = states.get(id)!; state.state = 'playing'; state.attributes.media_title = item.name; state.attributes.source = 'Music';
            Object.assign(states.get(ma[sonos.indexOf(id)]!)!.attributes, { app_id: 'music_assistant', active_queue: 'RINCON_FIXTURE' });
          }
        }
        if (body.enqueue === 'next' || body.enqueue === 'add') Object.assign(states.get(body.entity_id)!.attributes, { app_id: 'music_assistant', active_queue: 'RINCON_FIXTURE' });
        afterPlay?.();
      }
      const state = states.get(body.entity_id);
      if (state && confirms) {
        if (path.endsWith('/media_pause')) state.state = 'paused';
        if (path.endsWith('/media_play')) state.state = 'playing';
        if (path.endsWith('/media_next_track')) state.attributes.media_title = 'Next fixture song';
        if (path.endsWith('/media_previous_track')) state.attributes.media_title = 'Previous fixture song';
        if (path.endsWith('/volume_set')) state.attributes.volume_level = body.volume_level;
        if (path.endsWith('/media_seek')) state.attributes.media_position = body.seek_position;
        if (path.endsWith('/shuffle_set')) { state.attributes.shuffle = body.shuffle; queue.shuffle_enabled = body.shuffle; }
        if (path.endsWith('/repeat_set')) { state.attributes.repeat = body.repeat; queue.repeat_mode = body.repeat; }
        if (path.endsWith('/join')) for (const id of [body.entity_id, ...body.group_members]) states.get(id)!.attributes.group_members = [body.entity_id, ...body.group_members];
        if (path.endsWith('/unjoin')) { const group = state.attributes.group_members as string[]; for (const id of group) states.get(id)!.attributes.group_members = id === body.entity_id ? [id] : group.filter(x => x !== body.entity_id); }
      }
      return Response.json([]);
    }) as typeof fetch,
  });
  return { client, states, entities, devices, calls, queue, sonos, ma, abortedPlays, delayPlay: (ms: number) => { playDelayMs = ms; }, playFailure: (status: number) => { playStatus = status; }, catalogue: (search: unknown, library?: unknown) => { searchResponse = search; if (library) libraryResponse = library; }, queueFailure: (status: number) => { queueStatus = status; }, afterPlay: (run: () => void) => { afterPlay = run; }, tick: () => { clock += 2000; for (const [id, timer] of timers) if (timer.at <= clock) { timers.delete(id); timer.run(); } }, push: (id: string) => socket?.emit({ type: 'event', id: subscription, event: { event_type: 'state_changed', data: { entity_id: id, new_state: structuredClone(states.get(id)) } } }), noConfirm: () => { confirms = false; }, refuseRegistries: () => { registriesAllowed = false; }, holdPlay: () => { let release!: () => void; playGate = new Promise<void>(resolve => { release = resolve; }); return () => { playGate = null; release(); }; } };
}

test('Music pairs by shared device identifiers and discovers a returning Littles player', async () => {
  const f = houseFixture(); await f.client.start();
  try {
    const players = await f.client.musicPlayers();
    expect(players.get(f.sonos[0]!)).toBe('media_player.kitchen_2');
    expect(players.get(f.sonos[3]!)).toBe('media_player.master_bathroom');
    expect(f.sonos.map(id => players.get(id) ?? null)).toEqual(f.ma.map(id => id || null));
    expect(players.has(f.sonos[6]!)).toBe(false);
    f.entities.push({ entity_id: 'media_player.returned_littles', device_id: 'm6', platform: 'music_assistant' });
    f.devices.push({ id: 'm6', identifiers: [['music_assistant', 'RINCON_FIXTURE_6']] });
    expect((await f.client.musicPlayers(true)).get(f.sonos[6]!)).toBe('media_player.returned_littles');
    f.entities.push({ entity_id: 'media_player.returned_kids_2', device_id: 'm5', platform: 'music_assistant' });
    f.devices.push({ id: 'm5', identifiers: [['music_assistant', 'RINCON_FIXTURE_5']] });
    for (let n = 0; n < 30; n++) f.tick();
    expect((await f.client.musicPlayers()).get(f.sonos[5]!)).toBe('media_player.returned_kids_2');
  } finally { f.client.stop(); }
});

test('registry refusal fails closed and the two MA services reject invalid destinations and payloads before HTTP', async () => {
  const f = houseFixture(); await f.client.start();
  try {
    for (const [room, service, data] of [
      ['media_player.not_a_room', 'get_queue', {}],
      [f.sonos[0]!, 'transfer_queue', {}],
      [f.sonos[0]!, 'play_media', { media_id: 'spotify:track:1234567890123456789012', media_type: 'artist', enqueue: 'replace' }],
      [f.sonos[0]!, 'play_media', { media_id: 'spotify:track:1234567890123456789012', media_type: 'track', enqueue: 'anything' }],
      [f.sonos[0]!, 'play_media', { media_id: 'spotify:track:1234567890123456789012', media_type: 'track', enqueue: ['replace'] }],
      [f.sonos[0]!, 'get_queue', { extra: true }],
    ] as const) await expect(f.client.musicService(room, 'music_assistant', service, data)).rejects.toThrow();
    await expect(f.client.musicService(f.sonos[0]!, 'media_player', 'repeat_set', { repeat: ['all'] })).rejects.toThrow();
    expect(await f.client.callService('fixture', f.sonos[0]!, 'media_player', 'repeat_set', { data: { repeat: ['all'] } })).toMatchObject({ ok: false, reason: 'not_allowed' });
    expect(f.calls).toEqual([]);
    // The generic lane cannot bypass the registry-scoped MA transport.
    expect(await f.client.callService('fixture', 'music_assistant.unresolved', 'music_assistant', 'get_queue')).toMatchObject({ ok: false, reason: 'not_allowed' });
    expect(f.calls).toEqual([]);
    f.refuseRegistries(); await expect(f.client.musicPlayers(true)).rejects.toThrow('permission');
  } finally { f.client.stop(); }
});
