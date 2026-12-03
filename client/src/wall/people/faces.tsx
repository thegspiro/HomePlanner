/**
 * Who has a face on the wall (run ISA wall-kit F1, ISC-10,
 * ISC-11, ISC-19): lane C's file. The shell wraps the stage in
 * `WallFacesProvider` with the Pensieve block's people; `usePersonFace` is how
 * the person mark (PersonMark.tsx) and the lane's own pieces ask for a face,
 * and `useWallPeople` is the family, in family order, with the names a title
 * may call each of them.
 *
 * With no people (an older server, or the Pensieve block missing) no one has
 * a face, every person mark is the letter it is today, and every event names
 * no one, so it wears the whole family's mark.
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { WallPerson } from '../../api.ts';

export const READY: boolean = true;

export type WallFacesProviderProps = { people: WallPerson[] | undefined; children: ReactNode };

const NO_ONE: readonly WallPerson[] = [];
const People = createContext<readonly WallPerson[]>(NO_ONE);

export function WallFacesProvider({ people, children }: WallFacesProviderProps) {
  const value = useMemo(() => (Array.isArray(people) ? people : NO_ONE), [people]);
  return <People.Provider value={value}>{children}</People.Provider>;
}

/** The family as the wall draws them, in family order; empty when the panel carries none. */
export function useWallPeople(): readonly WallPerson[] {
  return useContext(People);
}

/** One family member by id, or null. */
export function useWallPerson(userId: string): WallPerson | null {
  return useContext(People).find((person) => person.id === userId) ?? null;
}

/** The wall route of this person's chosen face, or null for their letter. */
export function usePersonFace(userId: string): string | null {
  return useWallPerson(userId)?.face ?? null;
}

/**
 * True once a parent has chosen a face for anyone on the panel. Until then the
 * home board draws no faces on Today's rows (home/places.ts, wallPlacesToday),
 * so an ordinary day keeps exactly the live card's rows.
 */
export function facesChosen(people: readonly WallPerson[] | null | undefined): boolean {
  return Array.isArray(people) && people.some((person) => !!person.face);
}
