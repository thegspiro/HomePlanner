/**
 * Whose event it is, read from its title (run ISA wall-kit
 * F1, ISC-12 to ISC-16, ISC-103). One pure function the whole wall uses: the
 * Today card's faces, the Week and Month pages, and the countdowns, which read
 * a birthday's person the same way.
 *
 * A family member is named in a title when one of the names they go by
 * (always their first name, and any nickname a parent listed) stands in it as a whole word,
 * in any case, possessive included: "Nora's piano" names Nora. A name
 * inside a longer word names no one ("Mayson's recital" is not Maya's,
 * "Leonard chicken" is not Leo's), and a name that is no family member's is
 * nobody (in "Maya and Evelyn" only Maya is named). "Mom", "Dad", "Mommy"
 * and "Daddy" never name anyone by themselves: they are everyone's (ISC-103).
 *
 * The people come back in the order the title names them, each once. A title
 * that names no one is the whole family's.
 */

import { feedOf } from '../../calendar-feed.ts';

/** A family member as the reader needs them: their id and the names a title may call them. */
export type NamedPerson = { id: string; names: readonly string[] };

/** The words that name a parent by role; the server refuses them as listed names too. */
export const NO_FACE_WORDS: readonly string[] = ['mom', 'dad', 'mommy', 'daddy'];

/** A letter, a combining mark or a digit: what a whole word may not touch on either side. */
const WORDISH = /[\p{L}\p{M}\p{N}]/u;

const fold = (text: string) => text.normalize('NFC').toLocaleLowerCase('en-US');

/** Every place `name` stands in `title` as a whole word. Both are already folded. */
function wholeWordAt(title: string, name: string): number[] {
  const at: number[] = [];
  if (!name) return at;
  for (let from = title.indexOf(name); from !== -1; from = title.indexOf(name, from + 1)) {
    const before = from === 0 ? '' : (Array.from(title.slice(0, from)).pop() ?? '');
    const after = Array.from(title.slice(from + name.length))[0] ?? '';
    if (!WORDISH.test(before) && !WORDISH.test(after)) at.push(from);
  }
  return at;
}

/**
 * The ids of the family members a title names, in the order it names them,
 * each once (ISC-12, ISC-13, ISC-15, ISC-103). Where two people's names
 * overlap in the title ("Ann" inside "Ann Marie"), the longer name wins.
 */
export function peopleInTitle(title: string, people: readonly NamedPerson[]): string[] {
  const text = fold(title).replace(/\s+/g, ' ');
  type Hit = { id: string; start: number; end: number };
  const hits: Hit[] = [];
  for (const person of people) {
    for (const raw of person.names) {
      const name = fold(raw.trim().replace(/\s+/g, ' '));
      // "Mom." is still Mom: a listed name may end in a full stop.
      if (!name || NO_FACE_WORDS.includes(name.replace(/\.$/, ''))) continue;
      for (const start of wholeWordAt(text, name)) hits.push({ id: person.id, start, end: start + name.length });
    }
  }
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const taken: Hit[] = [];
  for (const hit of hits) {
    if (taken.some((kept) => hit.start < kept.end && kept.start < hit.end)) continue;
    taken.push(hit);
  }
  const ids: string[] = [];
  for (const hit of taken) if (!ids.includes(hit.id)) ids.push(hit.id);
  return ids;
}

/** Whose faces an event wears: the people it names, or the whole family's mark when it names none (ISC-14). */
export type EventFaces = { kind: 'people'; ids: string[] } | { kind: 'family' };

/**
 * The faces one event wears. `work` is the person whose work calendar the
 * event came from: a work event wears their face first, then anyone else its
 * title names (ISC-16), and never the whole family's mark. `owners` are the
 * people whose own calendar it came from (`ownersOf`): they lead in the same
 * way, unless the title already says which of them it is for.
 */
export function eventFaces(title: string, people: readonly NamedPerson[], work: string | null = null, owners: readonly string[] = []): EventFaces {
  const named = peopleInTitle(title, people);
  const first = work ? [work] : named.some((id) => owners.includes(id)) ? [] : owners;
  const ids = [...first, ...named.filter((id) => !first.includes(id))];
  return ids.length ? { kind: 'people', ids } : { kind: 'family' };
}

/** The calendar's shapes this reader needs, so the reader never imports the calendar's own files. */
type FeedLike = { id: string; person: { id: string } | null; kind?: string; people?: readonly { name: string }[] };
type DayLike = { feeds?: readonly FeedLike[] | null };

/**
 * The person whose work an event is, or null for a family event: an event id
 * is `${feed}:${googleEventId}` (client/src/api.ts, CalendarEvent), and the
 * work feed names the person it is bound to.
 */
export function workOf(calendar: DayLike | null | undefined, eventId: string): string | null {
  if (!eventId.startsWith('work:')) return null;
  return calendar?.feeds?.find((feed) => feed.id === 'work')?.person?.id || null;
}

/**
 * The people whose own calendar an event came from, as a parent set on the
 * Connections page. The wall is told their names and never their ids, by the
 * same names the wall's people carry; a name two people share picks nobody.
 */
export function ownersOf(calendar: DayLike | null | undefined, eventId: string, people: readonly { id: string; name: string }[]): string[] {
  const feed = calendar?.feeds?.find((one) => one.id === feedOf(eventId));
  if (!feed || feed.kind === 'work') return [];
  return (feed.people ?? []).flatMap(({ name }) => {
    const same = people.filter((person) => person.name === name);
    return same.length === 1 ? [same[0]!.id] : [];
  });
}
