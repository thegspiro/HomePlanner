import type { DB } from '../db.ts';
import { decodeMarker } from './marker.ts';
import type { ExportFile, RestorePeople, RestorePerson } from '../module.ts';

/**
 * Shared pieces of every module's restore (#113): the people lookup and the
 * row checks most readers use. Imports no module and not the registry, so a
 * module can import it without a cycle.
 */

/** The lookup a module's restore receives, over people already written to `users`. */
export function restorePeople(db: DB, list: readonly RestorePerson[]): RestorePeople {
  return {
    list,
    byUsername(username) {
      if (typeof username !== 'string') return undefined;
      return db
        // guests: export/restore/migration: a restore resolves the people its export names
        .query<{ id: string }, [string]>('SELECT id FROM users WHERE username = ?')
        .get(username)?.id;
    },
    byName: (name) => restoredUserId(db, name),
    hasId(id): id is string {
      if (typeof id !== 'string') return false;
      return db
        // guests: export/restore/migration: a restore resolves the people its export names
        .query<{ one: number }, [string]>('SELECT 1 AS one FROM users WHERE id = ?')
        .get(id) !== null;
    },
  };
}

/** `RestorePeople.byName`: null stays null; a bad value or an unknown name is undefined. */
function restoredUserId(db: DB, name: unknown): string | null | undefined {
  if (name === null) return null;
  if (typeof name !== 'string' || !name.trim()) return undefined;
  return db
    // guests: export/restore/migration: a restore resolves the people its export names
    .query<{ id: string }, [string]>('SELECT id FROM users WHERE name = ?')
    .get(name)?.id;
}

/** Everyone in `users`, for a restore that runs without people.md in hand (the drill's per-module entry points). */
export function peopleInDb(db: DB): RestorePeople {
  const list = db
    // guests: export/restore/migration: a restore resolves the people its export names
    .query<Omit<RestorePerson, 'originalName'>, []>('SELECT id, name, username, role FROM users ORDER BY sort, name, id')
    .all()
    .map((person) => ({ ...person, originalName: person.name }));
  return restorePeople(db, list);
}

/**
 * The names directly inside `<id>/`, sorted, and whether each is one plain
 * file: the shape `readdirSync(dir, { withFileTypes: true })` gave a restore
 * that read its folder from disk. A nested path names its folder, not a file.
 */
export function folderEntries(files: readonly ExportFile[], id: string): { name: string; isFile: boolean }[] {
  const entries = new Map<string, boolean>();
  for (const file of files) {
    const rest = file.path.slice(id.length + 1);
    const slash = rest.indexOf('/');
    const name = slash === -1 ? rest : rest.slice(0, slash);
    entries.set(name, !entries.has(name) && slash === -1 && typeof file.content === 'string');
  }
  return [...entries].map(([name, isFile]) => ({ name, isFile })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * The one of `fileSets` (each sorted) that `<id>/` holds exactly, every entry
 * a plain file; anything else is refused as `<id> export is incomplete`,
 * naming what the folder does hold.
 */
export function completeFolder(
  id: string,
  entries: readonly { name: string; isFile: boolean }[],
  ...fileSets: readonly string[][]
): string[] {
  const actual = entries.map(({ name }) => name);
  const matched = entries.every((entry) => entry.isFile)
    ? fileSets.find((wanted) =>
      actual.length === wanted.length && actual.every((name, index) => name === wanted[index]))
    : undefined;
  if (!matched) throw new Error(`${id} export is incomplete: found ${actual.join(', ') || 'nothing'}`);
  return matched;
}

/** The text of one export file, or undefined when the export has none at that path. */
export function fileText(files: readonly ExportFile[], path: string): string | undefined {
  return files.find((file) => file.path === path)?.content;
}

/**
 * A JSON file of object rows: valid JSON, an array, and every row an object
 * that is not an array. Each refusal names the file (`path`), and a bad row
 * its index.
 */
export function jsonRows(content: string | undefined, path: string): Record<string, unknown>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content!);
  } catch {
    throw new Error(`${path} must contain valid JSON`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${path} must contain an array`);
  return parsed.map((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error(`${path} row ${index} is malformed`);
    }
    return row as Record<string, unknown>;
  });
}

/**
 * A JSON file that must hold an array, its rows unchecked: the older readers
 * check each row as they write it. Invalid JSON surfaces as `JSON.parse`'s
 * own error, not one naming the file, as those readers always did.
 */
export function jsonArray(content: string, path: string): unknown[] {
  const parsed: unknown = JSON.parse(content);
  if (!Array.isArray(parsed)) throw new Error(`${path} must contain an array`);
  return parsed;
}

/**
 * The decoded rows of one export file's `<!-- <prefix>:<marker> -->` lines,
 * in file order (school, training). Every line that starts `<!-- <prefix>:`
 * must be exactly one marker: one that is not refuses the whole file with
 * `malformed` before any row is decoded, never skipped. A marker whose value
 * does not decode refuses with `undecodable(index)`.
 */
export function markerRows(
  content: string,
  prefix: string,
  malformed: string,
  undecodable: (index: number) => string = () => malformed,
): Record<string, unknown>[] {
  const markers = [...content.matchAll(new RegExp(`^<!-- ${prefix}:([A-Za-z0-9_-]+) -->$`, 'gm'))];
  const starts = content.match(new RegExp(`^<!-- ${prefix}:`, 'gm'))?.length ?? 0;
  if (markers.length !== starts) throw new Error(malformed);
  return markers.map((match, index) => decodeMarker(match[1]!, undecodable(index)));
}

/**
 * The same rows checked one line at a time (grocery, chores): each line that
 * claims a marker must be exactly one and decode, and the first that fails is
 * refused as `malformed(index)`. A line claims a marker when it starts with
 * `<!-- <prefix>:`, or with `anywhere` (chores) when it contains it at all.
 */
export function markerRowsByLine(
  content: string,
  prefix: string,
  malformed: (index: number) => string,
  claim: 'start' | 'anywhere' = 'start',
): Record<string, unknown>[] {
  const opening = `<!-- ${prefix}:`;
  const marker = new RegExp(`^<!-- ${prefix}:([A-Za-z0-9_-]+) -->$`);
  return content
    .split(/\r?\n/)
    .filter((line) => (claim === 'anywhere' ? line.includes(opening) : line.startsWith(opening)))
    .map((line, index) => {
      const match = line.match(marker);
      if (!match) throw new Error(malformed(index));
      return decodeMarker(match[1]!, malformed(index));
    });
}

/*
 * Text rules. The modules' copies drifted, and a restore that starts
 * accepting or refusing different text is a behaviour change, so each rule
 * keeps its own name: blank means empty after trimming, empty means ''.
 */

/** Text with something in it besides whitespace. */
export function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Text of at least one character, whitespace counting (school). */
export function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** null, or any text at all, '' included. */
export function textOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

/** null, or non-blank text. */
export function nonBlankTextOrNull(value: unknown): value is string | null {
  return value === null || nonBlank(value);
}

/** A checked value read as nullable text, for an insert. */
export function nullable(value: unknown): string | null {
  return value as string | null;
}

/**
 * Checks that a value is the id of someone already restored, first passing
 * `text` (school: nonEmpty, training: nonBlank). `nullableUser` also takes null.
 */
export function restoredUserChecks(people: RestorePeople, text: (value: unknown) => value is string) {
  const userExists = (value: unknown): value is string => text(value) && people.hasId(value);
  const nullableUser = (value: unknown): value is string | null => value === null || userExists(value);
  return { userExists, nullableUser };
}

/** The restored id for a person named by name, null for null; anything else refuses with `malformed`. */
export function remapUser(people: RestorePeople, value: unknown, malformed: string): string | null {
  const id = people.byName(value);
  if (id === undefined) throw new Error(malformed);
  return id;
}

/** Refuses `values` holding any value twice, as "<id> has duplicate <label>". */
export function unique(id: string, values: readonly string[], label: string): void {
  if (new Set(values).size !== values.length) {
    throw new Error(`${id} has duplicate ${label}`);
  }
}

export function exactKeys(
  row: Record<string, unknown>,
  expected: string[],
): boolean {
  const actual = Object.keys(row).sort();
  const wanted = [...expected].sort();
  return (
    actual.length === wanted.length &&
    actual.every((key, index) => key === wanted[index])
  );
}

export function validIso(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(new Date(value).getTime());
}

export function validDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime())
    && parsed.toISOString().slice(0, 10) === value;
}
