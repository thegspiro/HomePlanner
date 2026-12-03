/** Identifiers and clocks. Kept in one place so tests can reason about both. */

/** A random, prefixed id. Use for things created at runtime. */
export function rid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
}

/**
 * A deterministic, prefixed id derived from stable parts.
 *
 * Seeding uses this so that re-running the seed produces byte-identical ids and
 * an `INSERT OR IGNORE` is genuinely idempotent (ISC-60) — no "does this row
 * already exist" lookup, and no duplicate on the second run.
 */
export function did(prefix: string, ...parts: string[]): string {
  const h = new Bun.CryptoHasher('sha256');
  h.update(parts.join(' '));
  return `${prefix}_${h.digest('hex').slice(0, 20)}`;
}

export function now(): string {
  return new Date().toISOString();
}

export function sha256(s: string): string {
  return new Bun.CryptoHasher('sha256').update(s).digest('hex');
}

/** A URL-safe slug. Used for deck slugs and user slugs. */
export function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-');
}
