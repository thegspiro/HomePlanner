/**
 * The home board's new places (run ISA wall-kit, build plan
 * A-R2, ISC-102): one fixed box for each coming feature, so a lane fills its
 * own box and never moves a card another lane draws into.
 *
 * Each place belongs to a lane and is filled by that lane's slot component.
 * A place is on only while its lane's file says READY; while it is off the
 * board does not draw its box at all, and every card keeps the geometry it
 * has today. The shell names the places that are on in the stage's
 * `data-places`, and wall-places.css moves the cards to make room only under
 * that attribute.
 *
 * The boxes are the approved mockup's (beats-1-home.html at ?state=fullest,
 * approved on 2026-11-22): the note, six balances, a countdown, the
 * weather, the Timer control and the running timers all at their longest.
 * test/wall-beats-places.test.ts holds them to the stage, to their cards and
 * to each other, and holds wall-places.css to these numbers.
 */
import { READY as WEATHER } from '../weather/HeaderWeather.tsx';
import { READY as TIMER } from '../timer-start/TimerControl.tsx';
import { READY as NOTE } from '../note/NoteSlip.tsx';
import { READY as DINNER } from '../dinner/DinnerLine.tsx';
import { READY as COUNTDOWN } from '../countdowns/CountdownLine.tsx';
import { READY as KOIN } from '../koin/KoinBadge.tsx';
import { READY as PEOPLE } from '../people/EventPeople.tsx';
import { READY as PRINT } from '../print/PrintControl.tsx';
import { facesChosen } from '../people/faces.tsx';
import { TODAY_BUDGET, TODAY_ROW_PX, type TodayRowKind } from './today.ts';
import { createContext } from 'react';
import type { CalendarCountdown, GroceryDinner, MapWeather, WallPerson } from '../../api.ts';
import { comingCountdowns } from '../countdowns/countdowns.ts';
import { dinnerOn } from '../dinner/dinner.ts';
import { currentWeather } from '../weather/sky.ts';

export const WALL_PLACE_IDS = ['weather', 'timer', 'note', 'dinner', 'countdown', 'koin', 'people', 'print'] as const;
export type WallPlaceId = (typeof WALL_PLACE_IDS)[number];

/** Each place's lane switch, read from the lane's own file. */
export const WALL_PLACE_READY: Readonly<Record<WallPlaceId, boolean>> = {
  weather: WEATHER, timer: TIMER, note: NOTE, dinner: DINNER, countdown: COUNTDOWN, koin: KOIN, people: PEOPLE, print: PRINT,
};

/** The places that are on, in a fixed order; empty while every lane is off. */
export function wallPlacesOn(ready: Readonly<Record<WallPlaceId, boolean>> = WALL_PLACE_READY): WallPlaceId[] {
  return WALL_PLACE_IDS.filter((id) => ready[id]);
}

/**
 * The places the board draws on this house day: those that are on, less the
 * dinner on a day that has none. A day with no dinner says nothing about
 * dinner (run ISA ISC-93; the lead's call of 2026-11-22 14:01), so its place,
 * its rule and the room the Today card gives it are all left out, and the card
 * keeps the rows it keeps with the lane off. The same holds for the header's
 * weather: while the wall has no reading to say (dormant, unavailable, or over
 * a day old on `now`; ISC-32) its place is left out, so the timers keep the
 * header row and the date stays where it is. With no `now` given, the weather
 * place is left out. The faces on Today's rows wait until a parent has chosen
 * a face for someone: with none chosen (or no people on the panel) the people
 * place is left out, so the card keeps exactly the live card's rows (the lead's
 * Today-card rule, 2026-11-22). The countdown takes the Tasks card's foot only
 * on a day with a countdown still to come; with none (none in reach, or the
 * calendar block withheld) the foot keeps its "Tap your name" line, as the live
 * card does. The header's Print button waits on the people the panel names: a wall that names nobody has nobody
 * to print for, so its place is left out. The shell names these in the stage's `data-places`; the
 * board draws these and hands them to its cards.
 */
export function wallPlacesToday(
  on: readonly WallPlaceId[],
  dinner: readonly GroceryDinner[] | null | undefined,
  day: string,
  weather?: MapWeather,
  now?: Date,
  people?: readonly WallPerson[] | null,
  countdowns?: readonly CalendarCountdown[] | null,
): WallPlaceId[] {
  return on.filter((id) => {
    if (id === 'dinner') return dinnerOn(dinner, day) !== null;
    if (id === 'countdown') return comingCountdowns(countdowns, day).length > 0;
    if (id === 'weather') return now !== undefined && currentWeather(weather, now) !== null;
    if (id === 'people') return facesChosen(people);
    if (id === 'print') return (people?.length ?? 0) > 0;
    return true;
  });
}

/**
 * The places the home board draws today, for the cards that read them
 * themselves (the Today card, whose line on the board is pinned). A card drawn
 * outside the board knows no day's dinner, no weather, no chosen face and no
 * countdown, so it leaves none of them room.
 */
export const WallPlacesShown = createContext<readonly WallPlaceId[]>(wallPlacesOn().filter((id) => id !== 'dinner' && id !== 'weather' && id !== 'people' && id !== 'countdown' && id !== 'print'));

/** A box on the 1920 by 1080 stage, in CSS px; `rotate` in degrees about its centre. */
export type WallBox = { left: number; top: number; width: number; height: number; rotate?: number };

/**
 * Each place: the lane that fills it, the card it sits in, and its size. A
 * place inside a card is sized, not positioned: the card's own flow places it.
 */
export const WALL_PLACES = {
  /** The header, between the timers and the date: the sky mark, the temperature and its word (ISC-30). */
  weather: { lane: 'D3', in: 'header', width: 340, height: 104 },
  /** The header, after the running timers' pills: the wide TIMER control, or 80 by 80 when timers run (ISC-95). */
  timer: { lane: 'I', in: 'header', width: 240, minWidth: 80, height: 80 },
  /** Pinned beside the photo, on the stage itself, its pin included. */
  note: { lane: 'E', in: 'stage', left: 1342, top: 182, width: 228, height: 270, rotate: -2.4 },
  /** Over the Today card's foot, inside its padding: the dinner mark, DINNER and tonight's dish (ISC-92). */
  dinner: { lane: 'D10', in: 'today', left: 76, top: 460, width: 636, height: 66 },
  /** The Tasks card's foot, in place of "Tap your name": the nearest countdown (ISC-37). */
  countdown: { lane: 'D4', in: 'tasks', width: 496, height: 62 },
  /** Under each girl's name: her balance (ISC-79). */
  koin: { lane: 'G', in: 'tasks', width: 160, height: 52 },
  /** Each Today row, between the time and the title: the event's faces (ISC-12); `pastHeight` on a struck row. */
  people: { lane: 'C', in: 'today', width: 120, height: 54, pastHeight: 48 },
  /** The header, right after the Timer control: the round Print button (the daily printout spec §4). */
  print: { lane: 'P', in: 'header', width: 80, height: 80 },
} as const satisfies Record<WallPlaceId, {
  lane: string;
  in: 'header' | 'today' | 'tasks' | 'stage';
  width: number;
  height: number;
  minWidth?: number;
  pastHeight?: number;
  left?: number;
  top?: number;
  rotate?: number;
}>;

/** The cards as wall.css draws them today, for the fit claims. */
export const WALL_CARDS = {
  header: { left: 44, top: 26, width: 1832, height: 104 },
  today: { left: 44, top: 152, width: 700, height: 400 },
  music: { left: 44, top: 580, width: 700, height: 260 },
  tasks: { left: 772, top: 152, width: 540, height: 688 },
  photo: { left: 1340, top: 152, width: 536, height: 380, rotate: 1.1 },
  verse: { left: 1340, top: 560, width: 536, height: 280 },
  dock: { left: 44, top: 868, width: 1832, height: 172 },
} as const satisfies Record<string, WallBox>;

/** The photo card while the note is pinned beside it (the mockup's narrow, taller tilt). */
export const PHOTO_BESIDE_NOTE: WallBox = { left: 1584, top: 156, width: 292, height: 376, rotate: 1.6 };

/** The Today card's room for rows with the dinner at its foot (TODAY_BUDGET less the dinner place). */
export const TODAY_BUDGET_WITH_DINNER = TODAY_BUDGET - WALL_PLACES.dinner.height;

/**
 * A Today row's height with faces on it: the faces' box and 15 px above and
 * below, never less than the row's own height today.
 */
export const TODAY_ROW_PX_WITH_PEOPLE: Readonly<Record<TodayRowKind, number>> = {
  allday: Math.max(TODAY_ROW_PX.allday, WALL_PLACES.people.height + 30),
  past: Math.max(TODAY_ROW_PX.past, WALL_PLACES.people.pastHeight + 30),
  next: Math.max(TODAY_ROW_PX.next, WALL_PLACES.people.height + 30),
  later: Math.max(TODAY_ROW_PX.later, WALL_PLACES.people.height + 30),
};

/**
 * A girl's column on the Tasks card with her balance under her name (the
 * mockup's): the ring a little smaller, the count on a ribbon over the ring's
 * foot, then her name and her balance. Two rows of three fit with the
 * countdown at the foot; seven or more lists have no Koin place yet.
 */
export const TASKS_WITH_KOIN = {
  padTop: 24, padBottom: 20, label: 27.5, girlsTop: 16, rowGap: 16,
  ring: 132, ribbon: 34, ribbonOverlap: 22, nameGap: 6, name: 37.4, koinGap: 6,
  /** The most rows of three the Koin place is laid out for. */
  rows: 2,
} as const;
