import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { defaultDbPath, openDb } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import {
  initialCredentialsPath,
  issueSecrets,
  readBranding,
  readFamilyConfig,
  resolveFamilyConfigPath,
  seed,
} from '../server/seed.ts';
import { now } from '../server/lib/ids.ts';

export type ResetFamilyOptions = {
  configPath?: string;
  yes?: boolean;
  skipServerCheck?: boolean;
};

export async function checkServerRunning(): Promise<void> {
  if (process.env.BURROW_RESET_ALLOW_RUNNING === '1') return;
  let liveServer = false;
  try {
    const port = process.env.BURROW_PORT || process.env.PORT || '7780';
    const res = await fetch(`http://127.0.0.1:${port}/healthz`, {
      signal: AbortSignal.timeout(300),
    });
    liveServer = res.status > 0;
  } catch {
    liveServer = false;
  }
  if (liveServer) {
    throw new Error('Stop the running Burrow server first before running reset-family');
  }
}

function queryScalar(db: Database, sql: string, ...params: any[]): number {
  const stmt = db.prepare<{ v: number }, any[]>(sql);
  try {
    return stmt.get(...params)?.v ?? 0;
  } finally {
    stmt.finalize();
  }
}

function hasTable(db: Database, name: string): boolean {
  return queryScalar(db, "SELECT 1 AS v FROM sqlite_master WHERE type='table' AND name = ?", name) === 1;
}

export function countActivityRows(db: Database): number {
  let total = 0;
  if (hasTable(db, 'audit_log')) {
    total += queryScalar(db, 'SELECT COUNT(*) AS v FROM audit_log');
  }
  if (hasTable(db, 'tasks_marks')) {
    total += queryScalar(db, 'SELECT COUNT(*) AS v FROM tasks_marks');
  }
  if (hasTable(db, 'tasks_events')) {
    if (hasTable(db, 'tasks_tasks')) {
      total += queryScalar(
        db,
        'SELECT COUNT(*) AS v FROM tasks_events WHERE at NOT IN (SELECT created_at FROM tasks_tasks)',
      );
    } else {
      total += queryScalar(db, 'SELECT COUNT(*) AS v FROM tasks_events');
    }
  }
  return total;
}

function defaultYesFromEnvOrArgv(argv = process.argv.slice(2)): boolean {
  const envYes = process.env.BURROW_RESET_YES?.trim().toLowerCase();
  if (envYes === '1' || envYes === 'true' || envYes === 'yes') return true;
  return argv.includes('--yes') || argv.includes('-y');
}

export async function resetFamily(
  dbPath = defaultDbPath(),
  configPathOrOptions?: string | ResetFamilyOptions,
  maybeOptions?: ResetFamilyOptions,
): Promise<{ backupPath: string | null; credentialsPath: string; issued: string[]; configPath: string }> {
  const opts =
    typeof configPathOrOptions === 'object' && configPathOrOptions !== null
      ? configPathOrOptions
      : maybeOptions;
  const configPath =
    typeof configPathOrOptions === 'string'
      ? configPathOrOptions
      : opts?.configPath ?? maybeOptions?.configPath;
  const confirmedYes = opts?.yes ?? maybeOptions?.yes ?? defaultYesFromEnvOrArgv();

  if (!opts?.skipServerCheck && !maybeOptions?.skipServerCheck) {
    await checkServerRunning();
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let backupPath: string | null = null;

  if (existsSync(dbPath)) {
    const db = new Database(dbPath);
    let activityCount = 0;
    try {
      activityCount = countActivityRows(db);
      if (activityCount > 0 && !confirmedYes) {
        throw new Error(
          `Refusing to reset ${dbPath}: database has ${activityCount} activity row(s) in tasks_events or audit_log. Pass --yes (or -y / BURROW_RESET_YES=1) to confirm archiving and reseeding.`,
        );
      }
      const { busy } = (db.query('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy?: number }) ?? {};
      if (busy && busy !== 0) {
        throw new Error(
          'Stop the running Burrow server first before running reset-family (SQLite WAL checkpoint reported busy).',
        );
      }
    } finally {
      db.close();
    }

    backupPath = dbPath.replace(/\.sqlite$/, '') + `.backup-${stamp}.sqlite`;
    copyFileSync(dbPath, backupPath);
    for (const suffix of ['', '-wal', '-shm']) {
      if (existsSync(dbPath + suffix)) {
        rmSync(dbPath + suffix, { force: true });
      }
    }
  }

  const prevEnv = process.env.BURROW_FAMILY_CONFIG;
  if (configPath) process.env.BURROW_FAMILY_CONFIG = configPath;
  try {
    const usedConfigPath = configPath ?? resolveFamilyConfigPath();
    console.log(`Seeding family from ${usedConfigPath}`);
    const db = openDb(dbPath, allMigrations());
    try {
      seed(db);
      const issued = await issueSecrets(db);
      const credentialsPath = initialCredentialsPath(dbPath);
      const branding = readBranding(usedConfigPath);
      const config = readFamilyConfig(usedConfigPath);
      const pinLines = config.members
        .filter((m) => m.pin)
        .map((m) => `${m.name.padEnd(16)} PIN ${m.pin}`);
      const body =
        `${branding.houseName} — first-run sign-ins, generated ${now()}\n\n` +
        `Deliver these passwords securely, then delete this file. They are hashed in the database;\n` +
        `this is the only plain copy. Change any of them with:\n` +
        `  bun server/seed.ts --set-secret <name> <secret>\n\n` +
        issued.join('\n') +
        (pinLines.length ? `\n\nWall PINs:\n${pinLines.join('\n')}\n` : '\n');
      mkdirSync(dirname(credentialsPath), { recursive: true });
      writeFileSync(credentialsPath, body, { mode: 0o600 });
      return { backupPath, credentialsPath, issued, configPath: usedConfigPath };
    } finally {
      db.close();
    }
  } finally {
    if (configPath) {
      if (prevEnv === undefined) delete process.env.BURROW_FAMILY_CONFIG;
      else process.env.BURROW_FAMILY_CONFIG = prevEnv;
    }
  }
}

if (import.meta.main) {
  const dbPath = defaultDbPath();
  try {
    const { backupPath, credentialsPath, issued, configPath } = await resetFamily(dbPath);
    const config = readFamilyConfig(configPath);
    const branding = readBranding(configPath);
    if (backupPath) {
      console.log(`Archived previous database → ${backupPath}`);
    }
    console.log(
      `Seeded ${branding.houseName} from ${configPath} (${config.members.length} family members, ${branding.coinName} enabled).`,
    );
    console.log(`\nCredentials written to ${credentialsPath}:\n`);
    for (const line of issued) console.log(`  ${line}`);
    const pins = config.members.filter((m) => m.pin);
    if (pins.length) {
      console.log('\nWall PINs:');
      for (const m of pins) console.log(`  ${m.name.padEnd(16)} ${m.pin}`);
    }
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}
