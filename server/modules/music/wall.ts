import type { Actor } from '../../auth.ts';
import { audit } from '../../audit.ts';
import type { DB } from '../../db.ts';
import { DEMO_MUSIC_PLAYLISTS, isMusicDemo, sharedMusicHomeAssistant as sharedHomeAssistant } from '../../demo/index.ts';
import { badRequest, json, notFound } from '../../lib/http.ts';
import { inNets, wallNets } from '../../lib/nets.ts';
import type { Ctx, PanelApiCtx } from '../../module.ts';
import { controlMusic, groupMusic, playMusic } from './commands.ts';
import { pairedMusicPlayers, roomState } from './state.ts';
import { ROOM_NAMES, roomId, type MusicItem } from './store.ts';

/**
 * MUSIC ON THE KITCHEN WALL (run ISA burrow-wall-command-center F5, pass 2).
 *
 * Login-free routes under `/api/panel/m/music/`, the same LAN-only door as
 * every wall route (`server/app.ts` refuses a panel request through the
 * tunnel). They are a face of the Music page's own commands, never a second
 * path to the speakers: play, control and group run `commands.ts` with the
 * wall as `null`, which owns nothing and asks before replacing a family
 * member's music (ISC-215).
 *
 * The wall plays only what someone in the family has hearted, as a playlist
 * or an album (Alex, 2026-11-24: "Everyone's hearts"; ISC-64, ISC-216), so no
 * request from the wall can name an announcement, a dinner call or any other
 * media (ISC-68). Volume has no ceiling below the phone's (Alex: "No limits").
 */

const WALL_ACTOR = {
  kind: 'agent',
  id: 'panel',
  name: 'Kitchen panel',
  scopes: [],
} as const satisfies Actor;

/** The room the wall hangs in: a list tapped with no room chosen plays here (ISC-214). */
export const WALL_HOME_ROOM = 'media_player.starter_kitchen';

export function wallHomeRoom(): string {
  const ids = Object.keys(ROOM_NAMES);
  return ids.includes(WALL_HOME_ROOM) ? WALL_HOME_ROOM : (ids[0] ?? WALL_HOME_ROOM);
}

export type WallList = Pick<MusicItem, 'id' | 'type' | 'title' | 'subtitle'>;

export type WallRoom = {
  id: string;
  name: string;
  state: 'Offline' | 'TV audio' | 'Playing' | 'Paused' | 'Idle';
  playable: boolean;
  reason: string | null;
  title: string;
  artist: string;
  volume: number;
  members: string[];
  group_names: string[];
};

/** Every playlist and album a family member has hearted, newest heart first, each once. */
export function wallLists(db: DB): WallList[] {
  // guests: returns no other person's name: reads only the family's hearted lists (guests left out by role), and no name or person id leaves it
  const rows = db.query<{ spotify_id: string; item: string }, []>(
    `SELECT h.spotify_id, h.item FROM music_hearts h JOIN users u ON u.id = h.user_id
     WHERE u.disabled_at IS NULL AND u.role IN ('member','admin')
     ORDER BY h.at DESC, h.spotify_id`,
  ).all();
  const seen = new Set<string>();
  const lists: WallList[] = [];
  for (const row of rows) {
    if (seen.has(row.spotify_id)) continue;
    let item: MusicItem;
    try { item = JSON.parse(row.item) as MusicItem; } catch { continue; }
    if (item.type !== 'playlist' && item.type !== 'album') continue;
    seen.add(row.spotify_id);
    lists.push({ id: item.id, type: item.type, title: item.title, subtitle: item.subtitle });
  }
  if (lists.length === 0 && isMusicDemo()) {
    return DEMO_MUSIC_PLAYLISTS.map((p) => ({
      id: p.id,
      type: p.type as 'playlist' | 'album',
      title: p.title,
      subtitle: p.subtitle,
    }));
  }
  return lists;
}

async function wallRooms(): Promise<{ connected: boolean; rooms: WallRoom[] }> {
  const client = await sharedHomeAssistant();
  if (!client) return { connected: false, rooms: [] };
  let players = new Map<string, string>();
  try { players = await pairedMusicPlayers(client); } catch { /* every room then reads not set up */ }
  const rooms = Object.keys(ROOM_NAMES).map((id): WallRoom => {
    const r = roomState(client, id, players.get(id) ?? null);
    return {
      id: r.id, name: r.name, state: r.state as WallRoom['state'], playable: r.playable, reason: r.reason,
      title: r.title, artist: r.artist, volume: r.volume, members: r.members, group_names: r.group_names,
    };
  });
  return { connected: client.getSync().fresh, rooms };
}

/** The wall's own Ctx for the music commands: the panel actor, no person. */
function wallCtx(ctx: PanelApiCtx): Ctx {
  return { db: ctx.db, actor: WALL_ACTOR, req: ctx.req, url: new URL(ctx.req.url), ip: ctx.ip, params: {}, body: ctx.body };
}

function outcomeOf(result: object): string {
  return 'outcome' in result ? String(result.outcome) : 'reason' in result ? String(result.reason) : 'unknown';
}

/** The rooms a wall play or group goes to: the chosen ones the house can reach, never an unavailable one (ISC-66). */
async function reachable(chosen: string[]): Promise<string[]> {
  const { rooms } = await wallRooms();
  return chosen.filter((id) => rooms.find((r) => r.id === id)?.playable);
}

function chosenRooms(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 8) throw badRequest('Choose the rooms to play in.');
  const ids = raw.map(roomId);
  if (new Set(ids).size !== ids.length) throw badRequest('Choose the rooms to play in.');
  return ids;
}

export async function musicPanelApi(ctx: PanelApiCtx): Promise<Response | null> {
  if (ctx.method === 'GET' && ctx.subPath === '/state') {
    return json({ ...await wallRooms(), lists: wallLists(ctx.db), home: wallHomeRoom() });
  }

  if (ctx.method === 'POST' && ctx.subPath === '/control') {
    const nets = wallNets() ?? '127.0.0.1,::1';
    if (!inNets(ctx.ip || '127.0.0.1', nets)) throw notFound();
    const body = await ctx.body<{ room?: unknown; action?: unknown; value?: unknown }>();
    if (typeof body?.action !== 'string' || !['play', 'pause', 'next', 'back', 'volume'].includes(body.action)) {
      throw badRequest('That player control is not on the wall.');
    }
    const result = await controlMusic(wallCtx(ctx), { room: body.room, action: body.action, value: body.value });
    audit(ctx.db, WALL_ACTOR, 'music.panel.control', null, { action: body.action, outcome: outcomeOf(result) });
    return json(result);
  }

  if (ctx.method === 'POST' && ctx.subPath === '/play') {
    const nets = wallNets() ?? '127.0.0.1,::1';
    if (!inNets(ctx.ip || '127.0.0.1', nets)) throw notFound();
    const body = await ctx.body<{ id?: unknown; rooms?: unknown; confirmation?: unknown }>();
    const list = wallLists(ctx.db).find((l) => l.id === body?.id);
    if (!list) throw badRequest('Only music someone in the family has hearted plays from the wall.');
    const rooms = await reachable(body.rooms === undefined ? [wallHomeRoom()] : chosenRooms(body.rooms));
    if (!rooms.length) throw badRequest("Can't reach those rooms. Check the speakers are plugged in, or choose another room.");
    const item: MusicItem = { ...list, art: null };
    const result = await playMusic(wallCtx(ctx), null, { room: rooms[0], rooms, item, enqueue: 'replace', confirmation: body.confirmation });
    audit(ctx.db, WALL_ACTOR, 'music.panel.play', null, { rooms: rooms.length, outcome: outcomeOf(result) });
    return json(result);
  }

  if (ctx.method === 'POST' && ctx.subPath === '/group') {
    const nets = wallNets() ?? '127.0.0.1,::1';
    if (!inNets(ctx.ip || '127.0.0.1', nets)) throw notFound();
    const body = await ctx.body<{ room?: unknown; rooms?: unknown; confirmation?: unknown }>();
    const room = roomId(body?.room);
    const rooms = await reachable([...new Set([room, ...chosenRooms(body.rooms)])]);
    if (!rooms.includes(room)) throw badRequest("Can't reach that room. Check it's plugged in.");
    const result = await groupMusic(wallCtx(ctx), null, { room, rooms, confirmation: body.confirmation });
    audit(ctx.db, WALL_ACTOR, 'music.panel.group', null, { rooms: rooms.length, outcome: outcomeOf(result) });
    return json(result);
  }

  return null;
}
