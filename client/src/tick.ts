import './tick.css';

/**
 * The tick guard (smooth pass, CONTRACT.md §1.5 and §11). One guard per list of tick controls: a tap
 * saves only the control it landed on, the other controls stay as they were, and a second tap that lands where the
 * first one did inside a double tap's time sends nothing (ISC-59, ISC-63).
 *
 * A host holds it as `const [guard] = useState(() => new TickGuard(rerender, { serial: true }))` (harness-safe: the
 * constructor touches nothing outside itself), marks the control that is saving with
 * `data-saving={guard.saving(key) ? '' : undefined}`, and sends every tick through `guard.run`.
 */

/** The ids of the tick inventory (tools/ticks.ts INVENTORY), the corpus ISC-59 to ISC-63 and ISC-60's Decisions check
 *  read, for every type a TickGuard serves (§11.2). Same words, so Decisions, the probe and the code name one thing. */
export type TickType = 'task' | 'task-upnext' | 'habit' | 'task-step' | 'wall-task' | 'grocery' | 'prayer-request'
  | 'prayer-book' | 'prayer-gc' | 'training-meal' | 'training-movement' | 'margin-react' | 'shelf-study';

/** The types that paint before the server answers (ISC-61, ISC-62). ISA Decisions 2026-11-13 07:50 names grocery: it
 *  already shows checked before the answer on today's app. The study pill joins it (the fix5 ruling, run Decisions): it
 *  has always shown its new state at the tap, and the guard now puts it back when the save fails. Every other type
 *  waits for the server. */
export const TICK_AHEAD: ReadonlySet<TickType> = new Set<TickType>(['grocery', 'shelf-study']);

/** How long after an accepted tap a second tap at the same spot still counts as the same double tap. Phones settle a
 *  double tap in about 300 ms; the walk taps at 40, 120 and 250 ms; 500 ms is the longest common desktop setting. */
export const DOUBLE_TAP_MS = 500;
/** How far apart two taps of one double tap may land, in CSS px. A tick row is 84 px tall, so the row below a tapped
 *  one is never inside it, and a finger's wobble between the two taps of a double tap always is. */
export const SAME_SPOT_PX = 40;

/** Where a tap landed, in viewport CSS px. */
export type TapPoint = { readonly x: number; readonly y: number };

export type TickPlan<R> = {
  readonly key: string;                                   // one control, e.g. `task:${id}:${part}`
  readonly type: TickType;
  readonly write: () => Promise<R>;                       // through call or reportWrite, so it marks kept pages
  readonly ahead?: { readonly paint: () => void; readonly unpaint: () => void };  // used only when TICK_AHEAD has type
  /** Plain words: within 1 s of a failure (the key is free by then), and once at `timeoutMs` while the write is still
   *  out (TICK_TIMED_OUT, the key still saving; the write's own end follows, its answer or a second call). */
  readonly failed: (message: string) => void;
  /** After a successful write, with its answer: the host puts the saved state on screen here (applies the answer, or
   *  reads the page again and shows it). It runs while the key is still saving and a painted control still painted;
   *  the key frees, and a serial guard's queue moves on, only when it settles. So no tap can land on a control that
   *  still draws its state from before the save (fix6 ruling). A throw here is not a failed tick (the save landed):
   *  nothing is un-painted and `failed` is not called; the host says what it says for a failed read. */
  readonly landed?: (answer: R) => unknown;
  /** Where the tap landed (`tapPoint(event)`). With it, a second tap at the same spot inside DOUBLE_TAP_MS is refused
   *  even when what is under the finger now is another control: the row that slid up after the first tick. */
  readonly at?: TapPoint;
};

/** The point of a click, or undefined for a click a key made (Enter or Space: `detail` is 0 and the point is 0,0). */
export function tapPoint(event: { readonly clientX: number; readonly clientY: number; readonly detail?: number } | null | undefined): TapPoint | undefined {
  if (!event || event.detail === 0) return undefined;
  if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return undefined;
  return { x: event.clientX, y: event.clientY };
}

export const TICK_FAILED = 'That tick did not save. Try again.';
export const TICK_TIMED_OUT = 'Not saved yet. Still trying. Check the connection.';
const SERVER_FALLBACK = 'something went wrong';        // api.ts's words when an error answer carries no message

/** The words a failed tick shows. The server's own message when it refused the tick in words (a 4xx with a message);
 *  for anything else (no network, a 5xx, a broken answer) the guard's plain sentence, never "Failed to fetch". */
export function tickFailure(error: unknown): string {
  const status = typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined;
  const message = error instanceof Error ? error.message.trim() : '';
  if (typeof status === 'number' && status >= 400 && status < 500 && message && message !== SERVER_FALLBACK) return message;
  return TICK_FAILED;
}

/** The last tap any guard on the page accepted. One finger serves the whole page, so a list that changes height
 *  after its tick (Zone Mode's card becoming the finished card) cannot hand the second tap to another list. */
let lastTap: { owner: object; key: string; at: number; point?: TapPoint } | null = null;

const clock = (): number => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

export class TickGuard {
  private readonly busy = new Set<string>();
  private readonly serial: boolean;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly idleWaiters: Array<() => void> = [];

  /** onChange re-renders the host (a useState setter). serial: run plans one at a time in tap order. now: the clock a
   *  test hands in (default performance.now). */
  constructor(private readonly onChange: () => void,
    options?: { readonly serial?: boolean; readonly timeoutMs?: number; readonly now?: () => number }) {
    this.serial = options?.serial ?? false;
    this.timeoutMs = options?.timeoutMs ?? 8000;
    this.now = options?.now ?? clock;
  }

  /** True while that key's write is queued or in flight. */
  saving(key: string): boolean {
    return this.busy.has(key);
  }

  /** True when nothing this guard serves is queued or in flight: the host's poll may land its answer. */
  idle(): boolean {
    return this.busy.size === 0;
  }

  /** Resolves once nothing this guard serves is queued, in flight or landing (at once when idle). A screen whose other
   *  writes answer with the same record a tick changes sends them after this, so their answer already holds the tick. */
  whenIdle(): Promise<void> {
    if (this.busy.size === 0) return Promise.resolve();
    return new Promise((resolve) => { this.idleWaiters.push(resolve); });
  }

  /** Refuses, sending nothing, when `key` is already saving or the tap is the second tap of a double tap (ISC-63).
   *  Resolves the write's answer once its landing step has settled, or null when refused or failed (then unpaint + failed(words), and the host re-reads).
   *  A write still out at `timeoutMs` is not abandoned: the host is told TICK_TIMED_OUT once, and the key, the paint and
   *  a serial guard's queue are all held until the write itself settles. */
  run<R>(plan: TickPlan<R>): Promise<R | null> {
    if (this.busy.has(plan.key)) return Promise.resolve(null);
    const at = this.now();
    if (this.echoes(plan, at)) return Promise.resolve(null);
    lastTap = { owner: this, key: plan.key, at, point: plan.at };
    this.busy.add(plan.key);
    const ahead = TICK_AHEAD.has(plan.type) ? plan.ahead : undefined;
    ahead?.paint();
    this.onChange();
    const send = () => this.send(plan, ahead);
    const result = this.serial ? this.queue.then(send, send) : send();
    if (this.serial) this.queue = result;
    return result;
  }

  /** A second tap within DOUBLE_TAP_MS of the last accepted one, on the same control of this guard or at the same spot
   *  (a key names a control within its own guard: another list's guard may use the same words for another control).
   *  A refused tap at the same spot carries the window on, so a run of quick taps there stays one gesture. */
  private echoes(plan: Pick<TickPlan<unknown>, 'key' | 'at'>, at: number): boolean {
    const last = lastTap;
    if (!last || at - last.at > DOUBLE_TAP_MS || at < last.at) return false;
    const sameSpot = !!(last.point && plan.at && Math.hypot(last.point.x - plan.at.x, last.point.y - plan.at.y) <= SAME_SPOT_PX);
    if ((last.owner !== this || last.key !== plan.key) && !sameSpot) return false;
    last.at = at;
    return true;
  }

  /** A timeout is a notice, not a release (fix5 ruling): freeing the key or the serial queue while the write is still out
   *  would let a later write commit before it, and its list render without it. A hung request ends when the browser
   *  gives up on it. */
  private async send<R>(plan: TickPlan<R>, ahead: TickPlan<R>['ahead']): Promise<R | null> {
    let failure: string | null = null;
    try {
      // The 8 s notice is about the write alone: a landing step that reads slowly is not a save still out.
      const late = setTimeout(() => plan.failed(TICK_TIMED_OUT), this.timeoutMs);
      let answer: R;
      try {
        answer = await plan.write();
      } catch (error) {
        ahead?.unpaint();
        failure = tickFailure(error);
        return null;
      } finally {
        clearTimeout(late);
      }
      try {
        await plan.landed?.(answer);
      } catch {
        // The save landed; only showing it failed. Every host's landing step reports its own read failures, so a throw
        // that reaches here has nothing left to say, and the guard must still free the key.
      }
      return answer;
    } finally {
      this.busy.delete(plan.key);
      // Told after the key is free, so the host's re-read from `failed` is not turned away as a save still out.
      if (failure !== null) plan.failed(failure);
      this.onChange();
      if (this.busy.size === 0) for (const resolve of this.idleWaiters.splice(0)) resolve();
    }
  }
}
