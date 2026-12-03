/**
 * The one keyboard-equivalence map used by both the Quill client and server.
 *
 * Case and punctuation remain exact. These substitutions only bridge forms a
 * family keyboard may make impossible to type literally.
 */
export function canonicalize(value: string): string {
  return value
    .normalize('NFC')
    .replace(/[‘’]/gu, "'")
    .replace(/[“”]/gu, '"')
    .replace(/[–—]/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function copyworkMatches(source: string, typed: string): boolean {
  return canonicalize(source) === canonicalize(typed);
}
