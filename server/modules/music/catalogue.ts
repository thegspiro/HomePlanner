import { sharedMusicHomeAssistant as sharedHomeAssistant } from '../../demo/index.ts';
import type { HomeAssistantClient } from '../../ha.ts';
import { badRequest, HttpError, tooMany } from '../../lib/http.ts';
import { normalizeLine } from '../../lib/text.ts';
import { DEFAULT_MA_ENTRY, DEFAULT_MA_PROVIDER, musicItem, type MusicItem } from './store.ts';
import { musicArtwork, musicIdType, normalizeMusicId } from '../../lib/music-identity.ts';

type RawItem = { uri?: string; media_type?: string; name?: string; image?: string | null; artists?: { name?: string; uri?: string }[]; album?: { name?: string; uri?: string }; provider_mappings?: { provider_domain?: string; provider_instance?: string; item_id?: string }[] };
// The captured get_library response has no generated/provider flag. Match only
// these exact MA built-in names, not family titles containing "mix" or "random".
const generatedPlaylists = new Set(['500 Random tracks (from library)', 'All favorited tracks', 'Infinite Mix (favorites)', 'Infinite Mix (library)', 'Random Album (from library)', 'Random Artist (from library)', 'Recently added tracks', 'Recently played tracks']);
const times = new Map<string, number[]>();
const config = () => ({ entry: process.env.BURROW_MUSIC_ASSISTANT_ENTRY ?? DEFAULT_MA_ENTRY, provider: process.env.BURROW_MUSIC_ASSISTANT_PROVIDER ?? DEFAULT_MA_PROVIDER });
function normalize(raw: RawItem): MusicItem | null {
  const type = raw?.media_type; if (!['track', 'artist', 'album', 'playlist'].includes(type ?? '')) return null;
  const provider = config().provider;
  const mapping = raw.provider_mappings?.find(m => m.provider_domain === 'spotify' && m.provider_instance === provider && /^[A-Za-z0-9]{22}$/.test(m.item_id ?? ''));
  const id = normalizeMusicId(raw.uri, provider) ?? (mapping ? `spotify:${type}:${mapping.item_id}` : null);
  if (!id || musicIdType(id) !== type || !raw.name) return null;
  const art = musicArtwork(raw.image);
  return musicItem({ id, type, title: normalizeLine(raw.name).slice(0, 200), subtitle: normalizeLine(raw.artists?.map(a => a.name ?? '').join(', ') ?? '').slice(0, 200), art });
}
export type Sections = { songs: MusicItem[]; artists: MusicItem[]; albums: MusicItem[]; playlists: MusicItem[] };
const empty = (): Sections => ({ songs: [], artists: [], albums: [], playlists: [] });
export async function searchCatalogue(user: string, query: string, signal?: AbortSignal) {
  if (!query.trim() || query.length > 120 || /[\x00-\x1f]/.test(query)) throw badRequest('Type a song or artist name on one line, using at most 120 letters.');
  const recent = (times.get(user) ?? []).filter(t => t > Date.now() - 10000);
  if (recent.length >= 12) throw tooMany('Give the music library a moment.');
  if (times.size >= 128 && !times.has(user)) times.delete(times.keys().next().value!);
  times.set(user, [...recent, Date.now()]);
  const client = await sharedHomeAssistant(); if (!client) return { sections: empty(), message: 'The music library is not connected yet.', raw: [] as RawItem[] };
  try {
    const response = await client.musicCatalogue('search', { config_entry_id: config().entry, name: query.trim(), media_type: ['track', 'artist', 'album', 'playlist'], limit: 8, library_only: false }, signal) as { service_response?: Record<string, RawItem[]> };
    const r = response.service_response;
    if (!r || !['tracks', 'artists', 'albums', 'playlists'].every(key => Array.isArray(r[key]) && r[key].length <= 100)) throw new Error('Malformed catalogue');
    const section = (key: string) => r[key].map(normalize).filter((i): i is MusicItem => !!i);
    return { sections: { songs: section('tracks'), artists: section('artists'), albums: section('albums'), playlists: section('playlists') }, message: null, raw: r.tracks };
  } catch { throw new HttpError(503, 'The music library is unavailable. Try again in a moment.'); }
}
/** A one-item, read-only library read through the Music screen's own entry: resolves when Music Assistant answers. */
export async function musicLibraryAnswers(client: Pick<HomeAssistantClient, 'musicCatalogue'>, signal?: AbortSignal): Promise<void> {
  const response = await client.musicCatalogue('get_library', { config_entry_id: config().entry, media_type: 'playlist', limit: 1, offset: 0, order_by: 'name' }, signal) as { service_response?: { items?: unknown } };
  if (!Array.isArray(response.service_response?.items)) throw new Error('Malformed library answer');
}
export async function savedPlaylists(signal?: AbortSignal) {
  const client = await sharedHomeAssistant(); if (!client) return { playlists: [] as MusicItem[], message: 'The music library is not connected yet.' };
  try {
    const response = await client.musicCatalogue('get_library', { config_entry_id: config().entry, media_type: 'playlist', limit: 100, offset: 0, order_by: 'name' }, signal) as { service_response?: { items?: RawItem[] } };
    if (!Array.isArray(response.service_response?.items)) throw new Error('Malformed playlists');
    return { playlists: response.service_response.items.filter(raw => !generatedPlaylists.has(raw.name ?? '')).map(normalize).filter((i): i is MusicItem => !!i && i.type === 'playlist'), message: null };
  } catch { return { playlists: [] as MusicItem[], message: 'The saved Spotify playlists could not be loaded.' }; }
}
export async function collectionTracks(user: string, id: string, title: string, signal?: AbortSignal) {
  if (!/^spotify:(album|artist):[A-Za-z0-9]{22}$/.test(id)) throw badRequest('Choose an album or artist.');
  const found = await searchCatalogue(user, title, signal);
  const provider = config().provider;
  const tracks = found.raw.filter(raw => id.startsWith('spotify:album:') ? normalizeMusicId(raw.album?.uri, provider) === id : raw.artists?.some(a => normalizeMusicId(a.uri, provider) === id)).map(normalize).filter((i): i is MusicItem => !!i);
  return { tracks, message: tracks.length ? 'Songs found in Spotify search. Play or shuffle above starts the full collection.' : 'Play or shuffle above starts this collection.' };
}
