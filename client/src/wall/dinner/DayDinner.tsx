/**
 * One day's dinner on the Week page and the front page (run ISA
 * wall-kit F10, ISC-92): lane D10's file, imported by lanes C and F.
 *
 * It draws the word Dinner and the dish on one line in the type of the box it
 * sits in, `on` naming the ink scale (`card` on a cream card, `ground` on the
 * jewel ground), and ends a dish too long for its box in an ellipsis. A day
 * with no dinner draws nothing. The mark is the kit's painted `mark/dinner`
 * for that same ground, drawn by KitPicture in its 28 px box; when the kit
 * holds no such picture the box stays empty, never a glyph. A lane that lays
 * the dish out its own way (the front page's headline) reads it with `dinnerOn`.
 */
import type { GroceryDinner } from '../../api.ts';
import { KitPicture } from '../kit/KitPicture.tsx';
import type { KitLists } from '../kit/kit.ts';
import { dinnerOn } from './dinner.ts';
import './wall-dinner.css';

export const READY: boolean = true;

/** `kit` is the kit's lists, a test's own in a test. */
export type DayDinnerProps = { dinner: GroceryDinner[] | undefined; day: string; on: 'card' | 'ground'; kit?: KitLists };

export function DayDinner({ dinner, day, on, kit }: DayDinnerProps) {
  const dish = dinnerOn(dinner, day);
  if (!dish) return null;
  return (
    <span className="wall-day-dinner" data-on={on} data-dinner={day}>
      <span className="wall-day-dinner-mark" aria-hidden="true"><KitPicture place="mark" name="dinner" on={on} size={28} kit={kit} /></span>
      <span className="wall-day-dinner-word">Dinner</span>
      <span className="wall-day-dinner-dish">{dish}</span>
    </span>
  );
}
