import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import { resolvePassage } from '../server/modules/scriptorium/esv.ts';
import {
  FAMILY,
  PASSPHRASE_WORDS,
  familyConfigPath,
  normalizeFamilyRole,
  normalizePronoun,
  passphrase,
  readFamilyConfig,
  resolveFamilyConfigPath,
  seed,
} from '../server/seed.ts';
import { resetFamily } from '../tools/reset-family.ts';

const ROOT = join(import.meta.dir, '..');

describe('ISC-7, ISC-46, ISC-49 seed starter, pronouns, family.local.json, and safe reset-family', () => {
  test('data/esv.json is absent and seed() populates family, pronouns, public-domain verses, and catechism', () => {
    expect(existsSync(join(ROOT, 'data/esv.json'))).toBe(false);

    const tmp = mkdtempSync(join(tmpdir(), 'burrow-seed-starter-'));
    const db = openDb(join(tmp, 'starter.sqlite'), allMigrations());
    try {
      const counts = seed(db);
      const userCount = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM users').get()!.n;
      const cardCount = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM cards').get()!.n;
      expect(userCount).toBe(FAMILY.length);
      expect(counts.verses).toBeGreaterThanOrEqual(12);
      expect(counts.catechism).toBeGreaterThanOrEqual(5);
      expect(cardCount).toBeGreaterThan(50);

      // ISC-46: pronouns seeded from data/family.json
      const rows = db
        .query<{ slug: string; pronoun: string }, []>(
          "SELECT slug, pronoun FROM users WHERE slug IN ('leo', 'eli', 'maya', 'nora') ORDER BY slug",
        )
        .all();
      expect(rows).toEqual([
        { slug: 'eli', pronoun: 'him' },
        { slug: 'leo', pronoun: 'him' },
        { slug: 'maya', pronoun: 'her' },
        { slug: 'nora', pronoun: 'her' },
      ]);

      const passage = resolvePassage('Psalm 23:1');
      expect(passage.kind).toBe('ok');
      if (passage.kind === 'ok') {
        expect(passage.canonical).toBe('Psalm 23:1');
        expect(passage.verses[0]?.text).toContain('The LORD is my shepherd');
      }
    } finally {
      db.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('normalizeFamilyRole and normalizePronoun map parent/child and pronouns cleanly', () => {
    expect(normalizeFamilyRole('parent')).toBe('admin');
    expect(normalizeFamilyRole('admin')).toBe('admin');
    expect(normalizeFamilyRole('child')).toBe('member');
    expect(normalizeFamilyRole('member')).toBe('member');
    expect(normalizeFamilyRole('guest')).toBe('guest');

    expect(normalizePronoun('him')).toBe('him');
    expect(normalizePronoun('he')).toBe('him');
    expect(normalizePronoun('her')).toBe('her');
    expect(normalizePronoun('she')).toBe('her');
    expect(normalizePronoun(null)).toBeNull();

    const tmp = mkdtempSync(join(tmpdir(), 'burrow-role-norm-'));
    try {
      const customPath = join(tmp, 'family.local.json');
      writeFileSync(
        customPath,
        JSON.stringify({
          houseName: 'The Oak House',
          dailyTitle: 'The Daily Oak',
          coinName: 'Oak Coins',
          members: [
            { name: 'Jordan', username: 'jordan', role: 'parent', glyph: '🌲', pronoun: 'him' },
            { name: 'Riley', username: 'riley', role: 'child', glyph: '🐿️', pronoun: 'her', pin: '1234' },
          ],
        }),
      );
      const cfg = readFamilyConfig(customPath);
      expect(cfg.members[0]?.role).toBe('admin');
      expect(cfg.members[0]?.pronoun).toBe('him');
      expect(cfg.members[1]?.role).toBe('member');
      expect(cfg.members[1]?.pronoun).toBe('her');

      const prevEnv = process.env.BURROW_FAMILY_CONFIG;
      process.env.BURROW_FAMILY_CONFIG = customPath;
      try {
        expect(familyConfigPath()).toBe(customPath);
      } finally {
        if (prevEnv === undefined) delete process.env.BURROW_FAMILY_CONFIG;
        else process.env.BURROW_FAMILY_CONFIG = prevEnv;
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('familyConfigPath prefers data/family.local.json when present and gitignore excludes it', () => {
    const gitignore = readFileSync(join(ROOT, '.gitignore'), 'utf8');
    expect(gitignore).toContain('data/family.local.json');

    const localPath = join(ROOT, 'data/family.local.json');
    const hadLocal = existsSync(localPath);
    const prevEnv = process.env.BURROW_FAMILY_CONFIG;
    delete process.env.BURROW_FAMILY_CONFIG;
    try {
      if (!hadLocal) {
        writeFileSync(localPath, readFileSync(join(ROOT, 'data/family.json'), 'utf8'));
      }
      expect(familyConfigPath()).toBe(localPath);
    } finally {
      if (!hadLocal && existsSync(localPath)) {
        rmSync(localPath, { force: true });
      }
      if (prevEnv !== undefined) process.env.BURROW_FAMILY_CONFIG = prevEnv;
    }
  });

  test('reset-family requires --yes when activity rows exist and checkpoints WAL into the backup', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'burrow-reset-yes-'));
    const dbPath = join(tmp, 'burrow.sqlite');
    try {
      const db = openDb(dbPath, allMigrations());
      seed(db);
      db.query('INSERT INTO audit_log (actor, action, target, meta, at) VALUES (?, ?, ?, ?, ?)').run(
        'user:alex',
        'test.activity',
        null,
        '{}',
        new Date().toISOString(),
      );
      db.close();

      await expect(resetFamily(dbPath, { yes: false })).rejects.toThrow(/--yes/);

      const res = await resetFamily(dbPath, { yes: true });
      expect(res.backupPath).not.toBeNull();
      expect(existsSync(res.backupPath!)).toBe(true);

      // Verify the WAL frame written before close was checkpointed into the archived .sqlite backup
      const archived = new Database(res.backupPath!);
      try {
        const count = archived.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM audit_log').get()!.n;
        expect(count).toBe(1);
      } finally {
        archived.close();
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('ISC-36: test/ and test/fixtures/ carry only public-domain KJV verses and zero ESV-only phrases', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
      });
    const forbidden = new RegExp(
      [
        'K' + 'eith Verses',
        'I will recount ' + 'all of your wonderful deeds',
        'by the power of the Holy Spirit ' + 'you may abound in hope',
        'exact imprint ' + 'of his nature',
        'Older men are to be ' + 'sober-minded',
        'piercing to the division ' + 'of soul and of spirit',
      ].join('|'),
      'i',
    );
    const hits: string[] = [];
    for (const file of walk(join(ROOT, 'test'))) {
      if (!/\.(ts|tsx|json|yaml)$/.test(file)) continue;
      const text = readFileSync(file, 'utf8');
      if (forbidden.test(text)) hits.push(file);
    }
    expect(hits).toEqual([]);
  });

  test('ISC-56: PASSPHRASE_WORDS has 32 distinct words, passphrase() uses CSPRNG with >= 9B combinations, and seed.ts has zero Math.random', () => {
    expect(PASSPHRASE_WORDS.length).toBeGreaterThanOrEqual(32);
    expect(new Set(PASSPHRASE_WORDS).size).toBe(PASSPHRASE_WORDS.length);
    const totalSpace = PASSPHRASE_WORDS.length ** 4 * 9000;
    expect(totalSpace).toBeGreaterThanOrEqual(9_000_000_000);

    for (let i = 0; i < 20; i++) {
      const p = passphrase();
      expect(p).toMatch(/^[a-z]+-[a-z]+-[a-z]+-[a-z]+-\d{4}$/);
      const parts = p.split('-');
      expect(parts.length).toBe(5);
      for (const word of parts.slice(0, 4)) {
        expect(PASSPHRASE_WORDS).toContain(word as (typeof PASSPHRASE_WORDS)[number]);
      }
      const num = Number(parts[4]);
      expect(num).toBeGreaterThanOrEqual(1000);
      expect(num).toBeLessThanOrEqual(9999);
    }

    const seedSource = readFileSync(join(ROOT, 'server/seed.ts'), 'utf8');
    expect(seedSource).not.toContain('Math.random');
  });

  test('ISC-57: resolveFamilyConfigPath checks BURROW_DB dirname family.local.json and resetFamily checks running server for custom dbPath', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'burrow-docker-cfg-'));
    const prevConfigEnv = process.env.BURROW_FAMILY_CONFIG;
    const prevDbEnv = process.env.BURROW_DB;
    const prevPortEnv = process.env.BURROW_PORT;
    const prevAllowEnv = process.env.BURROW_RESET_ALLOW_RUNNING;
    delete process.env.BURROW_FAMILY_CONFIG;
    delete process.env.BURROW_RESET_ALLOW_RUNNING;
    try {
      const customDir = join(tmp, 'srv/burrow');
      mkdirSync(customDir, { recursive: true });
      const customDbPath = join(customDir, 'family.sqlite');
      const dockerVolumeFamilyPath = join(customDir, 'family.local.json');
      process.env.BURROW_DB = customDbPath;
      writeFileSync(dockerVolumeFamilyPath, readFileSync(join(ROOT, 'data/family.json'), 'utf8'));
      expect(resolveFamilyConfigPath()).toBe(dockerVolumeFamilyPath);

      const srv = Bun.serve({
        port: 0,
        fetch(req) {
          if (new URL(req.url).pathname === '/healthz') {
            return new Response('ok', { status: 200 });
          }
          return new Response('not found', { status: 404 });
        },
      });
      try {
        process.env.BURROW_PORT = String(srv.port);
        await expect(resetFamily(customDbPath, { yes: true })).rejects.toThrow(
          /Stop the running Burrow server first/,
        );

        const res = await resetFamily(customDbPath, { yes: true, skipServerCheck: true });
        expect(res.configPath).toBe(dockerVolumeFamilyPath);
        expect(res.issued.length).toBe(FAMILY.length);
      } finally {
        srv.stop(true);
      }
    } finally {
      if (prevConfigEnv === undefined) delete process.env.BURROW_FAMILY_CONFIG;
      else process.env.BURROW_FAMILY_CONFIG = prevConfigEnv;
      if (prevDbEnv === undefined) delete process.env.BURROW_DB;
      else process.env.BURROW_DB = prevDbEnv;
      if (prevPortEnv === undefined) delete process.env.BURROW_PORT;
      else process.env.BURROW_PORT = prevPortEnv;
      if (prevAllowEnv === undefined) delete process.env.BURROW_RESET_ALLOW_RUNNING;
      else process.env.BURROW_RESET_ALLOW_RUNNING = prevAllowEnv;
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
