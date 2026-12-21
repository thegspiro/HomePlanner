/**
 * The faces on one event (run ISA wall-kit F1, ISC-12 to
 * ISC-16, ISC-103): lane C's file, in each Today row's people place
 * (home/places.ts, WALL_PLACES.people, 120 by 54, 48 tall on a struck row).
 * The family members named in the title, in the title's order, overlapped as
 * the approved mockup draws them, or the whole family's mark when it names
 * none. A work event wears its person's face first (ISC-16). Each ring is the
 * person mark's (PersonMark.tsx), so a chosen face is drawn as its picture.
 *
 * The place holds three rings: one or two at 54 px, three at 48 px. A title
 * naming four or more shows the first two and a ring that counts the rest.
 */
import type { WallPerson } from '../../api.ts';
import { useWallPeople } from './faces.tsx';
import { FamilyRing, MoreRing, type FaceRingSize } from './FaceRing.tsx';
import { PersonMark } from './PersonMark.tsx';
import { eventFaces } from './match.ts';

export const READY: boolean = true;

/**
 * `past` is a struck-through row, drawn in the smaller ring. `work` is the
 * person whose work calendar the event came from (`workOf` in match.ts), or
 * null for a family event; `owners` the people whose own calendar it came from
 * (`ownersOf`).
 */
export type EventPeopleProps = { title: string; past: boolean; work?: string | null; owners?: readonly string[] };

/** The most rings the place holds. */
export const MOST_RINGS = 3;

/** Who an event's rings show, and at what size: the pure half of EventPeople, for its fit claim. */
export function eventRings(title: string, past: boolean, people: readonly WallPerson[], work: string | null = null, owners: readonly string[] = []): {
  size: FaceRingSize;
  family: boolean;
  shown: WallPerson[];
  more: number;
  named: WallPerson[];
} {
  const faces = eventFaces(title, people, work, owners);
  const named = faces.kind === 'family' ? [] : faces.ids
    .map((id) => people.find((person) => person.id === id))
    .filter((person): person is WallPerson => !!person);
  // Nobody the wall can draw (an older server sent no people): the whole family's mark, never an empty place.
  if (named.length === 0) return { size: past ? 'past' : 'event', family: true, shown: [], more: 0, named: [] };
  const crowded = named.length > MOST_RINGS;
  const shown = crowded ? named.slice(0, MOST_RINGS - 1) : named;
  const size: FaceRingSize = past ? 'past' : named.length >= MOST_RINGS ? 'small' : 'event';
  return { size, family: false, shown, more: crowded ? named.length - shown.length : 0, named };
}

function inWords(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function EventPeople({ title, past, work = null, owners = [] }: EventPeopleProps) {
  const people = useWallPeople();
  const rings = eventRings(title, past, people, work, owners);
  if (rings.family) {
    return <span className="wall-faces" data-event-faces="family"><FamilyRing size={rings.size} /></span>;
  }
  return (
    <span className="wall-faces" data-event-faces={rings.named.map((person) => person.id).join(' ')} aria-label={inWords(rings.named.map((person) => person.name))}>
      {rings.shown.map((person) => <PersonMark key={person.id} shape="event" id={person.id} size={rings.size} />)}
      {rings.more ? <MoreRing count={rings.more} size={rings.size} /> : null}
    </span>
  );
}
