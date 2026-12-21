/**
 * The sealed secrets store: connection keys a parent enters on a page, kept in
 * `connection_secrets` (core migration 015) sealed with AES-256-GCM.
 *
 * The master key is `BURROW_SECRET_KEY` (base64 or hex, at least 32 bytes). Two
 * sibling keys are derived from it with HKDF-SHA256: the AES key, and an HMAC
 * key whose tag over a fixed message (`key_check`) fingerprints the master key a
 * row was sealed under. Each row gets a fresh 96-bit iv, and its id is the
 * AES-GCM additional data, so a ciphertext copied to another row will not open.
 *
 * A row sealed under a different (or now unset) master key opens as
 * 'unreadable': the caller asks a parent to enter that key again. Plain keys
 * never leave this file except as openSecret's (or openSealed's) answer; errors
 * never carry them.
 */
import { createHmac, hkdfSync } from 'node:crypto';
import type { DB } from './db.ts';
import { badRequest } from './lib/http.ts';

const MIN_MASTER_BYTES = 32;
const AES_INFO = 'burrow connection secrets v1';
const CHECK_INFO = 'burrow key check v1';
const CHECK_MESSAGE = 'burrow key check';

interface Keys {
  aes: CryptoKey;
  check: string;
}

const enc = new TextEncoder();

/** The master key's bytes, or null when unset or invalid. Hex when it looks like hex, else strict base64. */
function masterBytes(): Uint8Array<ArrayBuffer> | null {
  const raw = (process.env.BURROW_SECRET_KEY ?? '').trim();
  if (!raw) return null;
  let bytes: Buffer;
  if (/^[0-9a-fA-F]+$/.test(raw) && raw.length % 2 === 0) {
    bytes = Buffer.from(raw, 'hex');
  } else if (/^[A-Za-z0-9+/]+={0,2}$/.test(raw) && raw.length % 4 === 0) {
    bytes = Buffer.from(raw, 'base64');
  } else {
    return null;
  }
  return bytes.byteLength >= MIN_MASTER_BYTES ? new Uint8Array(bytes) : null;
}

/** BURROW_SECRET_KEY is set and decodes to at least 32 bytes. */
export function secretsReady(): boolean {
  return masterBytes() !== null;
}

/** Derived keys, cached per process by a hash of the env value (never the value itself). */
const derived = new Map<string, Promise<Keys>>();

async function deriveKeys(master: Uint8Array<ArrayBuffer>): Promise<Keys> {
  const base = await crypto.subtle.importKey('raw', master, 'HKDF', false, ['deriveKey']);
  const hkdf = (info: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(info) });
  const aes = await crypto.subtle.deriveKey(hkdf(AES_INFO), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const hmac = await crypto.subtle.deriveKey(hkdf(CHECK_INFO), base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
  const tag = await crypto.subtle.sign('HMAC', hmac, enc.encode(CHECK_MESSAGE));
  return { aes, check: Buffer.from(tag).toString('base64') };
}

function currentKeys(): Promise<Keys> | null {
  const master = masterBytes();
  if (!master) return null;
  const h = new Bun.CryptoHasher('sha256');
  h.update(process.env.BURROW_SECRET_KEY!.trim());
  const slot = h.digest('hex');
  let keys = derived.get(slot);
  if (!keys) {
    keys = deriveKeys(master);
    derived.set(slot, keys);
  }
  return keys;
}

/** A key sealed for row `id`, not yet stored: what `encryptSecret` makes and `writeSealed` stores. */
export interface SealedSecret {
  readonly id: string;
  readonly ciphertext: Uint8Array;
  readonly iv: Uint8Array;
  readonly keyCheck: string;
}

/** The stored form of row `id`'s key, as `readSealed` reads it synchronously; `openSealed` opens it. */
export interface StoredSecret {
  readonly id: string;
  readonly ciphertext: Uint8Array;
  readonly iv: Uint8Array;
  readonly key_check: string;
}

/**
 * Encrypt `plain` for row `id` (the id is the additional data), writing nothing. Throws badRequest when
 * BURROW_SECRET_KEY is not ready. A caller that must store the key in the same instant as another change
 * encrypts first, then calls `writeSealed` inside its own synchronous transaction.
 */
export async function encryptSecret(id: string, plain: string): Promise<SealedSecret> {
  const pending = currentKeys();
  if (!pending) throw badRequest('set BURROW_SECRET_KEY (at least 32 bytes, base64 or hex) before storing keys');
  const keys = await pending;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(id) }, keys.aes, enc.encode(plain));
  return { id, ciphertext: new Uint8Array(sealed), iv, keyCheck: keys.check };
}

/** Store a key `encryptSecret` sealed (insert or replace). Synchronous, so it can sit inside a transaction. */
export function writeSealed(db: DB, sealed: SealedSecret, kind: string, setBy: string, at: string): void {
  db.query(
    `INSERT INTO connection_secrets (id, kind, ciphertext, iv, key_check, set_by, set_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, ciphertext = excluded.ciphertext, iv = excluded.iv,
       key_check = excluded.key_check, set_by = excluded.set_by, set_at = excluded.set_at`,
  ).run(sealed.id, kind, sealed.ciphertext, sealed.iv, sealed.keyCheck, setBy, at);
}

/** Seal `plain` under row `id` (insert or replace). Throws badRequest when BURROW_SECRET_KEY is not ready. */
export async function sealSecret(db: DB, id: string, kind: string, plain: string, setBy: string, at: string): Promise<void> {
  writeSealed(db, await encryptSecret(id, plain), kind, setBy, at);
}

/** Row `id`'s stored key, unopened, read synchronously; null when no row. */
export function readSealed(db: DB, id: string): StoredSecret | null {
  const row = db
    .query<{ ciphertext: Uint8Array; iv: Uint8Array; key_check: string }, [string]>(
      'SELECT ciphertext, iv, key_check FROM connection_secrets WHERE id = ?',
    )
    .get(id);
  return row ? { id, ...row } : null;
}

/** Whether two stored forms are the same sealing (same iv and ciphertext): a key replaced in between is not. */
export function sameSealed(a: StoredSecret | null, b: StoredSecret | null): boolean {
  if (a === null || b === null) return a === b;
  return a.key_check === b.key_check && Buffer.from(a.iv).equals(Buffer.from(b.iv)) && Buffer.from(a.ciphertext).equals(Buffer.from(b.ciphertext));
}

/** The plain key in a stored form `readSealed` returned; 'unreadable' when it cannot be opened under the current master key. */
export async function openSealed(row: StoredSecret): Promise<string | 'unreadable'> {
  const pending = currentKeys();
  if (!pending) return 'unreadable';
  const keys = await pending;
  if (row.key_check !== keys.check) return 'unreadable';
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(row.iv), additionalData: enc.encode(row.id) },
      keys.aes,
      new Uint8Array(row.ciphertext),
    );
    return new TextDecoder('utf-8', { fatal: true }).decode(plain);
  } catch {
    return 'unreadable';
  }
}

/** The plain key for row `id`; 'unreadable' when it cannot be opened under the current master key; null when no row. */
export async function openSecret(db: DB, id: string): Promise<string | 'unreadable' | null> {
  const row = readSealed(db, id);
  return row ? openSealed(row) : null;
}

/** Forget row `id`'s key. */
export function dropSecret(db: DB, id: string): void {
  db.query('DELETE FROM connection_secrets WHERE id = ?').run(id);
}

/**
 * Whether row `id` was sealed under the current master key, answered without
 * opening it: 'sealed' when its key check matches, 'unreadable' when it does
 * not (or no master key is set), null when there is no row. Synchronous, for a
 * page listing; openSecret stays the one that proves a row opens.
 */
export function secretState(db: DB, id: string): 'sealed' | 'unreadable' | null {
  const row = db.query<{ key_check: string }, [string]>('SELECT key_check FROM connection_secrets WHERE id = ?').get(id);
  if (!row) return null;
  const master = masterBytes();
  if (!master) return 'unreadable';
  const hmacKey = Buffer.from(hkdfSync('sha256', master, new Uint8Array(0), CHECK_INFO, 32));
  const check = createHmac('sha256', hmacKey).update(CHECK_MESSAGE).digest('base64');
  return row.key_check === check ? 'sealed' : 'unreadable';
}
