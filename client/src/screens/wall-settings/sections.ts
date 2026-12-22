/**
 * The parents' wall settings (run ISA wall-kit, build plan
 * A-R2; approved mockup beats-9-parents.html): one section per thing a parent
 * sets for the kitchen wall from a signed-in phone, each its lane's file.
 *
 * The page /wall-settings lists the sections that are on, in the mockup's
 * order, and /wall-settings/<id> opens one. A section is on only while its
 * lane's file says READY; while every one is off there is no such page and
 * both addresses are what any unknown address is today.
 */
import { byKids } from '../../words.ts';
import type { ComponentType } from 'react';
import type { Person } from '../../api.ts';
import * as asks from './koin/AsksSection.tsx';
import * as give from './koin/GiveSection.tsx';
import * as pay from './koin/PaySection.tsx';
import * as shop from './koin/ShopSection.tsx';
import * as earners from './koin/EarnersSection.tsx';
import * as faces from './FacesSection.tsx';
import * as countdowns from './CountdownsSection.tsx';
import * as dinner from './DinnerSection.tsx';
import * as photos from './WallPhotosSection.tsx';
import * as night from './NightHoursSection.tsx';
import * as calendar from './CalendarSection.tsx';
import * as note from './NoteSection.tsx';

/** What every section is handed: the signed-in parent and the app's navigation. */
export type WallSettingsSectionProps = { me: Person; go: (href: string) => void };

export type WallSettingsSection = {
  id: string;
  /** The hub row's words, as the mockup names it. */
  label: string;
  /** The hub row's second line: the line the section's own page opens with. */
  note: string;
  /** The hub card the row sits on: the coin's (Koin pages) or the wall's. */
  group: 'koin' | 'wall';
  lane: string;
  ready: boolean;
  Section: ComponentType<WallSettingsSectionProps>;
};

export const WALL_SETTINGS_PATH = '/wall-settings';

export const WALL_SETTINGS_SECTIONS: readonly WallSettingsSection[] = [
  { id: 'asks', label: 'Asks', note: 'what the kids asked for', group: 'koin', lane: 'G', ready: asks.READY, Section: asks.AsksSection },
  { id: 'give', label: 'Give or take Koin', note: 'Koin by hand', group: 'koin', lane: 'G', ready: give.READY, Section: give.GiveSection },
  { id: 'pay', label: 'What jobs pay', note: 'in whole Koin', group: 'koin', lane: 'G', ready: pay.READY, Section: pay.PaySection },
  { id: 'shop', label: 'The shop', get note() { return byKids('the price list the kids see', 'the rewards and what they cost'); }, group: 'koin', lane: 'G', ready: shop.READY, Section: shop.ShopSection },
  { id: 'earners', label: 'Who earns Koin', get note() { return byKids('the kids a parent switches on', 'everyone you switch on'); }, group: 'koin', lane: 'G', ready: earners.READY, Section: earners.EarnersSection },
  { id: 'faces', label: 'Faces', note: 'on every event and list', group: 'wall', lane: 'C', ready: faces.READY, Section: faces.FacesSection },
  { id: 'countdowns', label: 'Countdowns', note: 'nearest shows on the wall', group: 'wall', lane: 'D4', ready: countdowns.READY, Section: countdowns.CountdownsSection },
  { id: 'dinner', label: 'Dinner', note: 'one line a day', group: 'wall', lane: 'D10', ready: dinner.READY, Section: dinner.DinnerSection },
  { id: 'photos', label: 'Wall photos', note: 'what the kitchen wall shows', group: 'wall', lane: 'W', ready: photos.READY, Section: photos.WallPhotosSection },
  { id: 'night', label: 'Night hours', note: 'the same every night', group: 'wall', lane: 'F', ready: night.READY, Section: night.NightHoursSection },
  { id: 'calendar', label: 'Adding events at the wall', note: 'with a family PIN', group: 'wall', lane: 'H', ready: calendar.READY, Section: calendar.CalendarSection },
  { id: 'note', label: 'The note', note: 'the family’s note on the kitchen wall', group: 'wall', lane: 'E', ready: note.READY, Section: note.NoteSection },
];

/**
 * What an address opens: 'hub' for /wall-settings, a section's id for
 * /wall-settings/<id>, or null when it is not a page: not a parent, no
 * section on, or a section that is off.
 */
export function wallSettingsPage(
  path: string,
  role: Person['role'],
  sections: readonly WallSettingsSection[] = WALL_SETTINGS_SECTIONS,
): 'hub' | string | null {
  if (role !== 'admin') return null;
  const on = sections.filter((section) => section.ready);
  if (on.length === 0) return null;
  if (path === WALL_SETTINGS_PATH) return 'hub';
  if (!path.startsWith(`${WALL_SETTINGS_PATH}/`)) return null;
  const id = path.slice(WALL_SETTINGS_PATH.length + 1);
  return on.some((section) => section.id === id) ? id : null;
}
