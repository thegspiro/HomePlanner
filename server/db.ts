import { Database } from 'bun:sqlite';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { now } from './lib/ids.ts';

export type DB = Database;

const CORE_MIGRATIONS = join(import.meta.dir, 'migrations');

export function defaultDbPath(): string {
  return process.env.BURROW_DB ?? join(import.meta.dir, '..', 'var', 'burrow.sqlite');
}

/**
 * Open the database and bring it up to date.
 *
 * `extraMigrations` is how modules contribute schema — the registry passes each
 * module's SQL in, so a module that is not registered never gets its tables.
 */
export function openDb(path = defaultDbPath(), extraMigrations: Migration[] = []): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });

  // busy_timeout FIRST, and this ordering is load-bearing.
  //
  // Switching journal mode needs a brief exclusive lock, so with the timeout
  // still at its default of zero, a second process opening the same file at the
  // same moment fails instantly with SQLITE_BUSY — measured: three simultaneous
  // opens, one crashed outright inside openDb. Every pragma after this one now
  // waits its turn instead.
  db.exec('PRAGMA busy_timeout = 5000');

  // WAL survives a hard power cut on the kitchen panel far better than the
  // default rollback journal, and lets the panel read while someone writes.
  // The setting is persistent, so this is a no-op on every open after the first.
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA synchronous = NORMAL');

  migrate(db, extraMigrations);
  return db;
}

export type Migration = {
  name: string;
  sql: string;
  run?: (db: DB) => void;
  /** Apply control/trigger migrations after ordinary tables, preserving order within each phase. */
  afterTables?: true;
  /** Reconcile guards after the whole schema plan, on every open, before returning the DB. */
  afterSchema?: (db: DB) => void;
};

export function coreMigrations(): Migration[] {
  return readdirSync(CORE_MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => ({ name: `core/${f}`, sql: readFileSync(join(CORE_MIGRATIONS, f), 'utf8') }));
}

function migrate(db: DB, extra: Migration[]): void {
  db.exec(`CREATE TABLE IF NOT EXISTS _migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  )`);

  const applied = new Set(
    db.query<{ name: string }, []>('SELECT name FROM _migrations').all().map((r) => r.name),
  );

  const core = coreMigrations();
  const ordered = [...core, ...extra.filter(m => !m.afterTables), ...extra.filter(m => m.afterTables)];
  for (const m of ordered) {
    if (applied.has(m.name)) continue;

    // A SQLite table rebuild (the only way to change a CHECK constraint) needs
    // `PRAGMA foreign_keys=OFF`, which is a no-op inside a transaction. Such a
    // migration marks itself and takes responsibility for its own atomicity.
    if (m.sql.includes('-- @no-transaction')) {
      db.exec('PRAGMA foreign_keys = OFF');
      try {
        // Recorded inside the script's own transaction, so a stop between the two
        // can never leave a rebuild that is done but not known to be.
        const record = `INSERT INTO _migrations (name, applied_at) VALUES ('${m.name.replaceAll("'", "''")}', '${now()}');`;
        db.exec(m.sql.replace(/^COMMIT;(?![\s\S]*^COMMIT;)/m, () => `${record}\nCOMMIT;`));
        db.query('INSERT OR IGNORE INTO _migrations (name, applied_at) VALUES (?, ?)').run(m.name, now());
      } finally {
        // A script that fails mid-file leaves its manual transaction open, and
        // the pragma is a documented no-op while one is open. Close it first,
        // then prove enforcement actually came back rather than assuming it.
        try {
          db.exec('ROLLBACK');
        } catch {
          // No transaction was open — the success path.
        }
        db.exec('PRAGMA foreign_keys = ON');
        const fk = db.query<{ foreign_keys: number }, []>('PRAGMA foreign_keys').get();
        if (fk?.foreign_keys !== 1) {
          throw new Error(`foreign_keys did not restore after ${m.name}`);
        }
      }
      continue;
    }

    db.transaction(() => {
      db.exec(m.sql);
      m.run?.(db);
      db.query('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(m.name, now());
    })();
  }

  // Installing guards early makes SQLite reparse them for every subsequent
  // schema change. Reconcile only after all tables exist, including on reopen.
  for (const m of extra) m.afterSchema?.(db);
}
