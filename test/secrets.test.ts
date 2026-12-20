// The sealed secrets store (server/secrets.ts): connection keys a parent enters on a page, sealed with AES-256-GCM
// under BURROW_SECRET_KEY. A wrong master key or a ciphertext moved to another row opens as 'unreadable', never as
// garbage; the plain key is stored nowhere; and the table is withheld from the export (a restore asks again).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { openDb, type DB } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import { NOT_IN_THE_EXPORT } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { dropSecret, openSecret, sealSecret, secretsReady } from '../server/secrets.ts';

const ALEX = userId('Alex');
const AT = '2026-12-20T15:00:00.000Z';
const PLAIN = 'immich-api-key-Zq7xV3pL9wTb2NcR';
const MASTER_A = Buffer.alloc(32, 7).toString('base64');
const MASTER_B = 'ab'.repeat(32); // hex, 32 bytes

const savedKey = process.env.BURROW_SECRET_KEY;
let db: DB;
beforeEach(() => {
  process.env.BURROW_SECRET_KEY = MASTER_A;
  db = openDb(':memory:', allMigrations());
  seedUsers(db);
});
afterEach(() => {
  db.close();
  if (savedKey === undefined) delete process.env.BURROW_SECRET_KEY;
  else process.env.BURROW_SECRET_KEY = savedKey;
});

describe('sealed secrets', () => {
  test('seal then open returns the plain key', async () => {
    expect(secretsReady()).toBe(true);
    await sealSecret(db, 'immich:s2', 'immich', PLAIN, ALEX, AT);
    expect(await openSecret(db, 'immich:s2')).toBe(PLAIN);
    // upsert: sealing again replaces the key
    await sealSecret(db, 'immich:s2', 'immich', 'second-key', ALEX, AT);
    expect(await openSecret(db, 'immich:s2')).toBe('second-key');
    expect(db.query('SELECT COUNT(*) AS n FROM connection_secrets').get()).toEqual({ n: 1 });
    dropSecret(db, 'immich:s2');
    expect(await openSecret(db, 'immich:s2')).toBeNull();
    expect(await openSecret(db, 'never-set')).toBeNull();
  });

  test('a hex master key works too', async () => {
    process.env.BURROW_SECRET_KEY = MASTER_B;
    expect(secretsReady()).toBe(true);
    await sealSecret(db, 'immich:s2', 'immich', PLAIN, ALEX, AT);
    expect(await openSecret(db, 'immich:s2')).toBe(PLAIN);
  });

  test('without BURROW_SECRET_KEY: secretsReady() is false and sealSecret throws', async () => {
    delete process.env.BURROW_SECRET_KEY;
    expect(secretsReady()).toBe(false);
    const err = await sealSecret(db, 'immich:s2', 'immich', PLAIN, ALEX, AT).then(() => null, (e) => e);
    expect(err?.status).toBe(400);
    expect(String(err?.message)).not.toContain(PLAIN);
    expect(db.query('SELECT COUNT(*) AS n FROM connection_secrets').get()).toEqual({ n: 0 });
  });

  test('a key shorter than 32 bytes is not ready', async () => {
    process.env.BURROW_SECRET_KEY = Buffer.alloc(31, 1).toString('base64');
    expect(secretsReady()).toBe(false);
    process.env.BURROW_SECRET_KEY = 'ab'.repeat(31);
    expect(secretsReady()).toBe(false);
    process.env.BURROW_SECRET_KEY = 'not a key at all!';
    expect(secretsReady()).toBe(false);
    const err = await sealSecret(db, 'immich:s2', 'immich', PLAIN, ALEX, AT).then(() => null, (e) => e);
    expect(err?.status).toBe(400);
  });

  test("a different master key opens as 'unreadable' (and the row is kept)", async () => {
    await sealSecret(db, 'immich:s2', 'immich', PLAIN, ALEX, AT);
    process.env.BURROW_SECRET_KEY = MASTER_B;
    expect(await openSecret(db, 'immich:s2')).toBe('unreadable');
    expect(db.query('SELECT COUNT(*) AS n FROM connection_secrets').get()).toEqual({ n: 1 });
    delete process.env.BURROW_SECRET_KEY;
    expect(await openSecret(db, 'immich:s2')).toBe('unreadable');
    process.env.BURROW_SECRET_KEY = MASTER_A;
    expect(await openSecret(db, 'immich:s2')).toBe(PLAIN);
  });

  test("ciphertext copied to another row id opens as 'unreadable'", async () => {
    await sealSecret(db, 'immich:s2', 'immich', PLAIN, ALEX, AT);
    db.query(
      `INSERT INTO connection_secrets (id, kind, ciphertext, iv, key_check, set_by, set_at)
       SELECT 'immich:s3', kind, ciphertext, iv, key_check, set_by, set_at FROM connection_secrets WHERE id = 'immich:s2'`,
    ).run();
    expect(await openSecret(db, 'immich:s3')).toBe('unreadable');
    expect(await openSecret(db, 'immich:s2')).toBe(PLAIN);
  });

  test('the plain key appears nowhere in the stored row', async () => {
    await sealSecret(db, 'immich:s2', 'immich', PLAIN, ALEX, AT);
    const row = db.query<Record<string, unknown>, []>('SELECT * FROM connection_secrets').get()!;
    const plainHex = Buffer.from(PLAIN).toString('hex');
    const plainB64 = Buffer.from(PLAIN).toString('base64');
    for (const [column, value] of Object.entries(row)) {
      const bytes = value instanceof Uint8Array ? Buffer.from(value) : Buffer.from(String(value));
      for (const text of [bytes.toString('utf8'), bytes.toString('latin1'), bytes.toString('hex'), bytes.toString('base64')]) {
        expect(text, column).not.toContain(PLAIN);
        expect(text, column).not.toContain(plainHex);
        expect(text, column).not.toContain(plainB64);
      }
    }
    expect((row.iv as Uint8Array).byteLength).toBe(12);
  });

  test('connection_secrets is listed in NOT_IN_THE_EXPORT', () => {
    expect(NOT_IN_THE_EXPORT.connection_secrets).toBe('encrypted connection keys; a restore asks a parent to enter them again');
  });
});
