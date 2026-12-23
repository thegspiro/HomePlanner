/**
 * The wall's new Map (wall run ISA F6; run ISA burrow-wall-map).
 * The seam between the floor canvas (WallMapFloor.tsx) and the view shell
 * (WallMap.tsx), fixed before either is built so the two lanes can work at once.
 *
 * The stage is the wall's own 1920x1080. Every length here is a stage pixel.
 */
import type { MapDevice, MapPanelBlock } from '../../api.ts';
import { words as houseWords } from '../../words.ts';

/** The stage the Map is laid out on (the kitchen wall). */
export const WALL_MAP_STAGE = { width: 1920, height: 1080 } as const;

/** No two marks a finger can press sit closer than this, centre to centre (parent ISC-110). */
export const WALL_MAP_MIN_MARK_GAP = 64;

/** The smallest a text label may render on the Map, in stage pixels. */
export const WALL_MAP_MIN_TEXT_PX = 18;

/**
 * The one exception (run ISA ISC-11, amended 2026-11-23 by Alex: "The room names are way too big"):
 * the room names and temperatures drawn on the floors may go down to this. The sheet's own text does not.
 */
export const WALL_MAP_MIN_NAME_PX = 15;

/**
 * The ink's life: 'in' draws walls and labels over WALL_MAP_DRAW_MS,
 * 'rest' holds them, 'out' wipes them over WALL_MAP_WIPE_MS.
 */
export type WallMapInk = 'in' | 'rest' | 'out';
// The approved mockup's last stroke ends at 2.34 s and its paint flood at 2.4 s (plan check).
export const WALL_MAP_DRAW_MS = 2400;
export const WALL_MAP_WIPE_MS = 700;

/** The house's own words; the film's are never drawn (parent ISC-108). */
export const WALL_MAP_WORDS = {
  cartoucheTop: 'THE FAMILY’S',
  get cartoucheTitle(): string { return houseWords().mapTitle; },
  cartoucheSub: 'drawn by the house itself',
  floor1: 'THE GROUND FLOOR',
  floor2: 'UPSTAIRS',
} as const;

/** Where a mark sits, in stage px inside the floor box: the shell opens its card beside it. */
export type WallMapAnchor = { x: number; y: number };

/**
 * How the floor's plan lies in its box (run ISA ISC-19): 'upright' as drawn, or 'sideways', a quarter
 * turn so the house's long side runs across the screen (the folded Map, one floor filling the frame).
 * Only the drawing turns: every mark, name, print and the dogs sit where the turn puts them, upright.
 */
export type WallMapOrientation = 'upright' | 'sideways';

export type WallMapFloorProps = {
  floor: 1 | 2;
  /** Upright when left out. */
  orientation?: WallMapOrientation;
  /** The whole panel block; the floor draws its own rooms and devices from it. */
  state: MapPanelBlock;
  /** Entity ids with a command in flight. */
  busy: ReadonlySet<string>;
  ink: WallMapInk;
  /** The floor's box on the stage: the canvas fills it, keeping the plan's aspect. */
  width: number;
  height: number;
  /** A lamp's own candle was pressed (every lamp has one, ISC-16): the shell sends the state it names. */
  onLamp: (device: MapDevice) => void;
  /** A switch (not a light) was pressed. */
  onSwitch: (device: MapDevice) => void;
  onCamera: (device: MapDevice, anchor?: WallMapAnchor) => void;
  onMedia: (device: MapDevice, anchor?: WallMapAnchor) => void;
  /** A lock, garage door, fan or thermostat: opens its card. */
  onHome: (device: MapDevice, anchor?: WallMapAnchor) => void;
};
