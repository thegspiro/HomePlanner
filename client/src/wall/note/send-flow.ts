/**
 * Sending the wall's note to someone's slip, worked out with no React
 * (design docs/superpowers/specs/2026-12-22-note-to-morning-slip-design.md):
 * who it can go to, what each tap asks of the house, and what the sheet says.
 *
 * A person whose slip is off is asked about before anything is sent: keep the
 * note for the first slip after it is turned on, or print it now.
 */
import type { NotePerson } from '../../api.ts';

export const EVERYONE = 'everyone';
export type SendTo = { kind: 'person'; person: NotePerson } | { kind: 'everyone'; people: readonly NotePerson[] };

/** One thing asked of the house. A `send` keeps its id when it is tried again, so it lands once. */
export type SendAsk =
  | { kind: 'load' }
  | { kind: 'send'; id: string; to: SendTo; now: boolean }
  | { kind: 'now'; id: string; to: SendTo }
  | { kind: 'back'; id: string };

export type SendState =
  | { step: 'closed' }
  | { step: 'working'; ask: SendAsk }
  | { step: 'pick'; people: readonly NotePerson[] }
  | { step: 'off'; to: SendTo }
  | { step: 'sent'; id: string; to: SendTo }
  | { step: 'printing'; to: SendTo }
  | { step: 'back' }
  | { step: 'failed'; reason: string | null; again: SendAsk | null };

/** What the house answered: everyone the note can go to (a read or a send), or that it was done. */
export type SendAnswer = { ok: true; people: readonly NotePerson[] } | { ok: false; status: number | null; reason: string | null };

const peopleOf = (to: SendTo): readonly NotePerson[] => (to.kind === 'person' ? [to.person] : to.people);
/** The people it is for whose slip is off. */
export const offFor = (to: SendTo): NotePerson[] => peopleOf(to).filter((person) => person.next === null);
export const toId = (to: SendTo): string => (to.kind === 'person' ? to.person.user_id : EVERYONE);

/** The same people, as the house's newest answer has them. */
function newest(to: SendTo, people: readonly NotePerson[]): SendTo {
  if (to.kind === 'everyone') return people.length ? { kind: 'everyone', people } : to;
  const person = people.find((one) => one.user_id === to.person.user_id);
  return person ? { kind: 'person', person } : to;
}

/** Where the sheet goes when the house answers. */
export function answered(ask: SendAsk, answer: SendAnswer): SendState {
  if (!answer.ok) {
    // A take-back whose first answer was lost: the note is already gone, which is what was asked.
    if (ask.kind === 'back' && answer.status === 404) return { step: 'back' };
    // A refusal is the same however often it is asked; a house that was not heard may be asked again.
    return { step: 'failed', reason: answer.reason, again: answer.status === null || answer.status >= 500 ? ask : null };
  }
  switch (ask.kind) {
    case 'load':
      return { step: 'pick', people: answer.people };
    case 'send':
      return ask.now ? { step: 'printing', to: ask.to } : { step: 'sent', id: ask.id, to: newest(ask.to, answer.people) };
    case 'now':
      return { step: 'printing', to: ask.to };
    case 'back':
      return { step: 'back' };
  }
}

/** Under a name in the picker, in two short lines at most. */
export function slipWords(person: NotePerson): string {
  if (!person.next) return 'morning slip is off';
  if (person.next.day === 'waiting') return 'slip waiting to print';
  return `${person.next.day} ${person.next.time}`;
}

function getsIt(person: NotePerson): string {
  if (!person.next) return "on the first slip after it's turned on";
  if (person.next.day === 'waiting') return 'on the slip waiting to print';
  return `${person.next.day} at ${person.next.time}`;
}

/** "Amber", "Amber and Gabriel", "Amber, Gabriel and Sam". */
export function names(people: readonly NotePerson[]): string {
  const all = people.map((person) => person.name);
  return all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
}

export function sentWords(to: SendTo): { title: string; body: string } {
  if (to.kind === 'person') {
    return { title: `${to.person.name} gets it ${getsIt(to.person)}`, body: `It prints at the top of ${to.person.name}'s morning slip.` };
  }
  return { title: 'Everyone gets it on their next slip', body: `${to.people.map((person) => `${person.name} ${getsIt(person)}`).join('. ')}.` };
}

export function offWords(to: SendTo): { title: string; body: string } {
  const off = offFor(to);
  const one = off.length === 1;
  const others = peopleOf(to).length > off.length;
  return {
    title: one ? `${off[0]!.name}'s morning slip is off` : `Morning slips are off for ${names(off)}`,
    body: others
      ? `Print the note for everyone now, or send it to each next slip and keep it for ${names(off)} until ${one ? "it's" : "they're"} turned on.`
      : `Print the note by itself now, or keep it for the first slip after ${one ? "it's" : "they're"} turned on.`,
  };
}

export function printingWords(to: SendTo): string {
  return to.kind === 'person' ? `${to.person.name}'s note is on its way` : 'The notes are on their way';
}

export function workingWords(ask: SendAsk): string {
  switch (ask.kind) {
    case 'load': return 'Asking who it can go to';
    case 'send': return 'Sending the note';
    case 'now': return 'Sending it to the printer';
    case 'back': return 'Taking it back';
  }
}
