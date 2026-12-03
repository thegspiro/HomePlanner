import type { HomeAssistantClient } from '../../ha.ts';
import {
  currentMusicHomeAssistant as currentHomeAssistant,
  sharedMusicHomeAssistant as sharedHomeAssistant,
} from '../../demo/index.ts';
import type { DB } from '../../db.ts';
import { HttpError } from '../../lib/http.ts';
import { sha256 } from '../../lib/ids.ts';
import { ROOM_NAMES, targetRoom } from './store.ts';
import { normalizeMusicId } from '../../lib/music-identity.ts';
import { normalizeLine } from '../../lib/text.ts';

export function roomState(client: HomeAssistantClient | undefined, id: string, player: string | null = client?.knownMusicPlayer(id) ?? null) {
  const s = client?.getState(id); const a = s?.attributes ?? {};
  const offline = !s || !client?.getSync().fresh || ['unavailable', 'unknown', 'off'].includes(s.state);
  const tv = typeof a.source === 'string' && /^(tv|line.in)$/i.test(a.source);
  const state = offline ? 'Offline' : tv ? 'TV audio' : s.state === 'playing' ? 'Playing' : s.state === 'paused' ? 'Paused' : 'Idle';
  const symbol = { Offline: '⊘', 'TV audio': '▣', Playing: '▥', Paused: 'Ⅱ', Idle: '○' }[state];
  const members = Array.isArray(a.group_members) && a.group_members.every(x => typeof x === 'string') && a.group_members.includes(id) ? a.group_members as string[] : [id];
  const position = typeof a.media_position === 'number' ? a.media_position : 0;
  const updated = typeof a.media_position_updated_at === 'string' ? Date.parse(a.media_position_updated_at) : NaN;
  const duration = typeof a.media_duration === 'number' ? a.media_duration : 0;
  const ma = player ? client?.getState(player)?.attributes : null;
  const currentId = ma?.media_title === a.media_title ? normalizeMusicId(ma?.media_content_id) : null;
  const item = currentId?.startsWith('spotify:track:') && typeof a.media_title === 'string' && a.media_title.trim()
    ? { id: currentId, type: 'track' as const, title: normalizeLine(a.media_title).slice(0, 200), subtitle: normalizeLine(typeof a.media_artist === 'string' ? a.media_artist : '').slice(0, 200), art: null } : null;
  return { id, name: ROOM_NAMES[id], player, state, symbol, playable: !offline && !!player,
    reason: offline ? "Not answering · check it's plugged in" : !player ? 'Not set up for music yet · ask a parent.' : null,
    title: typeof a.media_title === 'string' ? a.media_title : '', artist: typeof a.media_artist === 'string' ? a.media_artist : '',
    art: a.entity_picture ? `/api/m/music/artwork?room=${encodeURIComponent(id)}&v=${sha256(JSON.stringify([a.entity_picture, a.media_content_id, a.media_title, a.media_artist, a.media_album_name]))}` : null,
    position: Math.max(0, Math.min(duration || 86400, position + (state === 'Playing' && Number.isFinite(updated) ? Math.max(0, (Date.now() - updated) / 1000) : 0))),
    duration, volume: typeof a.volume_level === 'number' ? a.volume_level : 0, muted: a.is_volume_muted === true, shuffle: a.shuffle === true, repeat: typeof a.repeat === 'string' ? a.repeat : 'off', members,
    group_names: members.map(member => ROOM_NAMES[member] ?? 'another speaker'), item,
  };
}
export function musicWidget(db: DB, user: string) {
  const target = targetRoom(db, user);
  return { room: target ? roomState(currentHomeAssistant(), target) : null };
}
export async function roomView(db: DB, user: string) {
  const client = await sharedHomeAssistant();
  const players = client ? await pairedMusicPlayers(client) : new Map<string, string>();
  return { rooms: Object.keys(ROOM_NAMES).map(id => roomState(client, id, players.get(id) ?? null)), target: targetRoom(db, user) };
}
export async function pairedMusicPlayers(client: HomeAssistantClient): Promise<Map<string, string>> {
  try { return await client.musicPlayers(); }
  catch { throw new HttpError(503, 'The speakers could not be paired. Ask a parent to check the house connection.'); }
}
