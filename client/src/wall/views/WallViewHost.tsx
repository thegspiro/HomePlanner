/**
 * What the wall's three doors open (run ISA burrow-wall-command-center, F2):
 * THE DAY, FAMILY and THE HOUSE, each filling the 1920x1080 stage with one Home
 * control, hosting the Burrow's existing wall sections rather than redrawing
 * them. `WALL_BLOCK_PLACES` in the contract says which block sits behind which
 * door; `WALL_DOOR_BLOCKS` below is the same list, read from it, so a block the
 * contract moves moves here too.
 *
 * `useWallAutoView` is the wall's own clock on top of the shell's view: the idle
 * return (ISC-31) and Zone Mode's hold (ISC-85).
 */
import { useEffect, useRef } from 'react';
import { api } from '../../api.ts';
import { WALL_BLOCK_PLACES, type WallAutoViewArgs, type WallDoor, type WallPanel, type WallViewHostProps } from '../contract.ts';
import { createWallAutoView, type WallAutoView } from './auto-view.ts';
import { WallDayDoor } from './WallDayDoor.tsx';
import { shareWallZone, WallFamily } from './WallFamily.tsx';
import { WallHouse } from './WallHouse.tsx';
import { WallNote } from '../note/WallNote.tsx';
import { wallNoteUse } from '../note/use.ts';
import '../wall-views.css';

/** The /api/panel blocks each door hosts, from the contract. */
export function wallDoorBlocks(door: WallDoor): string[] {
  return Object.entries(WALL_BLOCK_PLACES).filter(([, places]) => places.includes(door)).map(([block]) => block);
}

/**
 * What a door is handed before the house has first answered: no block. The
 * door still opens, starts its own reads (THE DAY's month, THE HOUSE's Map,
 * the house list) and says in its own words what it does not have, and the
 * first panel fills the rest in (ISC-197). No door reads `today`.
 */
const NO_PANEL: WallPanel = { today: '', blocks: {} };

export function WallViewHost({ view, panel: given, panelAsked = 0, houseAnswer, reload, onHome, focusPerson, onMemories, under = false }: WallViewHostProps) {
  const panel = given ?? NO_PANEL;
  return (
    <div className={`wall-view wall-view-${view}`} data-wall-view-root={view} data-wall-blocks={view === 'note' ? '' : wallDoorBlocks(view).join(' ')} inert={under}>
      {view === 'note' ? (
        // The family's note board (lane E): a view with no door, opened from the note on the home board.
        <WallNote panel={panel} reload={reload} onHome={onHome} />
      ) : view === 'day' ? (
        <WallDayDoor panel={panel} onHome={onHome} onMemories={onMemories} />
      ) : view === 'family' ? (
        <WallFamily panel={panel} panelAsked={panelAsked} reload={reload} onHome={onHome} focusPerson={focusPerson} />
      ) : (
        // THE HOUSE draws its own bar, so its Home wipes the Map's ink before the board returns (ISC-2).
        <WallHouse panel={panel} panelAsked={panelAsked} answer={houseAnswer} onHome={onHome} />
      )}
    </div>
  );
}

/**
 * The idle return and Zone Mode's hold, called by the shell on every render.
 * A finger anywhere on the wall restarts the untouched count, and the note
 * board is left only once its own note-in-use says it is free (note/use.ts).
 */
export function useWallAutoView({ view, setView, patActive }: WallAutoViewArgs): void {
  const go = useRef(setView);
  go.current = setView;
  const auto = useRef<WallAutoView | null>(null);
  useEffect(() => {
    const controller = createWallAutoView({
      now: Date.now,
      schedule: (run, ms) => window.setTimeout(run, ms),
      cancel: (timer) => window.clearTimeout(timer),
      loadZone: api.panelZoneMode,
      go: (next) => go.current(next, null),
      // The note board stays while it is written on and for 90 s after its last line (ISC-116).
      stay: (shown) => (shown === 'note' ? wallNoteUse().stayFor() : 0),
    });
    auto.current = controller;
    shareWallZone(controller);
    const touch = () => controller.touch();
    const events = ['pointerdown', 'touchstart', 'keydown', 'wheel'] as const;
    for (const name of events) window.addEventListener(name, touch, { capture: true, passive: true });
    return () => {
      for (const name of events) window.removeEventListener(name, touch, { capture: true });
      controller.stop();
      auto.current = null;
      shareWallZone(null);
    };
  }, []);
  useEffect(() => {
    auto.current?.update({ view, patActive });
  }, [view, patActive]);
}
