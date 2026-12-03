/**
 * The house's words: the one place a screen asks for the house's name, the
 * front page's title, the coin's name, and (as themes grow) every themed noun.
 *
 * `lexicon()` is pure. The server sends the household's branding (from
 * data/family.local.json or BURROW_* env) and, later, the site-wide theme; the
 * client keeps the answer in `client/src/words.ts`.
 *
 * The rule that keeps forks and tests steady: the default theme with the
 * default branding produces exactly the words the app shipped with. A branding
 * value equal to the wizarding default counts as "not chosen", so switching
 * theme also switches it; a value the household chose always wins.
 */

export const THEME_IDS = ['wizarding', 'middle-earth'] as const;
export type ThemeId = (typeof THEME_IDS)[number];
export const DEFAULT_THEME: ThemeId = 'wizarding';

export type Branding = {
  houseName: string;
  dailyTitle: string;
  coinName: string;
};

/** Each theme's defaults for the branding a household has not chosen. */
export const THEME_BRANDING: Readonly<Record<ThemeId, Branding>> = {
  wizarding: { houseName: 'The Burrow', dailyTitle: 'The Daily Burrow', coinName: 'Burrow Koin' },
  'middle-earth': { houseName: 'Bag End', dailyTitle: 'The Shire Chronicle', coinName: 'Silver Pennies' },
};

export type Words = {
  theme: ThemeId;
  house: {
    /** As a title or at the start of a sentence: "The Burrow". */
    name: string;
    /** Inside a sentence: "the Burrow" ("did not reach the Burrow"). */
    mid: string;
    /** A leading "The", split off for the wordmark's drop capital; '' when the name has none. */
    article: string;
    /** The name without its leading article: "Burrow". */
    bare: string;
  };
  dailyTitle: string;
  coinName: string;
  /** The house map's cartouche: "Map of the Burrow". */
  mapTitle: string;
};

export type LexiconInput = {
  theme?: string | null;
  branding?: Partial<Branding> | null;
};

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && (THEME_IDS as readonly string[]).includes(value);
}

/** A chosen value, or the theme's default when the value is missing, blank, or the wizarding default. */
function chosen(value: unknown, key: keyof Branding, theme: ThemeId): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text === THEME_BRANDING.wizarding[key]) return THEME_BRANDING[theme][key];
  return text;
}

const ARTICLE = /^(The)\s+(.+)$/;

export function lexicon(input: LexiconInput = {}): Words {
  const theme = isThemeId(input.theme) ? input.theme : DEFAULT_THEME;
  const branding = input.branding ?? {};
  const name = chosen(branding.houseName, 'houseName', theme);
  const split = ARTICLE.exec(name);
  const article = split ? split[1]! : '';
  const bare = split ? split[2]! : name;
  const mid = split ? `the ${bare}` : name;
  return {
    theme,
    house: { name, mid, article, bare },
    dailyTitle: chosen(branding.dailyTitle, 'dailyTitle', theme),
    coinName: chosen(branding.coinName, 'coinName', theme),
    mapTitle: `Map of ${mid}`,
  };
}
