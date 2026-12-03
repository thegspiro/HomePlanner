/**
 * The people row (run ISA wall-kit F1, ISC-17; approved
 * mockup beats-2-week.html, its `.ppl`): lane C's file. All, then each family
 * member in family order, each a face in a gold ring over their name. A tap
 * on a face shows that person's week and the whole family's events; a tap on
 * All, or on the chosen face again, shows everyone (filter.ts `chooseFace`).
 *
 * The chosen face is told three ways, never by colour alone: a tick on its
 * ring, its name underlined, and the bar's own words ("Beatrix + family"). Each
 * button is 70 by 104 px; a face is the person mark (PersonMark.tsx), so a
 * chosen photo shows and a person with none shows their letter.
 */
import type { ReactNode } from 'react';
import type { WallPerson } from '../../api.ts';
import { FamilyRing } from './FaceRing.tsx';
import { PersonMark } from './PersonMark.tsx';
import { chooseFace } from './filter.ts';
import './people-row.css';

export type PeopleRowProps = {
  people: readonly WallPerson[];
  /** The person whose week shows, or null for everyone. */
  chosen: string | null;
  onChoose: (person: string | null) => void;
};

function Tick() {
  return (
    <svg className="wall-ppl-tick" viewBox="0 0 26 26" aria-hidden="true" focusable="false">
      <circle cx="13" cy="13" r="11.5" />
      <path d="M7.5 13.5l3.6 3.6 7.4-7.6" />
    </svg>
  );
}

export function PeopleRow({ people, chosen, onChoose }: PeopleRowProps) {
  if (people.length === 0) return null;
  const button = (id: string | null, name: string, ring: ReactNode) => {
    const on = id === chosen;
    return (
      <button
        key={id ?? 'all'}
        type="button"
        className={`wall-ppl-btn${on ? ' is-on' : ''}`}
        data-wall-person={id ?? 'all'}
        aria-pressed={on}
        aria-label={id === null ? `Everyone${on ? ', showing' : ''}` : `${name}'s week${on ? ', showing' : ''}`}
        onClick={() => onChoose(chooseFace(chosen, id))}
      >
        <span className="wall-ppl-face">{ring}{on ? <Tick /> : null}</span>
        <span className="wall-ppl-name">{name}</span>
      </button>
    );
  };
  return (
    <nav className="wall-ppl" aria-label="Whose week" data-wall-people="">
      {button(null, 'All', <FamilyRing size="event" />)}
      {people.map((person) => button(person.id, person.name, <PersonMark shape="event" id={person.id} size="event" />))}
    </nav>
  );
}
