/**
 * The family's note on the wall, its one copy (run ISA
 * wall-kit F6: ISC-54, ISC-55, ISC-115).
 *
 * The note board and the slip on the home board read this one store, so the
 * slip shows a line the moment it is written, and a line still on its way is
 * never lost when the board closes. What the wall shows is the house's note
 * with every change it still owes the house laid on top: lines, undos, a clear
 * and its undo, in the order they were made.
 *
 * - Every change is owed the moment it is made (a line, the moment the finger
 *   lifts) and sent in order, one at a time, each under an id the wall chose,
 *   so the house takes a change sent twice as one. What is owed is also kept in
 *   the page's storage, so a reload, a restart or a power cut with the link
 *   down sends it when the page opens again.
 * - A change the house cannot hear (no link, a slow answer, the server
 *   restarting) waits and is sent again; one the house refuses for this screen
 *   (403: the screen is not on the wall's own networks) waits too and is never
 *   dropped; one the house says can never be saved (a full note, a malformed
 *   line) is dropped, said in words, and the house's note read again.
 * - An answer from the house replaces the note only when its revision is not
 *   older than the one shown, so an older read never puts back an older note.
 *
 * `createNoteBoard` is pure, with its house and its clock handed in, so the
 * tests drive it directly; `wallNoteBoard` is the wall's one copy.
 */
import { call, type OwleryNote } from '../../api.ts';
import { newNoteId, readNote, readStroke, type NoteState, type NoteStroke } from './ink.ts';

/** How long the wall offers Undo after a clear (ISC-55). */
export const UNDO_CLEAR_FOR = 10_000;
/** The longest wait between tries of a change the house did not hear. */
export const RETRY_AT_MOST = 30_000;
/** How long the wall waits for an answer to one change before trying again. */
export const ANSWER_WITHIN = 15_000;

export type NoteOp =
  | { kind: 'stroke'; id: string; stroke: NoteStroke }
  | { kind: 'undo'; id: string; stroke: string }
  | { kind: 'clear'; id: string }
  | { kind: 'unclear'; id: string; clear: string; was: NoteStroke[] };

/**
 * How saving stands, each told in words on the board: saved; saving (changes
 * on their way); waiting (the house did not answer, kept and tried again);
 * not-here (this screen may not write the note, kept); full; refused.
 */
export type NoteSaving = 'saved' | 'saving' | 'waiting' | 'not-here' | 'full' | 'refused';

export type NoteBoardState = {
  /** What the wall shows: the house's note with every owed change on top. */
  strokes: NoteStroke[];
  /** Changes not yet saved by the house. */
  owed: number;
  saving: NoteSaving;
  /** When the house's note last changed, as it said; null before it has said. */
  savedAt: string | null;
  /** The clear the wall's Undo can still take back, for UNDO_CLEAR_FOR after it. */
  cleared: { op: string; at: number; until: number } | null;
  /** True once the wall holds a note of the house's or a change of its own; until then the panel's copy is the note. */
  known: boolean;
};

/** An answer the house gave with a status: a refusal, never a lost link. */
export type NoteRefusal = { status: number; message: string };

export type NoteBoardDeps = {
  /** Send one change; resolves with the house's note after it. Rejects with a NoteRefusal, or anything else for a link that failed. */
  send: (op: NoteOp) => Promise<OwleryNote | null>;
  /** Read the house's note. */
  read: () => Promise<OwleryNote | null>;
  /** Keep what is owed where a reload finds it; never throws. */
  keep: (ops: readonly NoteOp[]) => void;
  /** What a reload finds owed. */
  kept: () => unknown;
  now: () => number;
  schedule: (run: () => void, ms: number) => number;
  cancel: (id: number) => void;
  newId: () => string;
};

export type NoteBoard = {
  state: () => NoteBoardState;
  subscribe: (listener: () => void) => () => void;
  /** A finished line: owed at once. */
  draw: (stroke: NoteStroke) => void;
  /** Undo: the clear, while its Undo is offered; else the last line. */
  undo: () => void;
  /** Clear the note. Its Undo is offered for UNDO_CLEAR_FOR. */
  clear: () => void;
  /** The note as the panel or a read carried it. */
  adopt: (note: OwleryNote | null | undefined) => void;
  /** Read the house's note now. */
  refresh: () => Promise<void>;
  stop: () => void;
};

const isRefusal = (error: unknown): error is NoteRefusal =>
  !!error && typeof error === 'object' && typeof (error as NoteRefusal).status === 'number';

/** Owed changes a reload found, checked: anything that is not a change is left out. */
export function readOwed(raw: unknown): NoteOp[] {
  if (!Array.isArray(raw)) return [];
  const out: NoteOp[] = [];
  for (const value of raw) {
    if (!value || typeof value !== 'object') continue;
    const op = value as Record<string, unknown>;
    if (typeof op.id !== 'string' || !op.id) continue;
    if (op.kind === 'stroke') {
      const stroke = readStroke(op.stroke);
      if (stroke && stroke.id === op.id) out.push({ kind: 'stroke', id: op.id, stroke });
    } else if (op.kind === 'undo' && typeof op.stroke === 'string') {
      out.push({ kind: 'undo', id: op.id, stroke: op.stroke });
    } else if (op.kind === 'clear') {
      out.push({ kind: 'clear', id: op.id });
    } else if (op.kind === 'unclear' && typeof op.clear === 'string' && Array.isArray(op.was)) {
      out.push({ kind: 'unclear', id: op.id, clear: op.clear, was: op.was.map(readStroke).filter((s): s is NoteStroke => s !== null) });
    }
  }
  return out;
}

/** One owed change laid on the note, as the house will make it. Laying a change twice changes nothing more. */
export function applyOp(strokes: readonly NoteStroke[], op: NoteOp): NoteStroke[] {
  switch (op.kind) {
    case 'stroke':
      return strokes.some((stroke) => stroke.id === op.stroke.id) ? (strokes as NoteStroke[]) : [...strokes, op.stroke];
    case 'undo':
      return strokes.filter((stroke) => stroke.id !== op.stroke);
    case 'clear':
      return [];
    case 'unclear':
      return op.was;
  }
}

export function createNoteBoard(deps: NoteBoardDeps): NoteBoard {
  let base: NoteState | null = null;
  /** The ops sent at least once: a clear among them may have landed though its answer was lost. */
  const sent = new Set<string>();
  let owed: NoteOp[] = readOwed(deps.kept());
  let saving: NoteSaving = owed.length ? 'saving' : 'saved';
  /** The clear whose Undo is offered, and what the note held before it. */
  let cleared: { op: string; at: number; until: number; was: NoteStroke[] } | null = null;
  let clearedTimer: number | null = null;
  let inFlight: NoteOp | null = null;
  let retryTimer: number | null = null;
  let tries = 0;
  let stopped = false;
  const listeners = new Set<() => void>();

  const compute = (): NoteBoardState => {
    let strokes = base?.strokes ?? [];
    for (const op of owed) strokes = applyOp(strokes, op);
    return {
      strokes,
      owed: owed.length,
      saving,
      savedAt: base?.updated_at ?? null,
      cleared: cleared ? { op: cleared.op, at: cleared.at, until: cleared.until } : null,
      known: base !== null || owed.length > 0,
    };
  };
  let state = compute();
  const changed = () => {
    state = compute();
    for (const listener of [...listeners]) listener();
  };

  /** Take the house's note when it is not older than the one held. */
  const take = (raw: OwleryNote | null | undefined): boolean => {
    const next = readNote(raw);
    if (!next || (base && next.rev < base.rev)) return false;
    base = next;
    return true;
  };

  const later = (ms: number) => {
    if (retryTimer !== null || stopped) return;
    retryTimer = deps.schedule(() => {
      retryTimer = null;
      void pump();
    }, ms);
  };

  const pump = async (): Promise<void> => {
    if (stopped || inFlight || retryTimer !== null) return;
    const op = owed[0];
    if (!op) return;
    inFlight = op;
    sent.add(op.id);
    let again = true;
    try {
      const answer = await deps.send(op);
      if (stopped) return;
      owed = owed.filter((one) => one !== op);
      deps.keep(owed);
      take(answer);
      tries = 0;
      saving = owed.length ? 'saving' : 'saved';
    } catch (error) {
      if (stopped) return;
      if (isRefusal(error) && error.status === 403) {
        // This screen may not write the note: keep every change, say so, try again now and then.
        saving = 'not-here';
        later(RETRY_AT_MOST);
        again = false;
      } else if (isRefusal(error) && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
        // The house will never save this one: drop it, say why, and read what the house holds.
        owed = owed.filter((one) => one !== op);
        deps.keep(owed);
        saving = /full/i.test(error.message) ? 'full' : 'refused';
        void refresh();
      } else {
        // Not heard: keep it, and try again, waiting longer each time.
        saving = 'waiting';
        tries += 1;
        later(Math.min(RETRY_AT_MOST, 1000 * 2 ** Math.min(tries, 5)));
        again = false;
      }
    } finally {
      inFlight = null;
    }
    changed();
    if (again) void pump();
  };

  const owe = (op: NoteOp) => {
    owed = [...owed, op];
    deps.keep(owed);
    saving = 'saving';
    changed();
    void pump();
  };

  const endClearOffer = () => {
    if (clearedTimer !== null) deps.cancel(clearedTimer);
    clearedTimer = null;
    cleared = null;
  };

  const refresh = async (): Promise<void> => {
    try {
      const answer = await deps.read();
      if (!stopped && take(answer)) changed();
    } catch {
      // Not heard: the panel's next read brings the note.
    }
  };

  void pump();

  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    draw(stroke) {
      if (stopped) return;
      // A line written after a clear keeps the clear: Undo now takes back that line.
      endClearOffer();
      owe({ kind: 'stroke', id: stroke.id, stroke });
    },
    undo() {
      if (stopped) return;
      if (cleared) {
        const offer = cleared;
        endClearOffer();
        const waiting = owed.findIndex((op) => op.kind === 'clear' && op.id === offer.op);
        if (waiting >= 0 && !sent.has(offer.op)) {
          // The clear never left the wall: forget it, and nothing is sent.
          owed = owed.filter((_, index) => index !== waiting);
          deps.keep(owed);
          saving = owed.length ? 'saving' : 'saved';
          changed();
          return;
        }
        owe({ kind: 'unclear', id: deps.newId(), clear: offer.op, was: offer.was });
        return;
      }
      const last = state.strokes.at(-1);
      if (!last) return;
      owe({ kind: 'undo', id: deps.newId(), stroke: last.id });
    },
    clear() {
      if (stopped || state.strokes.length === 0) return;
      const at = deps.now();
      const op = deps.newId();
      endClearOffer();
      cleared = { op, at, until: at + UNDO_CLEAR_FOR, was: state.strokes };
      clearedTimer = deps.schedule(() => {
        clearedTimer = null;
        cleared = null;
        changed();
      }, UNDO_CLEAR_FOR);
      owe({ kind: 'clear', id: op });
    },
    adopt(note) {
      if (!stopped && take(note)) changed();
    },
    refresh,
    stop() {
      stopped = true;
      listeners.clear();
      if (retryTimer !== null) deps.cancel(retryTimer);
      if (clearedTimer !== null) deps.cancel(clearedTimer);
      retryTimer = null;
      clearedTimer = null;
    },
  };
}

// ── the wall's one copy ───────────────────────────────────────────────────────

const NOTE_ROUTE = '/api/panel/m/owlery/note';
/** Where the wall keeps changes it still owes the house, so a reload sends them. */
const OWED_KEY = 'burrow.wall.note.owed';

/** The body each change sends: exactly what the house's route reads. */
export function opRequest(op: NoteOp): { path: string; body: Record<string, unknown> } {
  switch (op.kind) {
    case 'stroke':
      return { path: `${NOTE_ROUTE}/strokes`, body: { id: op.stroke.id, p: op.stroke.p, c: op.stroke.c, w: op.stroke.w } };
    case 'undo':
      return { path: `${NOTE_ROUTE}/undo`, body: { stroke: op.stroke } };
    case 'clear':
      return { path: `${NOTE_ROUTE}/clear`, body: { id: op.id } };
    case 'unclear':
      return { path: `${NOTE_ROUTE}/unclear`, body: { id: op.id, clear: op.clear } };
  }
}

async function sendToHouse(op: NoteOp): Promise<OwleryNote | null> {
  const { path, body } = opRequest(op);
  try {
    const answer = await call<{ note: OwleryNote | null }>(path, {
      method: 'POST',
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ANSWER_WITHIN),
    });
    return answer.note;
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number') throw { status, message: (error as Error).message } satisfies NoteRefusal;
    throw error;
  }
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

let wallBoard: NoteBoard | null = null;

/** The wall's one note: created the first time the slip or the board asks, and kept for the life of the page. */
export function wallNoteBoard(): NoteBoard {
  wallBoard ??= createNoteBoard({
    send: sendToHouse,
    read: async () => (await call<{ note: OwleryNote | null }>(NOTE_ROUTE, { signal: AbortSignal.timeout(ANSWER_WITHIN) })).note,
    keep(ops) {
      try {
        const store = storage();
        if (!store) return;
        if (ops.length) store.setItem(OWED_KEY, JSON.stringify(ops));
        else store.removeItem(OWED_KEY);
      } catch {
        // Storage refused: what is owed is still sent from memory.
      }
    },
    kept() {
      try {
        const raw = storage()?.getItem(OWED_KEY);
        return raw ? JSON.parse(raw) : [];
      } catch {
        return [];
      }
    },
    now: Date.now,
    schedule: (run, ms) => window.setTimeout(run, ms),
    cancel: (id) => window.clearTimeout(id),
    newId: () => newNoteId(),
  });
  return wallBoard;
}
