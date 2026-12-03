/**
 * "Put a face on it": a chip for each family member over the Add page's
 * keyboard (run ISA wall-kit F1 ISC-12, F7 ISC-61; approved
 * mockup beats-5-add-event ?state=title). Lane H's file.
 *
 * Each chip is that person in a gold ring, drawn by the person mark (their
 * chosen face, or their letter), and their name. A tap writes the name into
 * the title (face-chips.ts), so the event wears that face. A chip whose person
 * the title already names says "in it" and wears a heavier ring: told in a
 * word and a line, never by colour alone. Touch only; every chip is HTML.
 */
import { useLayoutEffect, useRef } from 'react';
import { useWallPeople, useWallPerson } from '../../people/faces.tsx';
import { FaceRing } from '../../people/FaceRing.tsx';
import { PersonMark } from '../../people/PersonMark.tsx';
import { chipPeople, namedInTitle, withPerson, type ChipPerson } from './face-chips.ts';

/** The ring of one chip: the person mark when the panel names them, else their letter in a ring. */
function ChipRing({ person }: { person: ChipPerson }) {
  const known = useWallPerson(person.id);
  return known ? <PersonMark shape="event" id={person.id} size="small" /> : <FaceRing person={person} size="small" />;
}

export function FaceChips({ title, family, max, onChange }: {
  title: string;
  /** The Add page's own list of the family, in the house's order. */
  family: readonly { id: string; name: string }[];
  max: number;
  onChange: (title: string) => void;
}) {
  const people = chipPeople(family, useWallPeople());
  const named = namedInTitle(title, people);
  const row = useRef<HTMLDivElement>(null);
  // A row too wide for the stage (every chip "in it", long names) drops its label and closes up, measured after
  // layout, so no chip is ever cut off at the edge.
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    const fit = () => {
      element.removeAttribute('data-tight');
      if (element.scrollWidth > element.clientWidth + 1) element.setAttribute('data-tight', 'true');
    };
    fit();
    let live = true;
    void document.fonts?.ready.then(() => { if (live) fit(); });
    return () => { live = false; };
  }, [title, people.length]);
  if (people.length === 0) return null;
  return (
    <div ref={row} className="wall-add-chips" role="group" aria-label="Put a face on it">
      <span className="wall-kit-ask">Put a face on it</span>
      {people.map((person) => {
        const on = named.includes(person.id);
        return (
          <button type="button" key={person.id} className="wall-add-chip" aria-pressed={on} data-in={on ? 'true' : undefined}
            onClick={() => { const next = withPerson(title, person, people, max); if (next !== title) onChange(next); }}>
            <ChipRing person={person} />
            <span>{person.name}</span>
            {on ? <em>in it</em> : null}
          </button>
        );
      })}
    </div>
  );
}
