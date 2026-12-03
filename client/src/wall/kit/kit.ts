/**
 * The wall's picture kit (run ISA wall-kit ISC-5, ISC-8,
 * ISC-120, ISC-153): every painted picture the new wall screens draw, as an
 * SVG file the Burrow serves from `client/public/wall/kit/`. The Pi has no
 * emoji font, so a picture is always one of these files, never a glyph.
 *
 * The files are lane B's, drawn after Alex's yes on the redrawn sheet, and so
 * are the entries below. Each entry has a file for a cream card
 * (`<group>/<key>.svg`) and, when `ground` is true, one for the jewel ground
 * (`<group>/<key>.ground.svg`). The root pictures (the coin, the whole family's
 * mark, the masthead) sit at the kit's root.
 *
 * test/wall-beats-places.test.ts holds the folder and this list to each other:
 * every file is named here and every entry has its files, every file is an SVG
 * by its bytes with nothing outside the Burrow in it, and every kit address in
 * the client names an entry. While both are empty the sweep says so and passes.
 */

/** Where the kit is served from: client/public/wall/kit/ in the build. */
export const KIT_ROOT = '/wall/kit';

/** Task pictures, shop prizes, weather marks and the small marks (dinner, note, countdown, timer). */
export const KIT_GROUPS = ['task', 'shop', 'wx', 'mark'] as const;
export type KitGroup = (typeof KIT_GROUPS)[number];
/** A picture at the kit's root rather than in a group. */
export type KitPlace = KitGroup | 'root';

export type KitEntry = {
  /** The file's name without `.svg`: lower case, words joined by `-`. */
  key: string;
  /** What it shows, in words, for a person who cannot see it. */
  label: string;
  /** True when a second file is drawn for the jewel ground. */
  ground: boolean;
};

/**
 * Lane B's lists, drawn in the hand Alex picked on 2026-11-22 ("C · Theatre poster": each task on a
 * footlit stage under an arch, each prize in a gold rosette). The drawing scripts live beside the
 * mockups, never in the repo (`mockups/previews/beats-assets/v2c/gen/kit.py`); re-running them
 * writes these files byte for byte. A task key matches its group in `shared/tasks-pictures.ts`
 * where that list has one; `any` is the fallback in both the tasks and the shop.
 */
export const KIT: Readonly<Record<KitPlace, readonly KitEntry[]>> = {
  root: [
    { key: 'koin', label: 'Burrow Koin: a gold coin with a K', ground: true },
    { key: 'koin-small', label: 'Burrow Koin, small: a gold coin with a K', ground: true },
    { key: 'family', label: 'The whole family: eight figures under the moon', ground: false },
    { key: 'masthead', label: 'The Daily Burrow, the front page title', ground: false },
  ],
  task: [
    { key: 'bed', label: 'Make the bed: a bed with a moon on the headboard', ground: true },
    { key: 'teeth', label: 'Brush teeth: a smiling tooth and a toothbrush', ground: true },
    { key: 'kitchen', label: 'The kitchen: a frying pan with an egg, steaming', ground: true },
    { key: 'dishes', label: 'Dishes: a plate, a sponge and soap bubbles', ground: true },
    { key: 'bathroom', label: 'The bathroom: a shining toilet', ground: true },
    { key: 'laundry', label: 'Laundry: a basket of clothes', ground: true },
    { key: 'book', label: 'Read: an open book with stars rising from it', ground: true },
    { key: 'piano', label: 'Piano: a piano with music notes', ground: true },
    { key: 'plants', label: 'Water the plants: a watering can and a flower pot', ground: true },
    { key: 'toys', label: 'Toys: a toy box with a teddy bear and a block', ground: true },
    { key: 'shoes', label: 'Shoes: a pair of shoes side by side', ground: true },
    { key: 'broom', label: 'Sweep: a broom and a dust pile', ground: true },
    { key: 'dogs', label: 'Feed the dogs: a dog and a full food bowl', ground: true },
    { key: 'dressed', label: 'Get dressed: a dress on a hanger', ground: true },
    { key: 'hair', label: 'Brush hair: a hairbrush and a hair bow', ground: true },
    { key: 'school', label: 'Schoolwork: a slate, a pencil and an apple', ground: true },
    { key: 'table', label: 'Set the table: a table laid with plates, a cup and a candle', ground: true },
    { key: 'fold', label: 'Fold clothes: a stack of folded clothes', ground: true },
    { key: 'bath', label: 'Bath time: a bathtub with bubbles and a duck', ground: true },
    { key: 'wipe', label: 'Wipe: a spray bottle and a cloth', ground: true },
    { key: 'trash', label: 'Take out the trash: a bin with its lid', ground: true },
    { key: 'any', label: 'Any other task: a list with ticks and a star', ground: true },
  ],
  shop: [
    { key: 'dice', label: 'A board game: two dice', ground: true },
    { key: 'moon', label: 'Stay up late: a sleepy moon and a clock', ground: true },
    { key: 'ice-cream', label: 'Ice cream: a cone with two scoops and a cherry', ground: true },
    { key: 'popcorn', label: 'A movie: a box of popcorn', ground: true },
    { key: 'cupcake', label: 'A sweet treat: a cupcake with a cherry', ground: true },
    { key: 'paint', label: 'Paint: a paint palette and a brush', ground: true },
    { key: 'pizza', label: 'Pick dinner: a slice of pizza', ground: true },
    { key: 'fort', label: 'Fort night: a blanket fort with a flag', ground: true },
    { key: 'campfire', label: 'A campfire: logs, flames and a marshmallow', ground: true },
    { key: 'gift', label: 'A surprise: a wrapped present with a bow', ground: true },
    { key: 'kite', label: 'The park: a kite with a bow tail', ground: true },
    { key: 'any', label: 'Anything else: a golden ticket with a star', ground: true },
  ],
  wx: [
    { key: 'clear', label: 'Clear: a smiling sun', ground: true },
    { key: 'clear-night', label: 'Clear night: a crescent moon and stars', ground: true },
    { key: 'partly-cloudy', label: 'Partly cloudy: a sun behind a cloud', ground: true },
    { key: 'cloudy', label: 'Cloudy: two clouds', ground: true },
    { key: 'rain', label: 'Rain: a cloud with raindrops', ground: true },
    { key: 'storm', label: 'Storm: a dark cloud with lightning', ground: true },
    { key: 'snow', label: 'Snow: a cloud with snowflakes', ground: true },
    { key: 'fog', label: 'Fog: a cloud above three bands of mist', ground: true },
    { key: 'wind', label: 'Wind: curling gusts and a blown leaf', ground: true },
  ],
  mark: [
    { key: 'dinner', label: 'Dinner: a plate between a fork and a knife', ground: true },
    { key: 'countdown', label: 'Countdown: a calendar page with a star', ground: true },
    { key: 'timer', label: 'Timer: a stopwatch', ground: true },
    { key: 'note', label: 'The note: a pinned paper and a pen', ground: true },
  ],
};

/** The kit's lists as kitPicture reads them: KIT itself, or a test's own lists. */
export type KitLists = Readonly<Record<KitPlace, readonly KitEntry[]>>;

/**
 * A kit picture as it is drawn: the file it is served from and its words. Null
 * when the kit holds no such picture, or holds it only for the other ground.
 */
export function kitPicture(place: KitPlace, key: string, on: 'card' | 'ground' = 'card', kit: KitLists = KIT): { src: string; label: string } | null {
  const entry = kit[place].find((item) => item.key === key);
  if (!entry) return null;
  if (on === 'ground' && !entry.ground) return null;
  const folder = place === 'root' ? KIT_ROOT : `${KIT_ROOT}/${place}`;
  return { src: `${folder}/${key}${on === 'ground' ? '.ground' : ''}.svg`, label: entry.label };
}

/** The file a kit entry is served from, or null when the kit holds no such picture. */
export function kitSrc(place: KitPlace, key: string, on: 'card' | 'ground' = 'card'): string | null {
  return kitPicture(place, key, on)?.src ?? null;
}

/** Every file the kit should hold, relative to its root: what the sweep compares with the folder. */
export function kitFiles(): string[] {
  return (Object.keys(KIT) as KitPlace[]).flatMap((place) => KIT[place].flatMap((entry) => {
    const base = place === 'root' ? entry.key : `${place}/${entry.key}`;
    return entry.ground ? [`${base}.svg`, `${base}.ground.svg`] : [`${base}.svg`];
  }));
}
