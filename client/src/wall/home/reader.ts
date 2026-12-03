import { createAnswerOrder } from '../../answer-order.ts';
import type { WallPanel } from '../contract.ts';
import { houseDay } from './header.ts';

/**
 * The wall reads GET /api/panel this often. ISC-20 says a tick made elsewhere
 * shows within 60 seconds, so the gap between reads leaves room for the answer
 * itself: Bun drops a request after 10 s, so 45 + 10 stays under 60.
 */
export const PANEL_POLL_MS = 45_000;
/** A read with no answer by now is a failed read (Bun itself drops a quiet request at 10 s). */
export const PANEL_READ_TIMEOUT_MS = 10_000;

/**
 * The shell's one reader of GET /api/panel. A failed read is never swallowed
 * in silence: the reader keeps when the house last answered, and the header
 * turns that into words after five minutes (ISC-92). A read that fails keeps
 * the last good answer on screen.
 */
export type PanelReader = {
  /** Read once now; resolves after a good answer has been applied, or after a failure is recorded. */
  read: () => Promise<void>;
  /** When the house last answered; null until it first has. */
  heardAt: () => number | null;
  /**
   * The house accepted a command that changed what the wall shows (play or
   * pause on the Music card): every read already out may hold the panel from
   * before it, so none of them is applied. Reads asked after this are.
   */
  mark: () => void;
  /** Read again every PANEL_POLL_MS until the returned stop is called. */
  start: (schedule: (run: () => void, ms: number) => number, cancel: (id: number) => void) => () => void;
};

/**
 * The blocks that hold one house day: its events, its task board, its reading
 * and who has read it, and its Pensieve photos (taken on this date in earlier
 * years, captioned "On this day").
 */
export const DAY_BLOCKS = ['calendar', 'tasks', 'devotions', 'pensieve'] as const;

type Blocks = WallPanel['blocks'];
/**
 * The fields that hold one house day inside blocks that do not (run ISA
 * wall-kit ISC-133): the dinners, counted from the panel's
 * `today`, ride the grocery block, and the weather the Map's. Withholding the
 * whole block would blank the grocery count and THE HOUSE, so only the field
 * goes. The weather goes whole: its forecast is counted from `today`, and a
 * reading from another house day is hours old in any case (ISC-32).
 * Countdowns and Burrow Koin ride the calendar and tasks blocks, and the faces
 * and the front page the Pensieve block, all withheld whole above; the Week
 * page reads its own week.
 */
export const DAY_FIELDS = {
  grocery: ['dinner'],
  map: ['weather'],
} as const satisfies { [K in keyof Blocks]?: readonly (keyof NonNullable<Blocks[K]>)[] };

/**
 * The panel as every consumer receives it (ISC-178). The house builds every
 * block for the one instant it sends as `today`; when that instant's house
 * day is not the header's (the wall lost the house overnight, or the first
 * read after midnight has not landed), the day's blocks and the day's fields
 * (DAY_FIELDS) are withheld, so the home cards and the doors say in their own
 * words that they do not have them rather than showing another day's as
 * today's. Every other block and field passes.
 *
 * A withheld Pensieve block leaves no photo to open: the home photo card and
 * THE DAY's photo pane draw their words-only fallback, which is not a control,
 * and WallPage.tsx opens the memories viewer only on a photo found in this
 * panel's slides, so yesterday's photos never reach the viewer either.
 */
export function todaysPanel(panel: WallPanel | null, now: Date): WallPanel | null {
  if (!panel || houseDay(new Date(panel.today)) === houseDay(now)) return panel;
  const blocks = { ...panel.blocks };
  for (const id of DAY_BLOCKS) delete blocks[id];
  for (const [id, fields] of Object.entries(DAY_FIELDS) as [keyof Blocks, readonly string[]][]) {
    const block = blocks[id];
    // A block that carries none of its day fields is handed on as it came, the same object.
    if (!block || typeof block !== 'object' || !fields.some((field) => field in block)) continue;
    const kept: Record<string, unknown> = { ...block };
    for (const field of fields) delete kept[field];
    (blocks as Record<string, unknown>)[id] = kept;
  }
  return { ...panel, blocks };
}

export function createPanelReader(deps: {
  /** One GET /api/panel; `signal` aborts when the read runs out of time, so its request does not stay open. */
  load: (signal: AbortSignal) => Promise<WallPanel>;
  /** Show a read's answer; `asked` is when it was asked, on the page's answer-order count (answer-order.ts). */
  apply: (panel: WallPanel, asked: number) => void;
  now: () => number;
  onHeard?: (at: number) => void;
  /** How long one read may wait for its answer; PANEL_READ_TIMEOUT_MS unless a test shortens it. */
  timeoutMs?: number;
}): PanelReader {
  let heard: number | null = null;
  // Every read is numbered as it goes out (answer-order.ts) and goes out at
  // once, even with another read in flight, so the read after a save never
  // waits behind a poll (ISC-19). Whatever order the answers land in, one
  // asked before what is on screen is never shown; a command the house
  // accepted (mark) is the other newer state a read already out can predate.
  const order = createAnswerOrder();
  const read = async (): Promise<void> => {
    // A read that never answers counts as a failure after PANEL_READ_TIMEOUT_MS,
    // so one hung request cannot hold every later read behind it. Its signal
    // aborts then too: a loader that hands it to fetch closes the request, so
    // hung requests do not pile up on the connection.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const asked = order.ask();
    const cancel = new AbortController();
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        cancel.abort();
        reject(new Error('The house did not answer in time.'));
      }, deps.timeoutMs ?? PANEL_READ_TIMEOUT_MS);
    });
    try {
      const panel = await Promise.race([deps.load(cancel.signal), timeout]);
      // A panel is blocks and the instant they were built for: an answer the
      // day filter (todaysPanel) cannot read is not one, and the last good
      // board stays.
      if (!panel || typeof panel !== 'object' || typeof panel.blocks !== 'object' || panel.blocks === null
        || typeof panel.today !== 'string' || Number.isNaN(Date.parse(panel.today))) {
        throw new Error('The house answered with something that is not the wall.');
      }
      // The house answered either way; only an answer asked after the last
      // accepted command is shown.
      if (order.show(asked)) deps.apply(panel, asked);
      heard = deps.now();
      deps.onHeard?.(heard);
    } catch {
      // Recorded by not moving `heard`; the header says so after five minutes.
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    read,
    heardAt: () => heard,
    mark: order.mark,
    start(schedule, cancel) {
      let live = true;
      let id = 0;
      // The next read is scheduled as this one starts, so a slow answer never
      // stretches the gap between reads past PANEL_POLL_MS (ISC-20).
      const tick = () => {
        if (!live) return;
        id = schedule(tick, PANEL_POLL_MS);
        void read();
      };
      id = schedule(tick, PANEL_POLL_MS);
      return () => { live = false; cancel(id); };
    },
  };
}
