/**
 * The dogs on one floor of the wall's Map (parent ISC-347): never teleporting. The family Map's
 * own floor-transfer machine (Map.tsx useMapDogFloorTransfer) decides what this floor shows, and
 * the family Map's own CSS moves it (map-batch.css):
 *
 * - a new room on the same floor keeps the same pair on screen, and `.map-dog-pair-drift` lingers,
 *   then moves it there on left and top, and it arrives;
 * - a move to the other floor shows the pair leaving its old room on this floor
 *   (`.map-dog-transfer-departing`) for MAP_DOG_FLOOR_TRANSFER_MS, while the other floor waits,
 *   then arrives there (`.map-dog-transfer-arriving`).
 *
 * The outer element carries the ink's own fade (wall-map-floor.css animates `.wmf-dogs`), so the
 * transfer's fade rides an inner wrapper and the two animations never replace each other.
 * WallMapFloor stays free of hooks; this is the one part of a floor that remembers.
 */
import type { ReactElement } from 'react';
import { useMapDogFloorTransfer, type MapDogTarget } from '../../screens/Map.tsx';
import { DogsGlyph } from './glyphs.tsx';
import './wall-map-dogs.css';
import type { DogSpot } from './marks.ts';

export function WallMapDogs({ floor, spot, targetSpot }: { floor: 1 | 2; spot: DogSpot | null; targetSpot?: DogSpot | null }): ReactElement | null {
  const active = spot ?? targetSpot ?? null;
  const target: MapDogTarget | null = active
    ? { room: active.room, roomLabel: active.roomLabel, floor: active.floor, x: active.x, y: active.y, mode: active.mode, sleeping: !active.awake }
    : null;
  const transfer = useMapDogFloorTransfer(target, floor);
  const shown = transfer.shown;
  if (!shown) return null;
  const awake = !shown.sleeping;
  return (
    <div className="wmf-dogs map-dog-pair-drift" data-wmf-dogs={shown.room} style={{ left: shown.x, top: shown.y }}
      role="img" aria-label={`Biscuit and Pip are ${awake ? 'awake' : 'resting'} in the ${shown.roomLabel}`}>
      <div className={`wmf-dogs-move map-dog-transfer-${transfer.phase}`}>
        <DogsGlyph awake={awake} />
        <span className="wmf-ribbon" aria-hidden="true">{awake ? 'awake' : 'resting'}</span>
      </div>
    </div>
  );
}
