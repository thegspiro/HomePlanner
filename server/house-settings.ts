import type { DB } from './db.ts';
import { badRequest } from './lib/http.ts';
import { DEFAULT_THEME, isThemeId, THEME_IDS, type ThemeId } from '../shared/lexicon.ts';

/**
 * House-wide settings (core migration 013): the site-wide theme and whether
 * the children's features are on. A missing row is the default, so a house
 * that never changes a setting stores, exports and restores nothing new.
 */

export type KidsSetting = 'on' | 'off';
export type HouseSettings = { theme: ThemeId; kids: KidsSetting };

export const HOUSE_DEFAULTS: Readonly<HouseSettings> = { theme: DEFAULT_THEME, kids: 'on' };

const KEYS = ['theme', 'kids'] as const;
type Key = (typeof KEYS)[number];

function isKids(value: unknown): value is KidsSetting {
  return value === 'on' || value === 'off';
}

function valid(key: Key, value: unknown): boolean {
  return key === 'theme' ? isThemeId(value) : isKids(value);
}

export function houseSettings(db: DB): HouseSettings {
  const rows = db.query<{ key: string; value: string }, []>('SELECT key, value FROM house_settings').all();
  const out: HouseSettings = { ...HOUSE_DEFAULTS };
  for (const row of rows) {
    if (row.key === 'theme' && isThemeId(row.value)) out.theme = row.value;
    if (row.key === 'kids' && isKids(row.value)) out.kids = row.value;
  }
  return out;
}

/**
 * Validate a PATCH body: an object holding only `theme` and/or `kids`, each a
 * known value, and at least one of them. Throws 400 with the reason.
 */
export function houseSettingsPatch(input: unknown): Partial<HouseSettings> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw badRequest('send theme and/or kids');
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length === 0) throw badRequest('send theme and/or kids');
  const patch: Partial<HouseSettings> = {};
  for (const [key, value] of entries) {
    if (key === 'theme') {
      if (!isThemeId(value)) throw badRequest(`theme must be one of ${THEME_IDS.join(', ')}`);
      patch.theme = value;
    } else if (key === 'kids') {
      if (!isKids(value)) throw badRequest('kids must be on or off');
      patch.kids = value;
    } else {
      throw badRequest(`unknown house setting: ${key}`);
    }
  }
  return patch;
}

/** Write a patch; a value equal to its default removes the row, so "back to default" leaves no trace in the export. */
export function setHouseSettings(db: DB, patch: Partial<HouseSettings>): HouseSettings {
  for (const key of KEYS) {
    const value = patch[key];
    if (value === undefined) continue;
    if (value === HOUSE_DEFAULTS[key]) {
      db.query('DELETE FROM house_settings WHERE key = ?').run(key);
    } else {
      db.query(
        'INSERT INTO house_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ).run(key, value);
    }
  }
  return houseSettings(db);
}

export const HOUSE_EXPORT_PATH = 'house.md';

/** The export's house.md, or null when every setting is at its default. */
export function houseSettingsExport(db: DB): string | null {
  const rows = db
    .query<{ key: string; value: string }, []>('SELECT key, value FROM house_settings ORDER BY key')
    .all();
  if (rows.length === 0) return null;
  return `# House settings\n\n${rows.map((r) => `- ${r.key}: ${r.value}`).join('\n')}\n`;
}

/** Restore house.md exactly as `houseSettingsExport` writes it; anything else is refused by name. */
export function restoreHouseSettings(db: DB, content: string): void {
  const lines = content.split('\n');
  if (lines[0] !== '# House settings') throw new Error(`${HOUSE_EXPORT_PATH}: expected the "# House settings" heading`);
  const seen = new Set<string>();
  for (const line of lines.slice(1)) {
    if (line.trim() === '') continue;
    const m = /^- ([a-z]+): ([a-z-]+)$/.exec(line);
    if (!m) throw new Error(`${HOUSE_EXPORT_PATH}: cannot read line ${JSON.stringify(line)}`);
    const key = m[1] as Key;
    const value = m[2]!;
    if (!(KEYS as readonly string[]).includes(key)) throw new Error(`${HOUSE_EXPORT_PATH}: unknown setting ${key}`);
    if (!valid(key, value)) throw new Error(`${HOUSE_EXPORT_PATH}: ${key} cannot be ${value}`);
    if (seen.has(key)) throw new Error(`${HOUSE_EXPORT_PATH}: ${key} appears twice`);
    seen.add(key);
    db.query('INSERT INTO house_settings (key, value) VALUES (?, ?)').run(key, value);
  }
}
