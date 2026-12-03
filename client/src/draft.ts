// A field the server fills and the person may change: the one way a screen holds an unsaved change (smooth pass,
// the re-read fix).
//
// Since the smooth pass a revisited screen paints at once from its kept copy and re-reads behind it, so a person can
// start typing before the fresh answer lands. A screen that copied the server's value into its field state and copied
// every answer in again threw the typing away. The rule here: a screen keeps the server's answer as it always has and,
// beside it, ONLY the person's change, never a copy of the server's value. What the field shows is worked out on every
// render: the change while there is one, otherwise the server's value as it stands now. So no answer to any read (the
// mount re-read behind a kept copy, a poll, a return to the tab, a re-read after a write) can replace what the person
// typed, and a field the person never touched follows every answer.
//
// A change is an object, so "changed since it was sent" is an identity check: every keystroke makes a new one. Pure,
// no React, nothing at import time.

/** The person's unsaved change to one field, or null while the field shows the server's value. */
export type Edit<T> = { readonly value: T } | null;

/** The person changed the field to `value`. */
export function edited<T>(value: T): { readonly value: T } {
  return { value };
}

/** What the field shows: the person's change while there is one, otherwise the server's value as it stands now. */
export function shown<T>(edit: Edit<T>, server: T): T {
  return edit === null ? server : edit.value;
}

/**
 * After a save that sent `sent` succeeded (and the screen holds the server's answer to it): the field follows the
 * server again, unless the person changed it while the save was in flight, in which case that newer change stays.
 */
export function afterSave<T>(current: Edit<T>, sent: Edit<T>): Edit<T> {
  return current === sent ? null : current;
}

/** A form whose fields the server fills: only the fields the person changed, laid over the server's record. */
export type FieldEdits<R extends object> = Edit<Partial<R>>;

/** The person changed one field of the form; the other changes stand. */
export function editedField<R extends object, K extends keyof R>(edit: FieldEdits<R>, key: K, value: R[K]): FieldEdits<R> {
  return edited({ ...(edit?.value ?? {}), [key]: value } as Partial<R>);
}

/** The form as shown: the server's record with the person's changed fields over it. */
export function shownFields<R extends object>(edit: FieldEdits<R>, server: R): R {
  return edit === null ? server : { ...server, ...edit.value };
}

/**
 * For a form a screen holds as plain values, where an answer fills fields the person may already have changed (last
 * time's numbers into an open sheet, a save's answer into the next entry): each field of `next` lands only where
 * `current` still holds what `base` held when the request went out. Prefer the edit overlay above for a field the
 * server keeps; this is for an answer that proposes values once.
 */
export function fillUnchanged<R extends Record<string, unknown>>(current: R, base: R, next: R): R {
  const out = { ...current };
  for (const key of Object.keys(next) as Array<keyof R>) {
    if (Object.is(current[key], base[key])) out[key] = next[key];
  }
  return out;
}

/** One change per row (a person, a device): a row that is absent shows the server's value. */
export type Edits<T> = Readonly<Record<string, { readonly value: T }>>;

/** What row `key`'s field shows. */
export function shownAt<T>(edits: Edits<T>, key: string, server: T): T {
  return Object.prototype.hasOwnProperty.call(edits, key) ? edits[key]!.value : server;
}

/** The person changed row `key`'s field. */
export function editedAt<T>(edits: Edits<T>, key: string, value: T): Edits<T> {
  return { ...edits, [key]: edited(value) };
}

/** Row `key`'s change, or null. */
export function editAt<T>(edits: Edits<T>, key: string): Edit<T> {
  return Object.prototype.hasOwnProperty.call(edits, key) ? edits[key]! : null;
}

/** As `afterSave`, for one row: the row follows the server again unless it was changed after `sent` was taken. */
export function afterSaveAt<T>(edits: Edits<T>, key: string, sent: Edit<T>): Edits<T> {
  if (editAt(edits, key) !== sent || !Object.prototype.hasOwnProperty.call(edits, key)) return edits;
  const next = { ...edits };
  delete next[key];
  return next;
}

// ── a read that began before a save ──────────────────────────────────────────────────────────────────────────────
//
// A person can save on a screen whose mount read is still out (the screen painted a kept copy). If the save answers
// first, the field follows the server again; if that older read then lands, it puts back what the server held before
// the save, and a second Save would write the old value over the new one. So a screen counts its own successful saves,
// and an answer to a read sent before the latest of them never lands: the read is sent again. The kept store does the
// same for every read through `call` whose address a write marks; the screen keeps its own count so it does not rest
// on a rule in another file, and so a read outside `call` is covered too.

/** A screen's successful saves, counted (a `useRef(0)`). */
export type Saves = { current: number };

/** A save succeeded: every read sent before now is older than what the screen shows. Call it straight after the
 *  write's answer, before anything else is awaited. */
export function saveLanded(saves: Saves): void {
  saves.current += 1;
}

/** The answer to a read still overtaken by saves after three sends (as `call` gives up on a read a write keeps
 *  overtaking): the screen says it could not open and keeps what it shows. */
export class OvertakenReadError extends Error {
  constructor() { super('That page changed while it was opening. Try again.'); }
}

/** Runs `read`, and runs it again while a save succeeded during it, so its caller only ever gets an answer to a read
 *  sent after the screen's last successful save. At most three sends. */
export async function readSince<T>(saves: Saves, read: () => Promise<T>): Promise<T> {
  for (let sends = 1; ; sends += 1) {
    const at = saves.current;
    const answer = await read();
    if (saves.current === at) return answer;
    if (sends >= 3) throw new OvertakenReadError();
  }
}
