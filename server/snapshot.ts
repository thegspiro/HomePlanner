import { Database } from 'bun:sqlite';
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { defaultDbPath } from './db.ts';
import { hashFile } from './lib/file-hash.ts';

/**
 * A consistent copy of The Burrow, taken while it is running.
 *
 * `VACUUM INTO` is the only correct way to do this. Copying the file with `cp`
 * while the server holds it in WAL mode gives you a database missing every
 * write still sitting in the -wal file; the copy opens fine and is silently
 * stale, which is the worst failure a backup can have. `VACUUM INTO` takes a
 * read transaction, so it sees a single consistent point in time and needs no
 * downtime.
 *
 * The verifier enumerates tables from `sqlite_master` rather than naming them.
 * A backup that checks a hardcoded list of tables passes, in full green, on the
 * day a new module's table is missing from it — the same shape as the restore
 * drill that was blind to a new table until it was told about it. Ask the
 * database what it contains and a Prayer module is covered the day it lands,
 * with no edit here.
 */

export type Counts = Record<string, number>;

export function backupDir(): string {
  return process.env.BURROW_BACKUP ?? join(homedir(), 'Backups', 'burrow');
}

/**
 * Local time, not UTC. A backup named for a day the family did not experience
 * is a backup nobody can find in a hurry — at 8pm local time an ISO stamp is
 * already tomorrow.
 */
export function localStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

/** Every real table, from the database itself — never a hardcoded list. */
export function tableNames(db: Database): string[] {
  return db
    .query<{ name: string }, []>(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name`,
    )
    .all()
    .map((r) => r.name);
}

export function countAll(db: Database): Counts {
  const out: Counts = {};
  for (const t of tableNames(db)) {
    out[t] = db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM "${t}"`).get()?.n ?? 0;
  }
  return out;
}

/** The newest verified snapshot in a backup directory, replaced on every verified run. */
export const VERIFIED_RECORD = 'snapshot-verified.json';

export type VerifiedRecord = {
  version: 1;
  name: string;
  bytes: number;
  sha256: string;
  verified_at: string;
  tables: Counts;
};

/** Replace the record atomically: a reader sees the old complete record or the new one. */
function writeVerifiedRecord(dir: string, record: VerifiedRecord): void {
  const path = join(dir, VERIFIED_RECORD);
  const partial = `${path}.partial-${process.pid}-${Date.now()}`;
  writeFileSync(partial, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o640 });
  renameSync(partial, path);
}

export type SnapshotResult = {
  path: string;
  sha256: string;
  bytes: number;
  integrity: string;
  live: Counts;
  copy: Counts;
  mismatches: string[];
  mediaFiles: number;
  pruned: string[];
};

/**
 * Take one snapshot and prove it before returning. Throws if the copy is not
 * byte-honest — an unverified backup is a rumour.
 */
export function snapshot(opts: { dbPath?: string; dir?: string; keep?: number; stamp?: string } = {}): SnapshotResult {
  const dbPath = opts.dbPath ?? defaultDbPath();
  const dir = opts.dir ?? backupDir();
  const keep = opts.keep ?? 14;
  const stamp = opts.stamp ?? localStamp();

  if (!existsSync(dbPath)) throw new Error(`no database at ${dbPath}`);
  mkdirSync(dir, { recursive: true });

  // Never overwrite an existing snapshot — but never refuse to take one either.
  // The stamp has second resolution, so a retry inside the same second used to
  // fail outright, which is a backup declining to run at exactly the moment
  // someone is anxious enough to run it twice.
  let target = join(dir, `burrow-${stamp}.sqlite`);
  for (let n = 2; existsSync(target); n++) target = join(dir, `burrow-${stamp}-${n}.sqlite`);

  const live = new Database(dbPath);
  // Bun's driver does not accept a bound parameter in VACUUM INTO, and the path
  // is ours rather than user input, so it is quoted rather than parameterised.
  live.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  const liveCounts = countAll(live);
  live.close();

  const copy = new Database(target, { readonly: true });
  const integrity = copy.query<{ integrity_check: string }, []>('PRAGMA integrity_check').get()?.integrity_check ?? '?';
  const copyCounts = countAll(copy);
  copy.close();

  const mismatches: string[] = [];
  if (integrity !== 'ok') mismatches.push(`integrity_check: ${integrity}`);
  for (const t of new Set([...Object.keys(liveCounts), ...Object.keys(copyCounts)])) {
    const a = liveCounts[t];
    const b = copyCounts[t];
    if (a !== b) mismatches.push(`${t}: live ${a ?? '—'} vs copy ${b ?? '—'}`);
  }

  // Media is content-addressed, so copying by name into one shared directory
  // both deduplicates across snapshots and keeps every historical file — a
  // note that lost its picture can still find the bytes.
  const mediaSrc = join(dbPath, '..', 'media');
  const mediaDst = join(dir, 'media');
  let mediaFiles = 0;
  if (existsSync(mediaSrc)) {
    mkdirSync(mediaDst, { recursive: true });
    cpSync(mediaSrc, mediaDst, { recursive: true, force: false, errorOnExist: false });
    mediaFiles = readdirSync(mediaDst).length;
  }

  // Prune only on a verified run: a failing snapshot must never be the reason
  // an older good one is deleted.
  const pruned: string[] = [];
  if (mismatches.length === 0) {
    const snaps = readdirSync(dir)
      .filter((f) => /^burrow-.*\.sqlite$/.test(f))
      .sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs);
    for (const old of snaps.slice(keep)) {
      rmSync(join(dir, old));
      pruned.push(old);
    }
  }

  if (mismatches.length > 0) {
    throw new Error(`snapshot did not verify — ${target}\n  ` + mismatches.join('\n  '));
  }

  // Only a verified copy is ever named here, and the hash pins its bytes, so
  // the nightly NAS copy (server/snapshot-nas.ts) can tell "the newest verified
  // snapshot" from a newer file that failed, and can tell it was not changed.
  const digest = hashFile(target);
  writeVerifiedRecord(dir, {
    version: 1,
    name: basename(target),
    bytes: digest.size,
    sha256: digest.sha256,
    verified_at: new Date().toISOString(),
    tables: copyCounts,
  });

  return {
    path: target,
    sha256: digest.sha256,
    bytes: statSync(target).size,
    integrity,
    live: liveCounts,
    copy: copyCounts,
    mismatches,
    mediaFiles,
    pruned,
  };
}

if (import.meta.main) {
  const r = snapshot();
  const rows = Object.entries(r.copy)
    .filter(([, n]) => n > 0)
    .map(([t, n]) => `${t} ${n}`)
    .join(' · ');
  console.log(`snapshot ${r.path}`);
  console.log(`  ${(r.bytes / 1024).toFixed(0)} KB · integrity ${r.integrity} · ${r.mediaFiles} media file(s)`);
  console.log(`  ${rows}`);
  if (r.pruned.length) console.log(`  pruned ${r.pruned.length}: ${r.pruned.join(', ')}`);
  console.log('SNAPSHOT VERIFIED');
}
