import type { DB } from '../../db.ts';
import { badRequest } from '../../lib/http.ts';
import { hasLineBreak } from '../../lib/text.ts';
import { musicArtwork, musicIdType } from '../../lib/music-identity.ts';

export const DEFAULT_MA_ENTRY = 'ma_default_entry';
export const DEFAULT_MA_PROVIDER = 'spotify--default';

export const DEFAULT_ROOM_NAMES: Readonly<Record<string, string>> = {
  'media_player.starter_kitchen': 'Kitchen',
  'media_player.starter_dining_room': 'Dining Room',
  'media_player.starter_living_room': 'Living Room',
  'media_player.starter_study': 'Study',
  'media_player.starter_playroom': 'Playroom',
  'media_player.starter_primary_bedroom': 'Primary Bedroom',
  'media_player.starter_kids_room_1': 'Kids Room 1',
  'media_player.starter_kids_room_2': 'Kids Room 2',
};

function defaultLabelForEntity(entityId: string): string {
  const slug = entityId.replace(/^media_player\.(?:starter_)?/, '');
  return slug
    .split('_')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ') || entityId;
}

export function resolveRoomNames(raw = process.env.BURROW_MUSIC_SPEAKERS): Record<string, string> {
  const trimmed = raw?.trim();
  if (trimmed) {
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          const entries = parsed
            .filter((item): item is string => typeof item === 'string' && /^media_player\.[a-z0-9_]+$/.test(item.trim()))
            .map((item) => {
              const id = item.trim();
              return [id, DEFAULT_ROOM_NAMES[id] ?? defaultLabelForEntity(id)] as [string, string];
            });
          if (entries.length > 0) return Object.fromEntries(entries);
        } else if (parsed && typeof parsed === 'object') {
          const entries = Object.entries(parsed as Record<string, unknown>).filter(
            ([k, v]) => /^media_player\.[a-z0-9_]+$/.test(k) && typeof v === 'string' && v.trim().length > 0,
          ) as [string, string][];
          if (entries.length > 0) {
            return Object.fromEntries(entries.map(([k, v]) => [k, v.trim()]));
          }
        }
      } catch {
        // Fall through
      }
    } else {
      const entries: [string, string][] = [];
      for (const token of trimmed.split(',')) {
        const part = token.trim();
        if (!part) continue;
        const [rawId, rawLabel] = part.split('=').map((s) => s.trim());
        if (rawId && /^media_player\.[a-z0-9_]+$/.test(rawId)) {
          entries.push([rawId, rawLabel || DEFAULT_ROOM_NAMES[rawId] || defaultLabelForEntity(rawId)]);
        }
      }
      if (entries.length > 0) return Object.fromEntries(entries);
    }
  }
  return { ...DEFAULT_ROOM_NAMES };
}

export const ROOM_NAMES: Record<string, string> = new Proxy({} as Record<string, string>, {
  get(_target, prop) {
    const active = resolveRoomNames();
    return Reflect.get(active, prop, active);
  },
  has(_target, prop) {
    return typeof prop === 'string' && Object.hasOwn(resolveRoomNames(), prop);
  },
  ownKeys() {
    return Reflect.ownKeys(resolveRoomNames());
  },
  getOwnPropertyDescriptor(_target, prop) {
    return Object.getOwnPropertyDescriptor(resolveRoomNames(), prop);
  },
});
export type MusicItem = { id: string; type: 'track' | 'album' | 'artist' | 'playlist'; title: string; subtitle: string; art: string | null };
export function musicItem(value: unknown): MusicItem {
  const item = value as MusicItem;
  if (!item || !musicIdType(item.id)
    || item.type !== musicIdType(item.id) || typeof item.title !== 'string' || !item.title.trim() || item.title.length > 200
    || typeof item.subtitle !== 'string' || item.subtitle.length > 200 || hasLineBreak(item.title) || hasLineBreak(item.subtitle)
    || !(item.art === null || musicArtwork(item.art))) throw badRequest('Choose a Spotify song, album, artist or playlist.');
  return { id: item.id, type: item.type, title: item.title, subtitle: item.subtitle, art: item.art };
}
export function roomId(value: unknown): string {
  if (typeof value !== 'string' || !Object.hasOwn(ROOM_NAMES, value)) throw badRequest('Choose a room in the house.');
  return value;
}
export function personalItems(db: DB, table: 'music_hearts' | 'music_recents', user: string): MusicItem[] {
  return db.query<{ item: string }, [string]>(`SELECT item FROM ${table} WHERE user_id=? ORDER BY at DESC, spotify_id`).all(user).map(row => JSON.parse(row.item));
}
export function targetRoom(db: DB, user: string): string | null {
  return db.query<{ room: string }, [string]>('SELECT room FROM music_last_room WHERE user_id=?').get(user)?.room
    ?? db.query<{ room: string }, [string]>('SELECT room FROM music_home_speakers WHERE user_id=?').get(user)?.room ?? null;
}
export const migrations = [{ name: 'music', sql: `
  CREATE TABLE music_hearts (user_id TEXT NOT NULL REFERENCES users(id), spotify_id TEXT NOT NULL, item TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(user_id,spotify_id));
  CREATE TABLE music_home_speakers (user_id TEXT PRIMARY KEY REFERENCES users(id), room TEXT NOT NULL);
  CREATE TABLE music_recents (user_id TEXT NOT NULL REFERENCES users(id), spotify_id TEXT NOT NULL, item TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(user_id,spotify_id));
  CREATE TABLE music_last_room (user_id TEXT PRIMARY KEY REFERENCES users(id), room TEXT NOT NULL);
  CREATE TABLE music_play_records (room TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), queue_count INTEGER NOT NULL, queue_index INTEGER NOT NULL, members TEXT NOT NULL);
` }, { name: 'music-queue-anchors', sql: `
  ALTER TABLE music_play_records ADD COLUMN current_item_id TEXT;
  ALTER TABLE music_play_records ADD COLUMN next_item_id TEXT;
` }];
