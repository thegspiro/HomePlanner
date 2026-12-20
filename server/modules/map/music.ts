import { createHash, randomUUID } from 'node:crypto';
import { HA_SONOS_SPEAKERS, boundedHABytes, type HomeAssistantClient, type HAState } from '../../ha.ts';
import { badRequest, HttpError, tooMany } from '../../lib/http.ts';

type Item = { selection: string; title: string; artist: string; type: 'track' | 'playlist' };
type Selection = { uri: string; actor: string; expires: number; item: Item; binding: string };
type Config = { entry: string; provider: string; verified: boolean; resolverUrl?: string; resolverToken?: string; fetch?: typeof fetch };
type Device = { entity_id: string; state: string };
export type MusicResult = { ok: true; outcome: 'confirmed' | 'unknown' | 'partial'; message?: string; affected: string[] };
let injected: Config | null = null;
const selections = new Map<string, Selection>();
const resolved = new Map<string, { expires: number; uri: string | null }>();
const searches = new Map<string, { expires: number; items: Record<string, any>[] }>();
const browseTimes = new Map<string, number[]>();
let busy = false;
let browsing = 0;
export function configureMapMusic(config: Config | null): void {
  injected = config; selections.clear(); resolved.clear(); searches.clear(); browseTimes.clear();
}
function config(): Config {
  return injected ?? { entry: process.env.BURROW_MUSIC_ASSISTANT_ENTRY ?? '', provider: process.env.BURROW_MUSIC_ASSISTANT_PROVIDER ?? '',
    verified: process.env.BURROW_SONOS_INDEPENDENT_VERIFIED === '1', resolverUrl: process.env.BURROW_MUSIC_ASSISTANT_URL,
    resolverToken: process.env.BURROW_MUSIC_ASSISTANT_TOKEN };
}
const unavailable = (message: string) => new HttpError(503, message, 'unavailable');
const conflict = (message: string) => new HttpError(409, message, 'conflict');
const record = (v: unknown): Record<string, any> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {};
const boundedText = (v: unknown) => typeof v === 'string' ? v.slice(0, 200) : '';
const bind = (c: Config) => `${c.entry}:${c.provider}:${c.resolverUrl ?? ''}`;
const eligible = (devices: Device[]) => devices.filter(d => HA_SONOS_SPEAKERS.includes(d.entity_id)).map(d => d.entity_id).sort();
const available = (state: HAState | undefined) => !!state && !['unavailable', 'unknown', 'off'].includes(state.state);
export function sonosMembers(state: HAState | undefined): string[] | null {
  const value = state?.attributes.group_members;
  return Array.isArray(value) && value.length > 0 && value.length <= 16 && value.every(id => typeof id === 'string' && /^media_player\.[a-z0-9_]+$/.test(id))
    && new Set(value).size === value.length && value.includes(state!.entity_id) ? value as string[] : null;
}
function topology(client: HomeAssistantClient | undefined, ids: string[]): string {
  return createHash('sha256').update(JSON.stringify(ids.map(id => {
    const state = client?.getState(id);
    // State and queue identity protect a newly busy destination as well as topology.
    return [id, state?.state ?? 'unavailable', sonosMembers(state), state?.attributes.media_content_id ?? null,
      state?.attributes.source ?? null, state?.attributes.queue_size ?? null];
  }))).digest('hex').slice(0, 24);
}
/** Why music cannot play yet, from its setup and the house connection alone (no speakers), or null when both are ready. */
export function musicSetupMessage(client: Pick<HomeAssistantClient, 'getSync'> | undefined): string | null {
  const c = config();
  return !c.entry || !c.provider ? 'Music library is not connected yet.'
    : !c.resolverUrl || !c.resolverToken ? 'Music library item resolution is not connected yet.'
    : !c.verified ? 'Independent speaker playback is awaiting its house test.'
    : !client?.getSync().fresh ? 'The house connection is not current.' : null;
}
export function musicStatus(client: HomeAssistantClient | undefined, devices: Device[]) {
  const speakers = eligible(devices);
  const message = musicSetupMessage(client)
    ?? (!speakers.some(id => available(client!.getState(id))) ? 'The mapped speakers are unavailable.' : null);
  return { available: message === null, message, speakers, topology: topology(client, speakers) };
}

async function spotifyUri(raw: Record<string, any>, c: Config, signal: AbortSignal): Promise<string | null> {
  signal.throwIfAborted();
  const type = raw.media_type;
  if (type !== 'track' && type !== 'playlist') return null;
  const uri = raw.uri;
  if (typeof uri !== 'string' || uri.length > 250) return null;
  const match = /^([a-zA-Z0-9_-]+):\/\/(track|playlist)\/([A-Za-z0-9]+)$/.exec(uri);
  if (!match || match[2] !== type || !['library', 'spotify', c.provider].includes(match[1])) return null;
  if (match[1] === c.provider && match[1] !== 'library' && /^[A-Za-z0-9]{22}$/.test(match[3])) return `spotify:${type}:${match[3]}`;
  const cacheKey = `${bind(c)}:${uri}`;
  const cached = resolved.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.uri;
  if (!c.resolverUrl || !c.resolverToken) throw unavailable('The music library still needs its Spotify item resolver.');
  let authority: URL;
  try { authority = new URL(c.resolverUrl); } catch { throw unavailable('The music item resolver is not configured.'); }
  if (!['http:', 'https:'].includes(authority.protocol) || authority.username || authority.password || authority.search || authority.hash) throw unavailable('The music item resolver is not configured.');
  const response = await (c.fetch ?? fetch)(new URL('/api', authority.origin), {
    method: 'POST', redirect: 'error', headers: { authorization: `Bearer ${c.resolverToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message_id: randomUUID(), command: 'music/item_by_uri', args: { uri, allow_update_metadata: false } }), signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
  });
  if (!response.ok) throw unavailable('The music item resolver is unavailable.');
  // MA's HTTP /api handler returns the item directly; WS and HA service
  // envelopes are different. Verified against webserver/controller.py.
  const detail = record(JSON.parse(new TextDecoder().decode(await boundedHABytes(response, 256 * 1024))));
  if (detail.media_type !== type || detail.uri !== uri || !Array.isArray(detail.provider_mappings)) throw unavailable('The music item resolver returned an unrecognized item.');
  const mappings = detail.provider_mappings.filter((m: any) => m?.provider_domain === 'spotify' && m?.provider_instance === c.provider && m.available !== false && /^[A-Za-z0-9]{22}$/.test(m.item_id));
  const ids = [...new Set(mappings.map((m: any) => m.item_id))];
  const answer = ids.length === 1 ? `spotify:${type}:${ids[0]}` : null;
  if (resolved.size >= 500) resolved.delete(resolved.keys().next().value!);
  resolved.set(cacheKey, { expires: Date.now() + 300_000, uri: answer });
  return answer;
}
function offsetValue(value: string | null): number {
  if (value !== null && !/^\d{1,5}$/.test(value)) throw badRequest('invalid offset');
  const offset = Number(value ?? 0);
  if (offset > 10_000 || offset % 20 !== 0) throw badRequest('invalid offset');
  return offset;
}
export async function musicBrowse(client: HomeAssistantClient, actor: string, url: URL, search: boolean, cancel?: AbortSignal) {
  const signal = cancel ? AbortSignal.any([cancel, AbortSignal.timeout(7_000)]) : AbortSignal.timeout(7_000);
  signal.throwIfAborted();
  const c = config();
  if (!c.entry || !c.provider) throw unavailable('Music library is not connected yet.');
  const offset = offsetValue(url.searchParams.get('offset'));
  const query = url.searchParams.get('q')?.trim() ?? '';
  if (search && (!query || query.length > 120 || /[\x00-\x1f]/.test(query))) throw badRequest('search needs 1 to 120 characters');
  if (search && offset >= 200) throw badRequest('search page is out of range');
  const times = (browseTimes.get(actor) ?? []).filter(t => t > Date.now() - 10_000);
  if (times.length >= 12 || browsing >= 8) throw tooMany('Give the music library a moment.');
  if (browseTimes.size >= 128 && !browseTimes.has(actor)) browseTimes.delete(browseTimes.keys().next().value!);
  browseTimes.set(actor, [...times, Date.now()]); browsing++;
  try {
    let raw: Record<string, any>[];
    let next: number | null;
    const key = `${bind(c)}:${actor}:${query}`;
    const cached = search ? searches.get(key) : undefined;
    if (cached && cached.expires > Date.now()) {
      raw = cached.items; next = offset + 20 < raw.length ? offset + 20 : null;
    } else {
      // Spotify enriches each result: 100 per type exceeded the live seven-second
      // budget. Twenty per type keeps both kinds searchable with cached paging.
      const response = record(await client.musicCatalogue(search ? 'search' : 'get_library', search
        ? { config_entry_id: c.entry, name: query, media_type: ['track', 'playlist'], limit: 20, library_only: false }
        : { config_entry_id: c.entry, media_type: 'playlist', limit: 20, offset, order_by: 'name' }, signal));
      const result = record(response.service_response);
      if (search && (!Array.isArray(result.tracks) || !Array.isArray(result.playlists))) throw unavailable('Music search returned an unrecognized response.');
      const upstream = search ? [...(Array.isArray(result.tracks) ? result.tracks : []), ...(Array.isArray(result.playlists) ? result.playlists : [])] : result.items;
      if (!Array.isArray(upstream) || upstream.length > (search ? 200 : 20)) throw unavailable('Music library returned an unrecognized response.');
      raw = upstream.map(value => { const item = record(value); return { uri: typeof item.uri === 'string' ? item.uri.slice(0, 250) : '', media_type: item.media_type,
        name: boundedText(item.name), artists: Array.isArray(item.artists) ? item.artists.slice(0, 4).map(a => ({ name: boundedText(record(a).name) })) : [] }; });
      if (search) {
        if (searches.size >= 40) searches.delete(searches.keys().next().value!);
        searches.set(key, { expires: Date.now() + 120_000, items: raw });
        next = offset + 20 < raw.length ? offset + 20 : null;
      } else next = raw.length === 20 ? offset + 20 : null;
    }
    const rawPage = search ? raw.slice(offset, offset + 20) : raw;
    const page: Array<{ uri: string; title: string; artist: string; type: Item['type'] }> = [];
    // Resolve only this page, four at once, under one seven-second budget shared
    // with the HA query and request cancellation. Obsolete queries release slots.
    for (let i = 0; i < rawPage.length; i += 4) {
      signal.throwIfAborted();
      const batch = await Promise.all(rawPage.slice(i, i + 4).map(async item => {
        const uri = await spotifyUri(item, c, signal);
        if (!uri || !item.name || (!search && item.media_type !== 'playlist')) return null;
        return { uri, type: item.media_type as Item['type'], title: item.name as string,
          artist: item.artists.map((a: { name: string }) => a.name).join(', ') };
      }));
      page.push(...batch.filter((item): item is NonNullable<typeof item> => item !== null));
    }
    for (const [id, selected] of selections) if (selected.expires <= Date.now()) selections.delete(id);
    const actorEntries = [...selections].filter(([, s]) => s.actor === actor);
    for (const [id] of actorEntries.slice(0, Math.max(0, actorEntries.length + page.length - 200))) selections.delete(id);
    const result = page.map(item => {
      if (selections.size >= 1600) selections.delete(selections.keys().next().value!);
      const selection = randomUUID();
      const publicItem: Item = { selection, title: item.title, artist: item.artist, type: item.type };
      selections.set(selection, { actor, uri: item.uri, item: publicItem, expires: Date.now() + 300_000, binding: bind(c) });
      return publicItem;
    });
    return { ok: true as const, items: result, next_offset: next };
  } catch (e) { if (e instanceof HttpError) throw e; throw unavailable('Music library is unavailable.'); }
  finally { browsing--; }
}

function queueItems(value: unknown, id: string): unknown[] {
  const response = record(record(value).service_response);
  const queue = response[id];
  // HA's entity service returns {entity_id: native_result}; Sonos result is a list.
  const items = queue;
  if (!Array.isArray(items)) throw unavailable('Speaker queue could not be verified.');
  return items;
}
const content = (s: HAState | undefined) => s?.attributes.media_content_id ?? null;
export const sonosTvAudio = (s: HAState | undefined): boolean => typeof s?.attributes.source === 'string' && /^(tv|line.in)$/i.test(s.attributes.source);
const sameSet = (a: string[], b: string[]) => [...a].sort().join('|') === [...b].sort().join('|');
async function queues(client: HomeAssistantClient, ids: string[], signal: AbortSignal) {
  const entries = await Promise.all(ids.map(async id => [id, queueItems(await client.sonosQueue(id, signal), id)] as const));
  return new Map(entries);
}
function spotifyTrack(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let decoded: string; try { decoded = decodeURIComponent(value); } catch { return null; }
  return /(?:^|:)spotify:track:([A-Za-z0-9]{22})(?:$|[?&.])/.exec(decoded)?.[1] ?? null;
}

export async function musicCommand(client: HomeAssistantClient, actor: string, devices: Device[], raw: unknown, play: boolean, limiterActor = actor, cancel?: AbortSignal, authorize?: (targets: string[]) => void): Promise<MusicResult | import('../../ha.ts').HACommandRefusal> {
  const signal = cancel ? AbortSignal.any([cancel, AbortSignal.timeout(8_500)]) : AbortSignal.timeout(8_500);
  const body = record(raw); const c = config(); const status = musicStatus(client, devices);
  if (!status.available) throw unavailable(status.message!);
  if (typeof body.entity_id !== 'string' || !status.speakers.includes(body.entity_id)) throw badRequest('That speaker is not on the family map.');
  if (body.topology !== status.topology) throw conflict('Speaker groups changed. Refresh before trying again.');
  if (play ? !['room', 'all'].includes(body.target) : !['play', 'pause'].includes(body.action)) throw badRequest('That music action is not available.');
  if (body.include_tv !== undefined && typeof body.include_tv !== 'boolean') throw badRequest('include_tv must be true or false');
  const selection = play && typeof body.selection === 'string' ? selections.get(body.selection) : undefined;
  if (play && (!selection || selection.actor !== actor || selection.expires <= Date.now() || selection.binding !== bind(c))) throw conflict('Choose the music again; that selection has expired.');
  if (busy) throw conflict('Another speaker command is still being checked.');
  busy = true;
  const affected = new Set<string>();
  try {
    const ids = status.speakers;
    const live = await client.observeEntities(ids, signal);
    if (!live || topology(client, ids) !== body.topology) throw conflict('Speaker state changed. Refresh before trying again.');
    const before = new Map(live.map(s => [s.entity_id, s]));
    const targetId = body.entity_id as string;
    const all = play && body.target === 'all';
    const unavailableIds = ids.filter(id => !available(before.get(id)));
    let targets = all ? ids.filter(id => available(before.get(id)) && (body.include_tv === true || !sonosTvAudio(before.get(id)))) : [targetId];
    if (!available(before.get(targetId))) throw unavailable('That speaker is unavailable.');
    if (sonosTvAudio(before.get(targetId)) && body.include_tv !== true) throw conflict('That speaker is playing TV audio. Choose explicitly whether to replace it.');
    if (!targets.includes(targetId)) targets = [targetId, ...targets];
    for (const id of targets) {
      const members = sonosMembers(before.get(id));
      if (!members || members.some(member => !ids.includes(member) || !available(before.get(member)))) throw conflict('This group includes an unmapped or unavailable speaker. Separate it in the house first.');
    }
    const protectedIds = ids.filter(id => !targets.includes(id) && available(before.get(id)));
    const beforeQueues = await queues(client, [...new Set([...targets, ...protectedIds])], signal);
    signal.throwIfAborted();
    // Queue reads are asynchronous. Refuse a destination that became busy or
    // regrouped while those reads were in flight, before issuing any command.
    if (!await client.observeEntities(ids, signal) || topology(client, ids) !== body.topology) throw conflict('Speaker state changed. Refresh before trying again.');
    const commandTargets = [...new Set(targets.flatMap(id => sonosMembers(before.get(id)) ?? [id]))];
    authorize?.(commandTargets);
    const refusal = client.reserveCommands(limiterActor, commandTargets);
    if (refusal) return refusal;
    // Selection references are one-shot: timeout/retry cannot replay a command.
    if (selection) selections.delete(body.selection);
    const send = async (id: string, service: Parameters<HomeAssistantClient['sonosService']>[1], data = {}) => {
      signal.throwIfAborted();
      // A multi-step operation may yield while reading back Sonos state. The
      // lease can expire, be released, or replace its target set meanwhile.
      // Revalidate the complete physical effect set immediately before each
      // service call so a stale operation cannot continue dispatching.
      authorize?.(commandTargets);
      affected.add(id);
      await client.sonosService(id, service, data, signal);
    };
    const readback = async () => {
      const states = await client.observeEntities(ids, signal);
      if (!states) throw new Error('Speaker readback unavailable');
      const afterQueues = await queues(client, protectedIds, signal);
      for (const id of protectedIds) {
        const current = client.getState(id); const previous = before.get(id)!;
        if (current?.state !== previous.state || content(current) !== content(previous) || JSON.stringify(afterQueues.get(id)) !== JSON.stringify(beforeQueues.get(id))) throw new Error('Another room changed during this operation');
      }
    };
    // Native unjoin handles coordinator removal; every other room's content and
    // queue is re-read before any playback command may follow it. Physical proof
    // of that behavior is required before enabling this path at home.
    for (const id of targets) {
      const group = sonosMembers(client.getState(id));
      if (!group) throw new Error('Speaker group unavailable');
      if (group.length > 1 && (!all || !sameSet(group, targets))) {
        await send(id, 'unjoin'); await readback();
        if (!sameSet(sonosMembers(client.getState(id)) ?? [], [id])) throw new Error('Speaker did not separate');
      }
    }
    if (all && targets.length > 1 && !sameSet(sonosMembers(client.getState(targetId)) ?? [], targets)) {
      await send(targetId, 'join', { group_members: targets.filter(id => id !== targetId) });
      targets.forEach(id => affected.add(id)); await readback();
      if (targets.some(id => !sameSet(sonosMembers(client.getState(id)) ?? [], targets))) throw new Error('Speaker group was only partly formed');
    }
    if (selection) await send(targetId, 'play_media', { media_content_id: selection.uri, media_content_type: 'music', enqueue: 'replace' });
    else await send(targetId, body.action === 'play' ? 'media_play' : 'media_pause');
    targets.forEach(id => affected.add(id));
    await readback();
    const afterQueue = queueItems(await client.sonosQueue(targetId, signal), targetId);
    const current = client.getState(targetId);
    const sameQueue = JSON.stringify(afterQueue) === JSON.stringify(beforeQueues.get(targetId));
    const expected = selection?.uri.startsWith('spotify:track:') ? selection.uri.slice('spotify:track:'.length) : null;
    const position = current?.attributes.queue_position;
    const queueTrack = typeof position === 'number' && position > 0 ? spotifyTrack(record(afterQueue[position - 1]).media_content_id) : null;
    const confirmed = selection ? !!expected && current?.state === 'playing' && spotifyTrack(content(current)) === expected && queueTrack === expected
      : current?.state === (body.action === 'pause' ? 'paused' : 'playing') && sameQueue && content(current) === content(before.get(targetId));
    const excludedTv = all ? ids.filter(id => !targets.includes(id) && sonosTvAudio(before.get(id))) : [];
    const partial = all && unavailableIds.length > 0;
    return { ok: true, outcome: partial ? 'partial' : confirmed ? 'confirmed' : 'unknown', affected: [...affected],
      message: partial ? 'Available rooms were addressed; some speakers are unavailable.' : excludedTv.length ? 'TV audio was left playing. Check the selected rooms.'
        : confirmed ? undefined : 'The command was sent; the requested playback could not yet be confirmed.' };
  } catch (e) {
    if (affected.size) return { ok: true, outcome: 'partial', affected: [...affected], message: 'The operation stopped after an incomplete change. Refresh and check the rooms before trying again.' };
    if (e instanceof HttpError) throw e;
    throw unavailable('Speaker state or queue could not be verified. No command was sent.');
  } finally { busy = false; }
}
