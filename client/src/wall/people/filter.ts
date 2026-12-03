/**
 * The person filter (run ISA wall-kit F1, ISC-17, ISC-18):
 * lane C's file. A tap on a face in the people row shows that person's events
 * and the whole family's; a tap on All, or on the same face again, shows
 * everyone. It reads an event's faces (match.ts `eventFaces`) and changes
 * nothing about them.
 *
 * An event shows for a person when it wears their face, or when it names no
 * one and so wears the whole family's mark. A work event wears its person's
 * face (ISC-16), so it shows on that person's week and not on a child's.
 */
import type { EventFaces } from './match.ts';

/** Does this event show while `person`'s week is chosen (null: everyone's week)? */
export function showsFor(person: string | null, faces: EventFaces): boolean {
  if (person === null) return true;
  return faces.kind === 'family' || faces.ids.includes(person);
}

/** What a tap on a face in the people row chooses: that person, or everyone again when they are already chosen (ISC-17). */
export function chooseFace(current: string | null, tapped: string | null): string | null {
  return tapped === null || tapped === current ? null : tapped;
}
