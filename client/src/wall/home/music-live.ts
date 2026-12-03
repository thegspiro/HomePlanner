import type { WallMusicList, WallMusicResult, WallMusicRoom, WallMusicState } from '../../api.ts';

/**
 * The home board's Music card in pass 2 (run ISA burrow-wall-command-center
 * F5): read from the wall's own music route, every 4 s, so a change on the
 * house speakers shows within 5 (ISC-61). Pure, so it is tested on its own.
 *
 * Playing is told by the word "Playing" or "Paused", the turning record and
 * the button's own label, never by colour alone (ISC-9); a chosen room says
 * "Chosen", and an unavailable one says why in words (ISC-66).
 */

/** How often the card reads the speakers while it is on the screen. */
export const WALL_MUSIC_POLL_MS = 4_000;
/** How long to wait before the next read: reads start every 4 s, and one that answered late is followed at once. */
export function wallNextRead(startedAt: number, answeredAt: number): number {
  return Math.max(0, WALL_MUSIC_POLL_MS - (answeredAt - startedAt));
}
/** How long the card stays on a room the wall paused while another room plays. */
export const WALL_MUSIC_KEEP_PAUSED_MS = 10 * 60_000;

/** The room the card keeps first: the one it showed while that room plays, or for a while after the wall paused it. */
export function wallKeepRoom(state: WallMusicState, shown: string | null, pausedHere: { room: string; at: number } | null, now: number): string | null {
  const room = shown ? state.rooms.find((r) => r.id === shown) : undefined;
  if (!room) return null;
  if (room.state === 'Playing') return room.id;
  return room.state === 'Paused' && pausedHere?.room === room.id && now - pausedHere.at < WALL_MUSIC_KEEP_PAUSED_MS ? room.id : null;
}
/** How many hearted lists sit on the card itself; the rest are in the sheet. */
export const WALL_MUSIC_CHIPS = 2;
/** One tap of − or + on a room's volume. */
export const WALL_MUSIC_VOLUME_STEP = 0.05;
/** How many lists one page of the sheet shows: it never scrolls. */
export const WALL_MUSIC_LIST_PAGE = 7;

export type WallNowPlaying = {
  /** The speaker the controls go to: the group's first member, which leads it. */
  room: string;
  title: string;
  by: string;
  /** "Kitchen", or "Kitchen + 2 rooms" for a group. */
  rooms: string;
  state: 'playing' | 'paused';
  members: string[];
};

function loaded(room: WallMusicRoom): boolean {
  return room.state === 'Playing' || room.state === 'Paused';
}

/**
 * What the card shows. First the room it is keeping (`keep`: the room it showed,
 * while that room plays or for a while after the wall paused it), so Pause and
 * then Play act on one room even when another room is playing; then the music
 * playing (a group once, by its leader) before the music paused, the one the
 * card showed last first among the paused, then the wall's own room, then the
 * house's order. Null when nothing is loaded.
 */
export function wallNowPlaying(state: WallMusicState, shown: string | null = null, keep: string | null = null): WallNowPlaying | null {
  const byId = new Map(state.rooms.map((r) => [r.id, r]));
  // A group is shown once, by its leader; a member whose leader is not loaded here leads itself.
  const leads = (r: WallMusicRoom) => {
    const leader = byId.get(r.members[0] ?? r.id);
    return !leader || leader.id === r.id || !loaded(leader);
  };
  const leaders = state.rooms.filter((r) => loaded(r) && leads(r));
  const rank = (r: WallMusicRoom) => (r.id === keep ? -4 : r.state === 'Playing' ? 0 : r.id === shown ? 4 : 8) + (r.id === state.home ? 0 : 1);
  const lead = leaders.sort((a, b) => rank(a) - rank(b) || state.rooms.indexOf(a) - state.rooms.indexOf(b))[0];
  if (!lead) return null;
  const others = Math.max(0, lead.members.length - 1);
  const rooms = others === 0 ? lead.name : `${lead.name} + ${others} ${others === 1 ? 'room' : 'rooms'}`;
  const title = lead.title.trim();
  const status = lead.state === 'Playing' ? 'playing' : 'paused';
  return {
    room: lead.id,
    // A speaker with no title says which speaker and whether it plays, and invents no track (ISC-164).
    title: title || rooms,
    by: lead.artist.trim() || (title ? lead.name : status === 'playing' ? 'Playing' : 'Paused'),
    rooms,
    state: status,
    members: lead.members,
  };
}

/** The lists on the card itself, and how many more wait in the sheet. */
export function wallMusicChips(lists: WallMusicList[]): { chips: WallMusicList[]; more: number } {
  return { chips: lists.slice(0, WALL_MUSIC_CHIPS), more: Math.max(0, lists.length - WALL_MUSIC_CHIPS) };
}

/** One tap of − or +, kept between silent and full: the wall has no ceiling below the phone's (ISC-67). */
export function wallVolumeStep(volume: number, direction: 1 | -1): number {
  const next = Math.round((volume + direction * WALL_MUSIC_VOLUME_STEP) * 100) / 100;
  return Math.min(1, Math.max(0, next));
}

/** A volume in words: "35%". */
export function wallVolumeWords(volume: number): string {
  return `${Math.round(Math.min(1, Math.max(0, volume)) * 100)}%`;
}

/** The rooms a list goes to: the chosen ones the house can reach, or none (the server then plays in the Kitchen, ISC-214). */
export function wallPlayRooms(state: WallMusicState, chosen: readonly string[]): string[] | undefined {
  const reachable = chosen.filter((id) => state.rooms.find((r) => r.id === id)?.playable);
  return reachable.length ? reachable : undefined;
}

/** The chosen rooms after a tap on one: a room the house cannot reach is never chosen (ISC-66). */
export function wallToggleRoom(state: WallMusicState, chosen: readonly string[], id: string): string[] {
  if (chosen.includes(id)) return chosen.filter((x) => x !== id);
  return state.rooms.find((r) => r.id === id)?.playable ? [...chosen, id] : [...chosen];
}

/** The question asked before the wall replaces a family member's music (ISC-215), in words. */
export function wallTakeoverWords(result: Extract<WallMusicResult, { outcome: 'takeover' }>): string {
  const people = result.question.people;
  const whose = people.map((p) => (p.tv ? `The TV is playing in ${p.room}` : `${p.name}'s music is playing in ${p.room}`));
  const lead = whose.length ? `${whose.join('. ')}.` : 'Music is playing there.';
  return result.question.requested ? `${lead} Play ${result.question.requested} instead?` : `${lead} Move this music there?`;
}

/** What a finished command leaves on the card: nothing when it was confirmed, a plain line otherwise. */
export function wallMusicProblem(result: WallMusicResult): string {
  if ('outcome' in result) return result.outcome === 'unknown' ? result.message : '';
  return result.message ?? 'The speakers did not take that. Try again in a moment.';
}
