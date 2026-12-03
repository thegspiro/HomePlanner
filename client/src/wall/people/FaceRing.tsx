/**
 * One family member in a gold ring (run ISA wall-kit F1,
 * ISC-10; approved mockups beats-1-home and beats-9-parents): their chosen face,
 * or their letter when none is chosen. And the whole family's mark, for an
 * event that names no one (ISC-14).
 *
 * The face's picture is drawn by the person mark (PersonMark.tsx), the one wall
 * file test/wall-memories.test.tsx admits for a family member's face, and is
 * handed in here as `picture`. With no picture (no face chosen, or the face
 * would not load) the ring holds the letter. The whole family's mark is the
 * kit's own root picture `family`, drawn by KitPicture; when the kit holds no
 * such picture the ring is drawn with nothing in it, never a glyph.
 *
 * Every ring is HTML, a picture only: the control around it, if any, is
 * someone else's.
 */
import type { ReactNode } from 'react';
import type { WallPerson } from '../../api.ts';
import { KitPicture } from '../kit/KitPicture.tsx';
import './people.css';

/**
 * `event` is a Today row's ring (54 px), `small` one of three on a row (48 px),
 * `past` a struck row's (48 px, a smaller letter), `avatar` a FAMILY row's (44 px).
 */
export type FaceRingSize = 'event' | 'small' | 'past' | 'avatar';

/** Each size's ring, in CSS px: people.css holds the same numbers, and the fit claim reads these. */
export const RING_PX: Readonly<Record<FaceRingSize, number>> = { event: 54, small: 48, past: 48, avatar: 44 };
/** How far each ring after the first tucks under the one before, as a share of its size. */
export const RING_TUCK = 0.28;

/** A person's letter: the first letter of the name the wall calls them. */
export function letterOf(name: string): string {
  return (Array.from(name.trim())[0] ?? '').toLocaleUpperCase('en-US');
}

/**
 * `picture` is the face the person mark drew for this person (PersonMark.tsx),
 * or null, and then the ring holds the letter.
 */
export function FaceRing({ person, size, picture = null }: { person: Pick<WallPerson, 'name'>; size: FaceRingSize; picture?: ReactNode }) {
  if (picture) {
    return (
      <span className="wall-kring" data-size={size} data-face="photo">
        <span className="wall-kring-pic" role="img" aria-label={person.name}>{picture}</span>
      </span>
    );
  }
  return (
    <span className="wall-kring" data-size={size} data-face="letter" role="img" aria-label={person.name}>
      <b aria-hidden="true">{letterOf(person.name)}</b>
    </span>
  );
}

/** The ring that counts the people a full row leaves out: "+2". */
export function MoreRing({ count, size }: { count: number; size: FaceRingSize }) {
  return (
    <span className="wall-kring wall-kring-more" data-size={size} role="img" aria-label={`and ${count} more`}>
      <b aria-hidden="true">+{count}</b>
    </span>
  );
}

/** The whole family's mark: the kit's root picture `family`, for the cream card a Today row sits on. */
export function FamilyRing({ size }: { size: FaceRingSize }) {
  return (
    <span className="wall-kring wall-kring-family" data-size={size} data-face="family" role="img" aria-label="The whole family">
      <span className="wall-kring-pic" aria-hidden="true">
        <KitPicture place="root" name="family" on="card" size={RING_PX[size]} />
      </span>
    </span>
  );
}
