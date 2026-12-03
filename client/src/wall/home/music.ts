import type { MapDevice, MapPanelBlock } from '../../api.ts';

/**
 * The home board's Music card in pass 1 (run ISA burrow-wall-command-center,
 * Decisions 15:20): only what the wall's existing data supports. The house's
 * media players come in the Map block; the card shows the one playing (a
 * speaker before a screen), or a paused one, and play or pause goes through
 * the wall's existing Map media route. A player the house reports paused has
 * something paused on it whether or not it names a title, so the speaker the
 * family just paused stays on the card with Play. Nothing else is
 * offered, so no button on it does nothing. Next, back, playlists, rooms and
 * volume are F5, pass 2.
 *
 * "Nothing playing" (idle) is only ever a read of the house that found no
 * player loaded. With no Map block at all (the wall has not read the panel
 * yet, or the panel came without one) the card does not know (unknown).
 */
export type MusicView =
  | { kind: 'unknown' }
  | { kind: 'idle' }
  | {
    kind: 'player';
    entityId: string;
    title: string;
    /** The artist, or the player's own name when the house sent no artist. */
    by: string;
    /** "Kitchen", or "Kitchen + 2 rooms" for a grouped speaker. */
    rooms: string;
    state: 'playing' | 'paused';
  };

function loaded(device: MapDevice): boolean {
  return device.kind === 'media' && (device.state === 'playing' || device.state === 'paused');
}

/**
 * Playing before paused, a speaker before a screen, then the one that names
 * its track. Among paused players the one the card showed last comes first,
 * so Pause leaves the card on the speaker it paused, whatever else in the
 * house is left paused, and Play resumes that one.
 */
function rank(device: MapDevice, shown: string | null): number {
  const paused = device.entity_id === shown ? 4 : 8;
  return (device.state === 'playing' ? 0 : paused) + (device.extra?.speaker ? 0 : 2) + (device.extra?.title?.trim() ? 0 : 1);
}

/** `shown`: the player the card showed last, or null. */
export function musicCard(map: MapPanelBlock | null | undefined, shown: string | null = null): MusicView {
  if (!map) return { kind: 'unknown' };
  const players = map.devices.filter(loaded).sort((a, b) => rank(a, shown) - rank(b, shown));
  const player = players[0];
  if (!player) return { kind: 'idle' };
  const others = Math.max(0, (player.extra?.group_members?.length ?? 1) - 1);
  const rooms = others === 0 ? player.display_name : `${player.display_name} + ${others} ${others === 1 ? 'room' : 'rooms'}`;
  const title = player.extra?.title?.trim() ?? '';
  const state = player.state === 'playing' ? 'playing' : 'paused';
  return {
    kind: 'player',
    entityId: player.entity_id,
    // A speaker with no title says which speaker and whether it plays, and invents no track.
    title: title || rooms,
    by: player.extra?.artist?.trim() || (title ? player.display_name : state === 'playing' ? 'Playing' : 'Paused'),
    rooms,
    state,
  };
}
