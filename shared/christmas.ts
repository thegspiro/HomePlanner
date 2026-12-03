/**
 * House season and theme contract.
 *
 * Kept minimal for the open-source starter so the Everyday (`base`) jewel theme
 * works without the seasonal Christmas module.
 */

export const SEASON_NAMES = ['base', 'halloween', 'christmas'] as const;
export type SeasonName = (typeof SEASON_NAMES)[number];
export const SEASON_THEMES = SEASON_NAMES;
export type SeasonTheme = SeasonName;

export const THEME_NAMES = ['base', 'halloween', 'christmas', 'christmas-evergreen', 'christmas-gingerbread'] as const;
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
