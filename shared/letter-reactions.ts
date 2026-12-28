/** The one-tap reactions a letter in the Owlery can be given. The server stores `key`; every screen draws `face`. */
export const LETTER_REACTIONS = [
  { key: 'heart', face: '❤️', name: 'heart' },
  { key: 'thumbs_up', face: '👍', name: 'thumbs up' },
  { key: 'laugh', face: '😂', name: 'laugh' },
  { key: 'party', face: '🎉', name: 'party popper' },
  { key: 'wow', face: '😮', name: 'surprised face' },
] as const;

export type LetterReactionKey = (typeof LETTER_REACTIONS)[number]['key'];

export function isLetterReaction(value: unknown): value is LetterReactionKey {
  return LETTER_REACTIONS.some((reaction) => reaction.key === value);
}

/** What someone did, as the letter's writer reads it. */
export function reactionWords(who: string, key: LetterReactionKey): string {
  switch (key) {
    case 'heart': return `${who} loved your letter`;
    case 'thumbs_up': return `${who} gave your letter a thumbs up`;
    case 'laugh': return `Your letter made ${who} laugh`;
    case 'party': return `${who} is celebrating your letter`;
    case 'wow': return `Your letter surprised ${who}`;
  }
}
