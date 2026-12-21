/**
 * House season and theme contract.
 *
 * Kept minimal for the open-source starter so the Everyday (`base`) jewel theme
 * works without the seasonal Christmas module.
 */

import type { ThemeId } from './lexicon.ts';

export const SEASON_NAMES = ['base', 'halloween', 'christmas'] as const;
export type SeasonName = (typeof SEASON_NAMES)[number];
export const SEASON_THEMES = SEASON_NAMES;
export type SeasonTheme = SeasonName;

/** The everyday wizarding look, by season of the year (HomePlanner; design/tokens.css). */
export const EVERYDAY_THEMES = ['winter', 'spring', 'summer', 'fall'] as const;
export type EverydayTheme = (typeof EVERYDAY_THEMES)[number];

/** The Shire: the Middle-earth look, one theme word for each season a house day can name (design/tokens.css, client/src/shire.css). */
export const SHIRE_THEMES = ['shire-winter', 'shire-spring', 'shire-summer', 'shire-fall', 'shire-halloween', 'shire-christmas'] as const;
export type ShireTheme = (typeof SHIRE_THEMES)[number];

export const THEME_NAMES = ['base', 'halloween', 'christmas', 'christmas-evergreen', 'christmas-gingerbread', ...EVERYDAY_THEMES, ...SHIRE_THEMES] as const;
export type ThemeName = (typeof THEME_NAMES)[number];

export const SEASON_CHOICES = ['auto', 'off', 'christmas', 'halloween'] as const;
export type SeasonChoice = (typeof SEASON_CHOICES)[number];

export const LOOKS = [
  { id: 'fireside', name: 'Fireside red', theme: 'christmas' },
  { id: 'evergreen', name: 'Evergreen', theme: 'christmas-evergreen' },
  { id: 'gingerbread', name: 'Gingerbread', theme: 'christmas-gingerbread' },
] as const satisfies readonly { id: string; name: string; theme: ThemeName }[];
export type Look = (typeof LOOKS)[number];
export type LookId = Look['id'];

export const DEFAULT_LOOK: LookId = 'fireside';

export type SeasonPayload = { name: SeasonName; theme: ThemeName };

export const BASE_SEASON: SeasonPayload = { name: 'base', theme: 'base' };

export function isThemeName(raw: string | undefined | null): raw is ThemeName {
  return typeof raw === 'string' && (THEME_NAMES as readonly string[]).includes(raw);
}

/**
 * The house's season on a house day (`YYYY-MM-DD` in the house time zone), when
 * no module answers one (server/app.ts houseSeason):
 *   Halloween   October 15 to 31
 *   Christmas   December 1 to January 6
 *   otherwise   the everyday look of the season: winter (Dec to Feb),
 *               spring (Mar to May), summer (Jun to Aug), fall (Sep to Nov)
 * A day that is not a day key paints Everyday (`base`).
 */
export function seasonForDay(day: string): SeasonPayload {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return BASE_SEASON;
  const month = Number(m[1]);
  const date = Number(m[2]);
  if (month < 1 || month > 12 || date < 1 || date > 31) return BASE_SEASON;
  if (month === 10 && date >= 15) return { name: 'halloween', theme: 'halloween' };
  if (month === 12 || (month === 1 && date <= 6)) return { name: 'christmas', theme: 'christmas' };
  const theme: EverydayTheme = month <= 2 ? 'winter' : month <= 5 ? 'spring' : month <= 8 ? 'summer' : 'fall';
  return { name: 'base', theme };
}

/**
 * The house day's season in the house theme's own look. Middle-earth wears the
 * Shire in every season `seasonForDay` names; any other theme, and a season the
 * Shire has no drawing for, keeps the look it came with.
 */
export function dressSeason(season: SeasonPayload, theme: ThemeId): SeasonPayload {
  const shire = `shire-${season.theme}`;
  return theme === 'middle-earth' && isThemeName(shire) ? { name: season.name, theme: shire } : season;
}

/** The season a stamped `data-theme` word paints, for a first paint before any payload: unknown words are Everyday. */
export function seasonFromTheme(raw: string | undefined | null): SeasonPayload {
  if (!isThemeName(raw)) return BASE_SEASON;
  if (raw === 'halloween' || raw === 'shire-halloween') return { name: 'halloween', theme: raw };
  if (raw.startsWith('christmas') || raw === 'shire-christmas') return { name: 'christmas', theme: raw };
  return { name: 'base', theme: raw };
}

export function isChristmasSeason(season: Pick<SeasonPayload, 'name'>): boolean {
  return season.name === 'christmas';
}

export function isSeasonTheme(raw: string | undefined): raw is SeasonTheme {
  return raw !== undefined && (SEASON_THEMES as readonly string[]).includes(raw);
}

export const PLACES = {
  home: ['greeting', 'house', 'foot'],
  map: ['masthead', 'parchment', 'legend'],
  owlery: ['masthead', 'foot'],
  tasks: ['masthead', 'foot'],
  grocery: ['masthead', 'intake', 'foot'],
  calendar: ['masthead', 'viewbar', 'foot'],
  pensieve: ['masthead', 'hint', 'foot'],
  music: ['top', 'foot'],
  family: ['masthead', 'foot'],
} as const satisfies Record<string, readonly string[]>;
export type PlaceName = keyof typeof PLACES;
export type NookName<P extends PlaceName = PlaceName> = (typeof PLACES)[P][number];
export const PLACE_NAMES = Object.keys(PLACES) as PlaceName[];

export const GATES = ['grocery-added', 'letter-sent', 'owl-fed'] as const;
export type GateName = (typeof GATES)[number];

export type StickerDay = string;
export type Edition = string;

export type SeasonSettingPayload = { choice: SeasonChoice; season: SeasonPayload };
export type SeasonSettingBody = { choice: SeasonChoice };
export type LookPayload = { look: LookId; looks: readonly Look[] };
export type LookBody = { look: LookId };
export type SpotSticker = {
  sticker: StickerDay;
  nook: NookName;
  art: string;
  name: string;
};
export type SpotsPayload = { place: PlaceName; stickers: SpotSticker[] };
export type FindBody = { sticker: StickerDay };
export type FindPayload = { sticker: StickerDay; new: boolean; mine: number };
export type BookSlot =
  | { sticker: StickerDay; state: 'found'; art: string; name: string }
  | { sticker: StickerDay; state: 'hiding' }
  | { sticker: StickerDay; state: 'later' }
  | { sticker: StickerDay; state: 'empty' };
export type KeptBook = { edition: Edition; mine: number };
export type BookPayload = {
  edition: Edition;
  slots: BookSlot[];
  mine: number;
  out: number;
  total: number;
  over: boolean;
  books: KeptBook[];
};
export const HUNT_STATES = ['coming', 'hiding', 'found', 'over'] as const;
export type HuntState = (typeof HUNT_STATES)[number];
export type ChristmasHunt = { state: HuntState; mine: number; out: number; total: number };
export type ChristmasWidget = {
  edition: Edition;
  familyNumber: number;
  hunt: ChristmasHunt | null;
} | null;
export type ChristmasPanelBlock = { edition: Edition; familyNumber: number } | null;
