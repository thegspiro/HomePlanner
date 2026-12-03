/**
 * "Put a face on it" on the Add page's What step (run ISA
 * wall-kit F1 ISC-12, F7 ISC-61; approved mockup
 * beats-5-add-event ?state=title, its row of name chips over the keyboard).
 * Pure, with no DOM, so the tests drive it.
 *
 * Each family member is a chip. A tap writes their name into the title, so
 * the event wears their face everywhere the wall reads faces from a title
 * (people/match.ts, the one reader): the chip never stores anything of its
 * own, and what the title names is what the chips show as "in it". Two names
 * in a row are joined with "and" ("Cora and Delia"), as the mockup does.
 */
import { peopleInTitle, type NamedPerson } from '../../people/match.ts';

/** One chip: the person's id, the name on the chip, and the names a title may call them. */
export type ChipPerson = { id: string; name: string; names: readonly string[] };

/** A person's first name, the name a chip writes when the panel lists none. */
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? '';

/**
 * The chips, in the house's order (the Add page's own list of who may hold a
 * PIN), with the names the wall's panel says a title may call each of them;
 * a person the panel does not name goes by their first name.
 */
export function chipPeople(
  family: readonly { id: string; name: string }[],
  panelPeople: readonly { id: string; names: readonly string[] }[],
): ChipPerson[] {
  return family.map((person) => {
    const listed = panelPeople.find((one) => one.id === person.id)?.names.filter((name) => name.trim()) ?? [];
    const names = listed.length ? listed : [firstName(person.name)].filter(Boolean);
    return { id: person.id, name: person.name, names };
  });
}

/** The ids the title names now: the chips drawn "in it". */
export function namedInTitle(title: string, people: readonly ChipPerson[]): string[] {
  return peopleInTitle(title, people as readonly NamedPerson[]);
}

/**
 * The title with this person's name written in at its end, or the same title
 * when they are already in it, they have no name to write, or it would pass
 * `max` letters. A space goes before the name when the title does not end in
 * one; "and" goes between two names in a row; a space follows, ready for the
 * next word.
 */
export function withPerson(title: string, person: ChipPerson, people: readonly ChipPerson[], max: number): string {
  const name = person.names[0]?.trim();
  if (!name || namedInTitle(title, people).includes(person.id)) return title;
  let next = title !== '' && !/\s$/.test(title) ? `${title} ` : title;
  const before = next.trimEnd();
  const endsInName = people.some((one) => one.names.some((each) => {
    const word = each.trim();
    return word !== '' && before.toLocaleLowerCase('en-US').endsWith(word.toLocaleLowerCase('en-US'))
      && !/[\p{L}\p{M}\p{N}]/u.test(before.slice(before.length - word.length - 1, before.length - word.length));
  }));
  if (endsInName) next += 'and ';
  next += `${name} `;
  return Array.from(next.trim()).length > max ? title : next;
}
