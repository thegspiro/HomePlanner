/**
 * The new Remembrall's nine paths (P8a), spelled in one place. Every screen builds its
 * links here and Router.tsx reads them back with `remembrallRoute`.
 *
 * `?user=` names whose cards a parent is studying with (a little one studying out loud); the
 * server decides who may name someone, so the screens only pass it along.
 */

export type RemembrallRoute =
  | { screen: 'decks' }
  | { screen: 'study'; slug: string }
  | { screen: 'browse' }
  | { screen: 'stats' }
  | { screen: 'options'; slug: string }
  | { screen: 'order'; slug: string }
  | { screen: 'add'; slug: string }
  | { screen: 'waiting'; slug: string }
  | { screen: 'edit'; note: string; deck: string | null };

const enc = encodeURIComponent;
const withUser = (path: string, user?: string | null) => (user ? `${path}${path.includes('?') ? '&' : '?'}user=${enc(user)}` : path);

export const REMEMBRALL_PATHS = {
  decks: (user?: string | null) => withUser('/remembrall', user),
  study: (slug: string, user?: string | null) => withUser(`/remembrall/study/${enc(slug)}`, user),
  browse: (user?: string | null) => withUser('/remembrall/browse', user),
  stats: () => '/remembrall/stats',
  options: (slug: string) => `/remembrall/decks/${enc(slug)}/options`,
  order: (slug: string) => `/remembrall/decks/${enc(slug)}/order`,
  add: (slug: string) => `/remembrall/decks/${enc(slug)}/add`,
  waiting: (slug: string) => `/remembrall/decks/${enc(slug)}/waiting`,
  edit: (note: string, deck?: string | null) => `/remembrall/notes/${enc(note)}/edit${deck ? `?deck=${enc(deck)}` : ''}`,
} as const;

function decode(part: string): string | null {
  try {
    const value = decodeURIComponent(part);
    return value ? value : null;
  } catch {
    return null;
  }
}

/** The screen a path names, or null when it is not one of the nine. */
export function remembrallRoute(path: string, search = ''): RemembrallRoute | null {
  const parts = path.replace(/\/+$/, '').split('/').slice(1);
  if (parts[0] !== 'remembrall') return null;
  const [, a, b, c, ...rest] = parts;
  if (rest.length) return null;
  if (a === undefined) return { screen: 'decks' };
  if (a === 'browse' && b === undefined) return { screen: 'browse' };
  if (a === 'stats' && b === undefined) return { screen: 'stats' };
  if (a === 'study' && b !== undefined && c === undefined) {
    const slug = decode(b);
    return slug ? { screen: 'study', slug } : null;
  }
  if (a === 'decks' && b !== undefined && c !== undefined) {
    const slug = decode(b);
    if (!slug) return null;
    if (c === 'options' || c === 'order' || c === 'add' || c === 'waiting') return { screen: c, slug };
    return null;
  }
  if (a === 'notes' && b !== undefined && c === 'edit') {
    const note = decode(b);
    return note ? { screen: 'edit', note, deck: new URLSearchParams(search).get('deck') } : null;
  }
  return null;
}

/** A link that moves inside the app: the browser's own click is replaced by `go`. */
export function goTo(go: (to: string) => void, to: string) {
  return (e: { preventDefault(): void }) => {
    e.preventDefault();
    go(to);
  };
}
