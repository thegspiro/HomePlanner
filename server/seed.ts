import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openDb, defaultDbPath, type DB } from './db.ts';
import { allMigrations } from './modules/index.ts';
import {
  addMember,
  ensureStates,
  ensureVerseStates,
  upsertDeck,
  upsertNote,
} from './modules/scriptorium/index.ts';
import { did, now, slugify } from './lib/ids.ts';
import { setSecret } from './auth.ts';
import { seedTasks } from './modules/tasks/seed.ts';

function repoRoot(): string {
  return resolve(import.meta.dir, '..');
}

export type RawFamilyRole = 'admin' | 'member' | 'parent' | 'child' | 'guest';

export function normalizeFamilyRole(role: unknown): 'admin' | 'member' | 'guest' {
  if (role === 'admin' || role === 'parent') return 'admin';
  if (role === 'guest') return 'guest';
  if (role === 'member' || role === 'child') return 'member';
  return 'member';
}

export function normalizePronoun(pronoun: unknown): 'her' | 'him' | null {
  if (typeof pronoun !== 'string') return null;
  const p = pronoun.trim().toLowerCase();
  if (p === 'him' || p === 'he' || p === 'he/him' || p === 'his') return 'him';
  if (p === 'her' || p === 'she' || p === 'she/her' || p === 'hers') return 'her';
  return null;
}

export function resolveFamilyConfigPath(): string {
  const envPath = process.env.BURROW_FAMILY_CONFIG?.trim();
  if (envPath && existsSync(envPath)) return envPath;
  const dbLocalPath = join(
    dirname(process.env.BURROW_DB || join(import.meta.dir, '../var/burrow.sqlite')),
    'family.local.json',
  );
  if (existsSync(dbLocalPath)) return dbLocalPath;
  const dataLocalPath = join(import.meta.dir, '../data/family.local.json');
  if (existsSync(dataLocalPath)) return dataLocalPath;
  return join(import.meta.dir, '../data/family.json');
}

export function familyConfigPath(): string {
  return resolveFamilyConfigPath();
}

const VERSES = join(repoRoot(), 'data', 'family-verses.md');
const CATECHISM = join(repoRoot(), 'data', 'family-catechism.md');

export type SeedUser = {
  name: string;
  username: string;
  role: 'admin' | 'member' | 'guest';
  auth: 'password';
  glyph: string;
  birthday: string | null;
  blurb: string;
  sort: number;
  deck: boolean;
  pronoun?: 'him' | 'her' | null;
  called?: string;
  pin?: string;
  earnsKoin?: boolean;
};

export type FamilyConfig = {
  houseName: string;
  dailyTitle: string;
  coinName: string;
  members: SeedUser[];
  zones: [string, string[]][];
  habits: [string, number, number][];
  shop: [string, number][];
};

export type HouseBranding = {
  houseName: string;
  dailyTitle: string;
  coinName: string;
};

export function readFamilyConfig(configPath = resolveFamilyConfigPath()): FamilyConfig {
  const raw = JSON.parse(readFileSync(configPath, 'utf8')) as Partial<FamilyConfig> & {
    members?: (Partial<SeedUser> & { role?: RawFamilyRole; pronoun?: string | null })[];
  };
  return {
    houseName: typeof raw.houseName === 'string' && raw.houseName.trim() ? raw.houseName.trim() : 'The Burrow',
    dailyTitle: typeof raw.dailyTitle === 'string' && raw.dailyTitle.trim() ? raw.dailyTitle.trim() : 'The Daily Burrow',
    coinName: typeof raw.coinName === 'string' && raw.coinName.trim() ? raw.coinName.trim() : 'Burrow Koin',
    members: (raw.members ?? []).map((m, idx) => {
      const pronoun = normalizePronoun(m.pronoun);
      return {
        name: String(m.name ?? ''),
        username: String(m.username ?? ''),
        role: normalizeFamilyRole(m.role),
        auth: 'password' as const,
        glyph: typeof m.glyph === 'string' && m.glyph.trim() ? m.glyph : '🙂',
        birthday: m.birthday ?? null,
        blurb: typeof m.blurb === 'string' ? m.blurb : '',
        sort: typeof m.sort === 'number' ? m.sort : (idx + 1) * 10,
        deck: m.deck ?? true,
        ...(pronoun ? { pronoun } : {}),
        ...(m.called ? { called: m.called } : {}),
        ...(m.pin ? { pin: m.pin } : {}),
        ...(m.earnsKoin !== undefined ? { earnsKoin: m.earnsKoin } : {}),
      };
    }),
    zones: raw.zones ?? [],
    habits: raw.habits ?? [],
    shop: raw.shop ?? [],
  };
}

export function readBranding(configPath?: string): HouseBranding {
  const cfg = readFamilyConfig(configPath);
  return {
    houseName: process.env.BURROW_HOUSE_NAME?.trim() || cfg.houseName,
    dailyTitle: process.env.BURROW_DAILY_TITLE?.trim() || cfg.dailyTitle,
    coinName: process.env.BURROW_COIN_NAME?.trim() || cfg.coinName,
  };
}

export function initialCredentialsPath(dbPath = defaultDbPath()): string {
  return join(dirname(dbPath), 'initial-credentials.txt');
}

export const FAMILY: SeedUser[] = readFamilyConfig().members;

export function userId(name: string): string {
  return did('user', slugify(name));
}

/**
 * Bootstrap people once. Existing rows now belong to the Keeper's Desk: edits
 * to FAMILY deliberately no longer propagate into a database after creation.
 */
export function seedUsers(db: DB): void {
  const members = readFamilyConfig().members;
  // Older schemas (rehearsed by the migration tests) predate core 012's words.
  const words = db
    .query<{ name: string }, []>('PRAGMA table_info(users)')
    .all()
    .some((column) => column.name === 'called');
  for (const u of members) {
    const created = db.query(
      `INSERT INTO users (id, slug, username, name, role, auth_kind, secret_hash, glyph, birthday, blurb, sort, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    ).run(
      userId(u.name),
      slugify(u.name),
      u.username,
      u.name,
      normalizeFamilyRole(u.role),
      u.auth,
      u.glyph,
      u.birthday,
      u.blurb,
      u.sort,
      now(),
    ).changes;
    // Only on the bootstrap insert, so a Keeper's later edit is never undone.
    const pronoun = normalizePronoun(u.pronoun);
    if (created && words && (pronoun || u.called)) {
      db.query('UPDATE users SET pronoun = ?, called = ? WHERE id = ?')
        .run(pronoun ?? 'her', u.called ?? null, userId(u.name));
    }
  }
  seedTasks(db);
}

// Whole descriptions, notes, needs and answers intentionally trim outer whitespace;
// every inner line (including blank lines) survives unchanged. Escape before framing,
// and unescape only after parsing metadata in files that explicitly carry esc:1.
export function escapeExportText(text: string): string {
  return text.trim().replace(/^\\*(#|— asked by |\*\*Answered |<!--)/gm, '\\$&');
}

export function unescapeExportText(text: string): string {
  return text.replace(/^\\+(#|— asked by |\*\*Answered |<!--)/gm, (line) => line.slice(1));
}

export function readExportText(escaped: boolean, text: string): string {
  return escaped ? unescapeExportText(text) : text;
}

/** Parse the `## Reference` / body shape used by the verse list. */
export function parseSections(markdown: string, allowEmptyHeading = false): { heading: string; body: string }[] {
  return markdown
    .split(/^## /m)
    .slice(1)
    .map((part) => {
      const nl = part.indexOf('\n');
      return { heading: part.slice(0, nl).trim(), body: part.slice(nl).trim() };
    })
    .filter((s) => (s.heading || allowEmptyHeading) && s.body);
}

/**
 * The catechism file writes its questions as `**1. Question?**`, not `## `.
 * A single shared parser returned zero for it and the zero was swallowed by a
 * catch meant for a missing file — so both got their own handling.
 */
export function parseCatechism(markdown: string): { heading: string; body: string }[] {
  // A capturing split yields [prefix, q1, body1, q2, body2, …].
  const parts = markdown.split(/^\*\*\s*(?:\d+\.\s*)?(.+?)\s*\*\*\s*$/gm);
  const out: { heading: string; body: string }[] = [];
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const heading = parts[i]?.trim();
    const body = parts[i + 1]?.trim();
    if (heading && body) out.push({ heading, body });
  }
  return out;
}

export function seedContent(db: DB): { verses: number; catechism: number } {
  const members = readFamilyConfig().members;
  const verseDeck = upsertDeck(
    db,
    'Family Verses',
    'What the family is memorising together.',
  );
  const sections = parseSections(readFileSync(VERSES, 'utf8'));
  sections.forEach((s, i) => {
    upsertNote(db, verseDeck, {
      reference: s.heading,
      text: s.body.replace(/\s+/g, ' ').trim(),
      kind: 'verse',
      source: 'family-verses.md',
      sort: i,
    });
  });

  // The catechism file may legitimately be absent. It may NOT be present and
  // silently parse to nothing — that swallowed a real bug the first time.
  let catechism = 0;
  let catechismRaw: string | null = null;
  try {
    catechismRaw = readFileSync(CATECHISM, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (catechismRaw !== null) {
    const qs = parseCatechism(catechismRaw);
    if (qs.length === 0) {
      throw new Error(`${CATECHISM} exists but no questions parsed out of it — check the format`);
    }
    const catDeck = upsertDeck(db, 'Catechism', 'Questions and answers.');
    qs.forEach((s, i) => {
      upsertNote(db, catDeck, {
        prompt: s.heading,
        text: s.body.replace(/\s+/g, ' ').trim(),
        kind: 'basic',
        source: 'family-catechism.md',
        sort: i,
      });
      catechism++;
    });
    for (const u of members.filter((f) => f.deck)) addMember(db, catDeck, userId(u.name));
  }

  for (const u of members.filter((f) => f.deck)) {
    addMember(db, verseDeck, userId(u.name));
    ensureStates(db, userId(u.name));
    ensureVerseStates(db, userId(u.name));
  }

  return { verses: sections.length, catechism };
}

export function seed(db: DB): { verses: number; catechism: number } {
  seedUsers(db);
  return seedContent(db);
}

// ── first-run credentials ────────────────────────────────────────────────────

export const PASSPHRASE_WORDS = [
  'burrow',
  'kestrel',
  'lantern',
  'harbour',
  'thistle',
  'meadow',
  'copper',
  'willow',
  'badger',
  'hearth',
  'orchard',
  'acorn',
  'bramble',
  'cinder',
  'clover',
  'compass',
  'falcon',
  'fern',
  'flint',
  'garnet',
  'granite',
  'hazel',
  'juniper',
  'linden',
  'maple',
  'marigold',
  'pebble',
  'poppy',
  'quartz',
  'river',
  'sparrow',
  'timber',
] as const;

export const passphrase = (): string => {
  const rand = crypto.getRandomValues(new Uint32Array(5));
  const pick = (n: number) => PASSPHRASE_WORDS[n % PASSPHRASE_WORDS.length]!;
  const digits = (rand[4]! % 9000) + 1000;
  return `${pick(rand[0]!)}-${pick(rand[1]!)}-${pick(rand[2]!)}-${pick(rand[3]!)}-${digits}`;
};

/**
 * Give every account a secret, once.
 *
 * Nothing is hardcoded and nothing secret reaches the repository: the values are
 * generated here, hashed with argon2id into the database, and written in clear
 * to a gitignored mode-600 file so the operator can deliver the passwords — then
 * delete it. Accounts that already have a secret are left alone.
 */
export async function issueSecrets(db: DB): Promise<string[]> {
  const members = readFamilyConfig().members;
  const lines: string[] = [];
  for (const u of members) {
    const id = userId(u.name);
    const row = db
      .query<{ secret_hash: string | null }, [string]>('SELECT secret_hash FROM users WHERE id = ?')
      .get(id);
    if (row?.secret_hash) continue;
    const secret = passphrase();
    await setSecret(db, id, secret);
    lines.push(`${u.username.padEnd(16)} ${secret}`);
  }
  return lines;
}

if (import.meta.main) {
  const dbPath = defaultDbPath();
  const db = openDb(dbPath, allMigrations());

  const setSecretFlag = process.argv.indexOf('--set-secret');
  if (setSecretFlag !== -1) {
    const slug = process.argv[setSecretFlag + 1];
    const value = process.argv[setSecretFlag + 2];
    if (!slug || !value) {
      console.error('usage: bun server/seed.ts --set-secret <name> <secret>');
      process.exit(1);
    }
    const row = db
      .query<{ id: string; name: string }, [string]>('SELECT id, name FROM users WHERE slug = ?')
      .get(slugify(slug));
    if (!row) {
      console.error(`no one called "${slug}" lives here`);
      process.exit(1);
    }
    await setSecret(db, row.id, value);
    console.log(`Set a new secret for ${row.name}.`);
    process.exit(0);
  }

  const members = readFamilyConfig().members;
  const counts = seed(db);
  const issued = await issueSecrets(db);

  console.log(`Seeded ${members.length} people, ${counts.verses} verses, ${counts.catechism} catechism questions.`);
  const cards = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM cards').get()?.n ?? 0;
  const states = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM review_state').get()?.n ?? 0;
  console.log(`${cards} shared cards → ${states} personal review states.`);

  if (issued.length) {
    const credentialsPath = initialCredentialsPath(dbPath);
    const body =
      `The Burrow — first-run sign-ins, generated ${now()}\n\n` +
      `Deliver these passwords securely, then delete this file. They are hashed in the database;\n` +
      `this is the only plain copy. Change any of them with:\n` +
      `  bun server/seed.ts --set-secret <name> <secret>\n\n` +
      issued.join('\n') +
      '\n';
    mkdirSync(dirname(credentialsPath), { recursive: true });
    writeFileSync(credentialsPath, body, { mode: 0o600 });
    console.log(
      `\nIssued ${issued.length} sign-ins → ${credentialsPath} (mode 600, gitignored)\n`,
    );
  } else {
    console.log('\nEveryone already has a sign-in; left untouched.');
  }
}
