/**
 * The words for what the house memorizes (server/modules/scriptorium/sets.ts):
 * the server works them out from the sets in use, and every screen reads them.
 */
export type MemoryWords = {
  /** The set in use, or `all`. */
  set: string;
  /** One piece: "verse". */
  one: string;
  /** Several: "verses". */
  many: string;
  /** The menu's heading over the Remembrall. */
  menu: string;
};

export const SHIPPED_MEMORY: MemoryWords = { set: 'verses', one: 'verse', many: 'verses', menu: 'Scripture & memory' };

/** A plain English plural, for the one word a Keeper types. */
export function pluralOf(one: string): string {
  if (/[^aeiou]y$/i.test(one)) return `${one.slice(0, -1)}ies`;
  return /(?:s|x|z|ch|sh)$/i.test(one) ? `${one}es` : `${one}s`;
}

export type Attribution = { title: string; author: string | null };

/** "Title · Author", the way a piece that is not scripture is named. */
export function attribution(reference: string): Attribution {
  const at = reference.lastIndexOf(' · ');
  return at < 0
    ? { title: reference.trim(), author: null }
    : { title: reference.slice(0, at).trim(), author: reference.slice(at + 3).trim() || null };
}
