/**
 * An event's faces at a page's own size (run ISA wall-kit
 * F1, ISC-12 to ISC-16, ISC-27): lane C's file, for the Week page's blocks,
 * bars and lines and the Month page's lines and bars, where a Today row's
 * rings (EventPeople, 54 px) would not fit. It draws the faces `eventFaces`
 * (match.ts) gave the event: the people it names in the title's order, at most
 * `most` rings with the last counting the rest ("+2"), or the whole family's
 * mark when it names no one.
 *
 * With no family on the panel (an older server, or the Pensieve block
 * missing) it draws nothing at all, so a page looks as it did before faces.
 */
import type { WallPerson } from '../../api.ts';
import { useWallPeople } from './faces.tsx';
import { FamilyRing, MoreRing } from './FaceRing.tsx';
import type { EventFaces } from './match.ts';
import { PersonMark } from './PersonMark.tsx';
import './people-row.css';

/** `tiny` a Week block's or line's (30 px), `bar` a band's (40 px), `chip` a Month line's (28 px). */
export type EventRingsSize = 'tiny' | 'bar' | 'chip';

/** Each size's ring in CSS px; people-row.css holds the same numbers. */
export const EVENT_RING_PX: Readonly<Record<EventRingsSize, number>> = { tiny: 30, bar: 40, chip: 28 };

/** Who an event's rings show: the pure half, for its claims. */
export function ringsFor(faces: EventFaces, people: readonly WallPerson[], most = 2): { family: boolean; shown: WallPerson[]; more: number; named: WallPerson[] } {
  const named = faces.kind === 'family' ? [] : faces.ids
    .map((id) => people.find((person) => person.id === id))
    .filter((person): person is WallPerson => !!person);
  if (named.length === 0) return { family: true, shown: [], more: 0, named };
  const crowded = named.length > most;
  const shown = crowded ? named.slice(0, Math.max(1, most - 1)) : named;
  return { family: false, shown, more: crowded ? named.length - shown.length : 0, named };
}

export function EventRings({ faces, size, most = 2 }: { faces: EventFaces; size: EventRingsSize; most?: number }) {
  const people = useWallPeople();
  if (people.length === 0) return null;
  const rings = ringsFor(faces, people, most);
  if (rings.family) {
    return <span className="wall-erings" data-rings={size} data-event-faces="family"><FamilyRing size="small" /></span>;
  }
  return (
    <span className="wall-erings" data-rings={size} data-event-faces={rings.named.map((person) => person.id).join(' ')} role="img" aria-label={rings.named.map((person) => person.name).join(' and ')}>
      {rings.shown.map((person) => <PersonMark key={person.id} shape="event" id={person.id} size="small" />)}
      {rings.more ? <MoreRing count={rings.more} size="small" /> : null}
    </span>
  );
}
