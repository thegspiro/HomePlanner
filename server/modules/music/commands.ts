import { randomUUID } from 'node:crypto';
import { getUser, actorRef } from '../../actor.ts';
import type { DB } from '../../db.ts';
import { MusicServiceError, type HomeAssistantClient } from '../../ha.ts';
import { sharedMusicHomeAssistant as sharedHomeAssistant } from '../../demo/index.ts';
import { badRequest, HttpError } from '../../lib/http.ts';
import type { Ctx } from '../../module.ts';
import { musicItem, roomId, ROOM_NAMES, type MusicItem } from './store.ts';
import { roomState, pairedMusicPlayers } from './state.ts';
import { musicArtwork, normalizeMusicId } from '../../lib/music-identity.ts';
import { normalizeLine } from '../../lib/text.ts';

type QueueItem = { queue_item_id: string; name: string; media_item?: { name?: string; uri?: string; image?: string; artists?: { name?: string }[] }; item?: MusicItem | null };
export type MusicQueue = { source: 'ma' | 'spotify'; items: number; current_index: number; current_item: QueueItem | null; next_item: QueueItem | null; shuffle_enabled: boolean; repeat_mode: string };
export async function readQueue(client: HomeAssistantClient, room: string, signal?: AbortSignal): Promise<MusicQueue> {
  const player = (await pairedMusicPlayers(client)).get(room);
  let response: { service_response?: Record<string, unknown> };
  try {
    response = await client.musicService(room, 'music_assistant', 'get_queue', {}, signal) as typeof response;
  } catch (error) {
    // Only the captured Spotify-app/no-MA-queue case is an external queue.
    // A status alone, stale attributes, or another error must never authorize a play.
    if (error instanceof MusicServiceError && error.status === 500 && player
      && await client.observeEntities([player, room], signal)) {
      const attrs = client.getState(player)?.attributes;
      if (attrs?.app_id === 'Spotify' && attrs.active_queue === null && ['playing', 'paused'].includes(client.getState(room)?.state ?? '')) {
        return { source: 'spotify', items: 0, current_index: 0, current_item: null, next_item: null, shuffle_enabled: false, repeat_mode: 'off' };
      }
    }
    throw new HttpError(503, 'The room queue could not be checked. No command was sent.');
  }
  const q = response?.service_response?.[player!] as MusicQueue;
  if (q && q.current_index === null && q.current_item === null) q.current_index = 0;
  if (!q || !Number.isInteger(q.items) || q.items < 0 || q.items > 10000 || !Number.isInteger(q.current_index) || q.current_index < -1 || q.current_index === -1 && q.current_item !== null || q.items > 0 && q.current_index >= q.items || q.items === 0 && (q.current_item !== null || q.current_index > 0)
    || q.current_item !== null && (!q.current_item || typeof q.current_item.queue_item_id !== 'string')) throw new HttpError(503, 'Up next could not be read. Try again in a moment. No command was sent.');
  const safeItem = (item: QueueItem): QueueItem => {
    if (!item || typeof item.queue_item_id !== 'string') throw new HttpError(503, 'Up next could not be read. Try again in a moment. No command was sent.');
    const uri = item.media_item?.uri;
    const id = normalizeMusicId(uri);
    const name = normalizeLine(String(item.media_item?.name ?? item.name ?? '')).slice(0, 200);
    const song: MusicItem | null = id?.startsWith('spotify:track:') && name ? { id, type: 'track', title: name, subtitle: normalizeLine(item.media_item?.artists?.map(a => a.name ?? '').join(', ') ?? '').slice(0, 200), art: musicArtwork(item.media_item?.image) } : null;
    return { queue_item_id: item.queue_item_id.slice(0, 200), name: normalizeLine(String(item.name ?? '')).slice(0, 200), media_item: { name, ...(id ? { uri: id } : {}) }, item: song };
  };
  return { source: 'ma', items: q.items, current_index: q.current_index, current_item: q.current_item ? safeItem(q.current_item) : null, next_item: q.next_item ? safeItem(q.next_item) : null, shuffle_enabled: q.shuffle_enabled === true, repeat_mode: ['off', 'all', 'one'].includes(q.repeat_mode) ? q.repeat_mode : 'off' };
}
type PlayRecord = { user_id: string; queue_count: number; queue_index: number; members: string; current_item_id: string | null; next_item_id: string | null };
function continuesQueue(q: MusicQueue, anchor: Pick<PlayRecord, 'queue_count' | 'queue_index' | 'current_item_id' | 'next_item_id'>): boolean {
  const current = q.current_item?.queue_item_id;
  return q.source === 'ma' && !!anchor.current_item_id && !!current && q.current_index >= anchor.queue_index
    && (q.current_index === anchor.queue_index ? current === anchor.current_item_id
      : q.items >= anchor.queue_count && (q.current_index !== anchor.queue_index + 1 || !anchor.next_item_id || current === anchor.next_item_id));
}
function owner(db: DB, client: HomeAssistantClient, room: string, q: MusicQueue): string | null {
  const r = roomState(client, room);
  const record = db.query<PlayRecord, [string]>('SELECT * FROM music_play_records WHERE room=?').get(room);
  if (!record) return null;
  const person = getUser(db, record.user_id);
  const current = q.current_item?.queue_item_id;
  const changed = !continuesQueue(q, record) || r.state === 'TV audio' || !person || person.disabled_at || person.role === 'guest'
    || JSON.stringify([...r.members].sort()) !== record.members;
  if (changed) {
    db.query('DELETE FROM music_play_records WHERE room=?').run(room);
    return null;
  }
  if (r.state !== 'Playing') return null;
  // Autofill keeps the current anchor; observed advance rolls current/next forward.
  // Beyond the observed next item, MA provides no queue generation identity: courtesy only.
  db.query('UPDATE music_play_records SET queue_count=?,queue_index=?,current_item_id=?,next_item_id=? WHERE room=?').run(q.items, q.current_index, current!, q.next_item?.queue_item_id ?? null, room);
  return record.user_id;
}
const busy = new WeakMap<HomeAssistantClient, Set<string>>();
// Tokens are in-memory too, so revisions need no durable history. A confirmed replace
// or explicit regroup invalidates an older token even after several unseen advances.
const revisions = new WeakMap<HomeAssistantClient, Map<string, number>>();
function reviseRooms(client: HomeAssistantClient, rooms: string[]) {
  const values = revisions.get(client) ?? new Map<string, number>(); revisions.set(client, values);
  for (const room of rooms) values.set(room, (values.get(room) ?? 0) + 1);
}
type RoomObservation = { room: string; state: string; title: string; members: string; owner: string | null; revision: number; queue: MusicQueue };
function ownershipSnapshot(db: DB, client: HomeAssistantClient, rooms: string[], queues: Map<string, MusicQueue>): RoomObservation[] {
  return rooms.map(room => {
    const r = roomState(client, room); const queue = queues.get(room)!;
    return { room, state: r.state, title: r.title, members: JSON.stringify([...r.members].sort()), owner: owner(db, client, room, queue), revision: revisions.get(client)?.get(room) ?? 0, queue };
  });
}
function sameMusic(before: RoomObservation[], after: RoomObservation[]): boolean {
  return before.length === after.length && before.every((old, index) => {
    const now = after[index]!;
    if (old.room !== now.room || old.state !== now.state || old.members !== now.members || old.owner !== now.owner || old.revision !== now.revision || old.queue.source !== now.queue.source) return false;
    // The live ownership record has already followed legitimate inserts/advances.
    // A token's old next anchor must not contradict that newer, validated record.
    if (old.owner) return true;
    if (old.state === 'TV audio' || old.queue.source === 'spotify') return old.title === now.title;
    if (!old.queue.current_item) return !now.queue.current_item && old.queue.current_index === now.queue.current_index;
    return continuesQueue(now.queue, { queue_count: old.queue.items, queue_index: old.queue.current_index, current_item_id: old.queue.current_item.queue_item_id, next_item_id: old.queue.next_item?.queue_item_id ?? null });
  });
}
const confirmations = new Map<string, { user: string; intent: string; snapshot: RoomObservation[]; expires: number }>();
/** The kitchen wall plays as nobody (`null`): its confirmations are its own, never a person's. */
const WALL_CONFIRMER = 'panel:wall';
function confirmationNeeded(raw: unknown, who: string | null, intent: string, snapshot: RoomObservation[], asking: boolean): string | null {
  const user = who ?? WALL_CONFIRMER;
  const token = typeof raw === 'string' ? confirmations.get(raw) : undefined;
  if (typeof raw === 'string') confirmations.delete(raw);
  if (!asking || token && token.user === user && token.intent === intent && token.expires > Date.now() && sameMusic(token.snapshot, snapshot)) return null;
  for (const [key, value] of confirmations) if (value.expires <= Date.now()) confirmations.delete(key);
  if (confirmations.size >= 128) confirmations.delete(confirmations.keys().next().value!);
  const confirmation = randomUUID(); confirmations.set(confirmation, { user, intent, snapshot, expires: Date.now() + 30000 });
  return confirmation;
}
/**
 * The rooms a command touches: the chosen rooms and every speaker grouped with them. For the
 * kitchen wall (`user` null) a speaker the house cannot reach that is only listed in a chosen
 * room's group is left out, so one unplugged Sonos never stops the rooms that answer
 * (run ISA burrow-wall-command-center ISC-66; a join that names it fails for the whole group).
 * A chosen room the house cannot reach is still refused by the caller.
 */
function groupRooms(client: HomeAssistantClient, players: Map<string, string>, selected: string[], user: string | null): string[] {
  const all = [...new Set(selected.flatMap(id => roomState(client, id).members))];
  if (user !== null) return all;
  return all.filter(id => selected.includes(id) || !Object.hasOwn(ROOM_NAMES, id) || roomState(client, id, players.get(id) ?? null).playable);
}
const unknown = (affected: string[]) => ({ outcome: 'unknown' as const, affected, message: 'The command was sent; the speaker result is unknown. Check the rooms before trying again.' });
/**
 * `user` is the family member playing, or `null` for the kitchen wall (run ISA
 * burrow-wall-command-center F5): the wall's music belongs to nobody, so it
 * leaves no play record, recent or last room, and asks before it replaces a
 * family member's music exactly as a person would.
 */
export async function playMusic(ctx: Ctx, user: string | null, raw: unknown) {
  const b = raw as { room?: unknown; rooms?: unknown; item?: unknown; enqueue?: unknown; confirmation?: unknown; shuffle?: unknown };
  const room = roomId(b?.room); const item = musicItem(b.item);
  const enqueue = b.enqueue === undefined ? 'replace' : b.enqueue;
  if (typeof enqueue !== 'string' || !['replace', 'play', 'next', 'add'].includes(enqueue) || b.shuffle !== undefined && typeof b.shuffle !== 'boolean') throw badRequest('Choose Play now, Play next or Add to Up next.');
  const chosen = b.rooms === undefined ? [room] : b.rooms;
  if (!Array.isArray(chosen) || !chosen.length || chosen.length > 8 || new Set(chosen).size !== chosen.length || !chosen.includes(room)) throw badRequest('Choose the rooms to play in.');
  const selected = chosen.map(roomId);
  // Covers bootstrap, queue reads, a cold MA play and confirmation within the router's 30 s.
  const signal = AbortSignal.any([ctx.req.signal, AbortSignal.timeout(25000)]);
  const client = await sharedHomeAssistant(); if (!client) throw new HttpError(503, 'The house connection is not available. Ask a parent to check it.');
  const players = await pairedMusicPlayers(client);
  if (!await client.observeMusicRooms(signal)) throw new HttpError(503, 'Room state could not be checked. Try again in a moment.');
  const affected = groupRooms(client, players, selected, user);
  if (affected.some(id => !Object.hasOwn(ROOM_NAMES, id))) throw badRequest('This group contains another speaker. Separate it in the house first.');
  if (affected.some(id => !roomState(client, id, players.get(id) ?? null).playable)) throw badRequest("Can't reach a selected room. Check it's plugged in, or choose another room. Ask a parent if it still needs setting up.");
  const locks = busy.get(client) ?? new Set<string>(); busy.set(client, locks);
  if (affected.some(id => locks.has(id))) throw new HttpError(409, 'A command in these rooms is still being checked.');
  affected.forEach(id => locks.add(id));
  let dispatched = false;
  try {
    const before = new Map(await Promise.all(affected.map(async id => [id, await readQueue(client, id, signal)] as const)));
    const intent = JSON.stringify({ room, selected, item, enqueue, shuffle: b.shuffle ?? false });
    const snapshot = ownershipSnapshot(ctx.db, client, affected, before);
    const adding = enqueue === 'next' || enqueue === 'add';
    const others = affected.flatMap(id => {
      const r = roomState(client, id); const ownerId = snapshot.find(s => s.room === id)!.owner;
      if (r.state !== 'TV audio' && (r.state !== 'Playing' || ownerId === user || adding && item.type === 'track')) return [];
      return [{ room: r.name, name: ownerId ? getUser(ctx.db, ownerId)!.name : 'someone', title: r.title, tv: r.state === 'TV audio' }];
    });
    const confirmation = confirmationNeeded(b.confirmation, user, intent, snapshot, !!others.length);
    if (confirmation) {
      return { outcome: 'takeover' as const, confirmation, question: { action: adding ? 'add' as const : 'replace' as const, people: others, requested: item.title, rooms: affected.map(id => ROOM_NAMES[id]), grouped_message: affected.length > 1 ? `${adding ? 'Music is added to these rooms together' : 'These rooms switch together'}: ${affected.map(id => ROOM_NAMES[id]).join(', ')}.` : null } };
    }
    const refused = client.reserveCommands(actorRef(ctx.actor), affected); if (refused) return refused;
    const regroup = selected.length > 1 && selected.some(id => JSON.stringify([...roomState(client, id).members].sort()) !== JSON.stringify([...affected].sort()));
    dispatched = true;
    if (regroup) {
      reviseRooms(client, affected);
      await client.sonosService(room, 'join', { group_members: affected.filter(id => id !== room) }, signal);
      if (!await client.observeEntities(affected, signal) || affected.some(id => JSON.stringify([...roomState(client, id).members].sort()) !== JSON.stringify([...affected].sort()))) return unknown(affected);
    }
    await client.musicService(room, 'music_assistant', 'play_media', { media_id: item.id, media_type: item.type, enqueue }, signal);
    if (b.shuffle === true && (enqueue === 'replace' || enqueue === 'play')) await client.musicService(room, 'media_player', 'shuffle_set', { shuffle: true }, signal);
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 400));
      if (!await client.observeEntities(affected, signal)) continue;
      const after = new Map(await Promise.all(affected.map(async id => [id, await readQueue(client, id, signal)] as const)));
      const confirmed = affected.every(id => {
        const q = after.get(id)!; const old = before.get(id)!; const r = roomState(client, id);
        if (enqueue === 'next' || enqueue === 'add') {
          const nextId = q.next_item?.media_item?.uri;
          const requestedNext = nextId ? nextId === item.id : (q.next_item?.media_item?.name ?? q.next_item?.name) === item.title;
          return q.source === 'ma' && q.items > old.items
            && (enqueue !== 'next' || item.type !== 'track' || requestedNext);
        }
        const name = q.current_item?.media_item?.name ?? q.current_item?.name;
        return r.state === 'Playing' && !!q.current_item?.queue_item_id && q.current_item.queue_item_id !== old.current_item?.queue_item_id
          && r.title === name && (item.type !== 'track' || name === item.title) && (b.shuffle !== true || r.shuffle);
      });
      if (confirmed) {
        ctx.db.transaction(() => {
          for (const id of affected) {
            const q = after.get(id)!;
            if (enqueue === 'next' || enqueue === 'add') {
              // Adding a song does not replace who started the still-observed queue.
              if (!owner(ctx.db, client, id, q)) ctx.db.query('DELETE FROM music_play_records WHERE room=?').run(id);
            } else if (user === null) ctx.db.query('DELETE FROM music_play_records WHERE room=?').run(id);
            else ctx.db.query('INSERT INTO music_play_records(room,user_id,queue_count,queue_index,members,current_item_id,next_item_id) VALUES(?,?,?,?,?,?,?) ON CONFLICT(room) DO UPDATE SET user_id=excluded.user_id,queue_count=excluded.queue_count,queue_index=excluded.queue_index,members=excluded.members,current_item_id=excluded.current_item_id,next_item_id=excluded.next_item_id').run(id, user, q.items, q.current_index, JSON.stringify([...roomState(client, id).members].sort()), q.current_item!.queue_item_id, q.next_item?.queue_item_id ?? null);
          }
          if (user === null) return;
          if (enqueue === 'replace' || enqueue === 'play') {
            const last = ctx.db.query<{ at: string }, [string]>('SELECT at FROM music_recents WHERE user_id=? ORDER BY at DESC LIMIT 1').get(user);
            const at = new Date(Math.max(Date.now(), last ? Date.parse(last.at) + 1 : 0)).toISOString();
            ctx.db.query('INSERT INTO music_recents VALUES(?,?,?,?) ON CONFLICT(user_id,spotify_id) DO UPDATE SET item=excluded.item,at=excluded.at').run(user, item.id, JSON.stringify(item), at);
            ctx.db.query('DELETE FROM music_recents WHERE user_id=? AND spotify_id NOT IN (SELECT spotify_id FROM music_recents WHERE user_id=? ORDER BY at DESC,spotify_id LIMIT 30)').run(user, user);
          }
          ctx.db.query('INSERT INTO music_last_room VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET room=excluded.room').run(user, room);
        }).immediate();
        if (enqueue === 'replace' || enqueue === 'play') reviseRooms(client, affected);
        return { outcome: 'confirmed' as const, affected };
      }
    }
    return unknown(affected);
  } catch (error) {
    if (dispatched) return unknown(affected);
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, 'The room queue could not be checked. No command was sent.');
  } finally { affected.forEach(id => locks.delete(id)); }
}

export async function controlMusic(ctx: Ctx, raw: unknown) {
  const b = raw as { room?: unknown; action?: unknown; value?: unknown };
  const room = roomId(b?.room);
  const actions: Record<string, { service: string; data: Record<string, unknown> }> = {
    play: { service: 'media_play', data: {} }, pause: { service: 'media_pause', data: {} },
    next: { service: 'media_next_track', data: {} }, back: { service: 'media_previous_track', data: {} },
    seek: { service: 'media_seek', data: { seek_position: b.value } }, volume: { service: 'volume_set', data: { volume_level: b.value } },
    mute: { service: 'volume_mute', data: { is_volume_muted: b.value } }, shuffle: { service: 'shuffle_set', data: { shuffle: b.value } }, repeat: { service: 'repeat_set', data: { repeat: b.value } },
  };
  if (typeof b.action !== 'string' || !Object.hasOwn(actions, b.action)
    || ['seek', 'volume'].includes(b.action) && (typeof b.value !== 'number' || !Number.isFinite(b.value) || b.value < 0 || b.value > (b.action === 'volume' ? 1 : 86400))
    || ['mute', 'shuffle'].includes(b.action) && typeof b.value !== 'boolean'
    || b.action === 'repeat' && (typeof b.value !== 'string' || !['off', 'all', 'one'].includes(b.value))) throw badRequest('That player control is not available.');
  const client = await sharedHomeAssistant(); if (!client) throw new HttpError(503, 'The house connection is not available. Ask a parent to check it.');
  const signal = AbortSignal.any([ctx.req.signal, AbortSignal.timeout(8000)]);
  if (!await client.observeEntities([room], signal)) throw new HttpError(503, 'That room could not be checked. Try again in a moment.');
  const before = roomState(client, room, (await pairedMusicPlayers(client)).get(room) ?? null);
  if (!before.playable) throw badRequest(before.reason!);
  if (before.state === 'TV audio' && b.action === 'play') throw new HttpError(409, 'Choose music explicitly to replace TV sound.');
  const affected = before.members;
  if (affected.some(id => !Object.hasOwn(ROOM_NAMES, id))) throw badRequest('This group contains another speaker. Separate it in the house first.');
  const locks = busy.get(client) ?? new Set<string>(); busy.set(client, locks);
  if (affected.some(id => locks.has(id))) throw new HttpError(409, 'A command in these rooms is still being checked.');
  affected.forEach(id => locks.add(id));
  const refused = client.reserveCommands(actorRef(ctx.actor), affected);
  if (refused) { affected.forEach(id => locks.delete(id)); return refused; }
  try {
    const command = actions[b.action];
    await client.musicService(room, 'media_player', command.service, command.data, signal);
    for (let n = 0; n < 6; n++) {
      if (n) await new Promise(resolve => setTimeout(resolve, 400));
      if (!await client.observeEntities([room], signal)) continue;
      const after = roomState(client, room); const a = client.getState(room)!.attributes;
      const confirmed = b.action === 'play' ? after.state === 'Playing' : b.action === 'pause' ? after.state === 'Paused'
        : b.action === 'next' || b.action === 'back' ? !!after.title && after.title !== before.title
        : b.action === 'seek' ? Math.abs(after.position - Number(b.value)) <= 3
        : b.action === 'volume' ? Math.abs(after.volume - Number(b.value)) < .011
        : b.action === 'mute' ? after.muted === b.value
        : b.action === 'shuffle' ? a.shuffle === b.value : a.repeat === b.value;
      if (confirmed) return { outcome: 'confirmed' as const, affected };
    }
    return unknown(affected);
  } catch { return unknown(affected); } finally { affected.forEach(id => locks.delete(id)); }
}

/** `user` as in `playMusic`: `null` is the kitchen wall. */
export async function groupMusic(ctx: Ctx, user: string | null, raw: unknown) {
  const b = raw as { room?: unknown; rooms?: unknown; ungroup?: unknown; confirmation?: unknown };
  const room = roomId(b?.room);
  if (b.ungroup !== undefined && typeof b.ungroup !== 'boolean') throw badRequest('Choose Group or Ungroup.');
  const selected = b.ungroup ? [room] : b.rooms;
  if (!Array.isArray(selected) || !selected.length || selected.length > 8 || !selected.includes(room) || new Set(selected).size !== selected.length) throw badRequest('Choose the rooms to group.');
  selected.forEach(roomId);
  const client = await sharedHomeAssistant(); if (!client) throw new HttpError(503, 'The house connection is not available. Ask a parent to check it.');
  const signal = AbortSignal.any([ctx.req.signal, AbortSignal.timeout(8000)]);
  if (!await client.observeMusicRooms(signal)) throw new HttpError(503, 'Room state could not be checked. Try again in a moment.');
  const players = await pairedMusicPlayers(client);
  const affected = groupRooms(client, players, selected as string[], user);
  if (affected.some(id => !Object.hasOwn(ROOM_NAMES, id))) throw badRequest('This group contains another speaker. Separate it in the house first.');
  if (affected.some(id => !roomState(client, id, players.get(id) ?? null).playable)) throw badRequest("Can't reach a selected room. Check it's plugged in, or choose another room. Ask a parent if it still needs setting up.");
  const locks = busy.get(client) ?? new Set<string>(); busy.set(client, locks);
  if (affected.some(id => locks.has(id))) throw new HttpError(409, 'A command in these rooms is still being checked.');
  affected.forEach(id => locks.add(id));
  let dispatched = false;
  try {
    const queues = new Map(await Promise.all(affected.map(async id => [id, await readQueue(client, id, signal)] as const)));
    const snapshot = ownershipSnapshot(ctx.db, client, affected, queues);
    const intent = JSON.stringify({ room, selected, ungroup: b.ungroup === true });
    const others = b.ungroup ? [] : affected.flatMap(id => {
      const r = roomState(client, id); const person = snapshot.find(s => s.room === id)!.owner;
      return r.state === 'TV audio' || r.state === 'Playing' && person !== user ? [{ room: r.name, name: person ? getUser(ctx.db, person)!.name : 'someone', title: r.title, tv: r.state === 'TV audio' }] : [];
    });
    const confirmation = confirmationNeeded(b.confirmation, user, intent, snapshot, !!others.length);
    if (confirmation) {
      return { outcome: 'takeover' as const, confirmation, question: { people: others, rooms: affected.map(id => ROOM_NAMES[id]), grouped_message: `These rooms switch together: ${affected.map(id => ROOM_NAMES[id]).join(', ')}.` } };
    }
    const refused = client.reserveCommands(actorRef(ctx.actor), affected); if (refused) return refused;
    ctx.db.query(`DELETE FROM music_play_records WHERE room IN (${affected.map(() => '?').join(',')})`).run(...affected);
    reviseRooms(client, affected);
    dispatched = true;
    if (b.ungroup) { for (const id of affected) await client.sonosService(id, 'unjoin', {}, signal); }
    else await client.sonosService(room, 'join', { group_members: affected.filter(id => id !== room) }, signal);
    for (let n = 0; n < 6; n++) {
      if (n) await new Promise(resolve => setTimeout(resolve, 400));
      if (!await client.observeEntities(affected, signal)) continue;
      if (affected.every(id => JSON.stringify([...roomState(client, id).members].sort()) === JSON.stringify(b.ungroup ? [id] : [...affected].sort()))) return { outcome: 'confirmed' as const, affected };
    }
    return unknown(affected);
  } catch (error) { if (dispatched) return unknown(affected); if (error instanceof HttpError) throw error; throw new HttpError(503, 'The room queue could not be checked. No command was sent.'); }
  finally { affected.forEach(id => locks.delete(id)); }
}
