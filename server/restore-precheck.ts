import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TextNormalization } from './lib/text.ts';
// Not scriptorium/index.ts: that pulls in the module registry, whose import
// cycle crashes a process that loads this file first.
import { deckIdentity } from './modules/scriptorium/deck-identity.ts';

/**
 * Read every text file an export holds, once, before a restore writes anything.
 *
 * Each module reads its own files with `readFileSync(…, 'utf8')`, which turns
 * bytes that are not UTF-8 into U+FFFD without a word, and JSON can spell a
 * lone surrogate (`"\ud83d"`) that bun:sqlite stores as bytes reading back as
 * `""`. Two deck files whose names derive one id would merge into one deck.
 * Each of these loses family text silently, so the restore refuses the export
 * here, naming the file, while the target database does not exist yet.
 *
 * A NUL is well-formed text and passes: older rows hold NUL-bearing needs on
 * purpose. Media is bytes and is not read.
 */
export function precheckExport(exportDir: string): void {
  const files = textFiles(exportDir, '');
  if (files.length === 0) throw new Error(`restore refused: ${exportDir} holds no .md or .json files`);

  const decks = new Map<string, { file: string; name: string }[]>();
  for (const file of files) {
    const text = decoded(readFileSync(join(exportDir, file)));
    if (text === null) throw new Error(`restore refused: ${file} is not valid UTF-8 text; nothing was restored`);
    if (file.endsWith('.json')) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        continue; // A syntax error stays the reading module's to report, as before.
      }
      const at = brokenStringPath(parsed);
      if (at !== null) {
        throw new Error(`restore refused: ${file} holds a broken character (a lone surrogate) at ${at}; nothing was restored`);
      }
    } else if (/^scriptorium\/[^/]*\.md$/.test(file)) {
      const name = deckName(file, text);
      const { id } = deckIdentity(name);
      decks.set(id, [...(decks.get(id) ?? []), { file, name }]);
    }
  }

  for (const [id, holders] of decks) {
    if (holders.length < 2) continue;
    const named = holders.map(({ file, name }) => `${file} (${JSON.stringify(name)})`);
    throw new Error(
      `restore refused: ${named.slice(0, -1).join(', ')} and ${named.at(-1)} would restore as one deck (${id}); nothing was restored`,
    );
  }
}

// ignoreBOM keeps a leading BOM in the text, as readFileSync(…, 'utf8') does.
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** The text a module's `readFileSync(…, 'utf8')` would see, or null when the bytes are not UTF-8. */
function decoded(bytes: Uint8Array): string | null {
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * A deck file's name exactly as the scriptorium restore reads it
 * (`restoreScriptorium`), copied here because importing that module pulls in
 * the registry (see the import above).
 */
function deckName(file: string, text: string): string {
  const md = new TextNormalization().headings(text, /^(# )([\s\S]*?)(?=\n\n)/, `${file}:name`);
  return (md.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? file.slice('scriptorium/'.length).replace(/\.md$/, '')).trim();
}

/**
 * The deck name the pre-check reads from a deck file's bytes, by the same two
 * steps it takes. Exported for the test that ties it, shape by shape, to the
 * name a real `restore()` stores.
 */
export function deckNameInExport(file: string, bytes: Uint8Array): string {
  const text = decoded(bytes);
  if (text === null) throw new Error(`${file} is not valid UTF-8 text`);
  return deckName(file, text);
}

/** Every .md and .json path under `dir`, relative and sorted; `media/` folders hold bytes. */
function textFiles(root: string, dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name !== 'media') out.push(...textFiles(root, path));
    } else if (/\.(md|json)$/.test(entry.name)) {
      out.push(path);
    }
  }
  return out.sort();
}

/** Where the first string or key that is not well-formed sits, as `[0].need`, else null. */
function brokenStringPath(value: unknown): string | null {
  const pending: [unknown, string][] = [[value, '']];
  while (pending.length) {
    const [item, path] = pending.pop()!;
    if (typeof item === 'string') {
      if (!item.isWellFormed()) return path || '(the whole file)';
    } else if (Array.isArray(item)) {
      item.forEach((child, i) => pending.push([child, `${path}[${i}]`]));
    } else if (item && typeof item === 'object') {
      for (const [key, child] of Object.entries(item)) {
        const step = /^[A-Za-z_$][\w$]*$/.test(key) ? `${path ? `${path}.` : ''}${key}` : `${path}[${JSON.stringify(key)}]`;
        if (!key.isWellFormed()) return step;
        pending.push([child, step]);
      }
    }
  }
  return null;
}
