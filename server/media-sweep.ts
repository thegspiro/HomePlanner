import { openDb, defaultDbPath } from './db.ts';
import { allMigrations } from './modules/index.ts';
import { MEDIA_DIR, referencedMedia, sweepUnreferencedMedia, type MediaRow } from './media.ts';

/**
 * Run the nightly media sweep once, by hand.
 *
 * `backup()` already does this every night; this exists so the same decision
 * can be inspected and made on demand — after a bulk delete, or when the
 * restore drill is complaining about a `media` count nobody can explain.
 *
 * `--dry-run` lists exactly what would go and deletes nothing. The listing is
 * computed from the same predicate the sweep uses, not a second one written to
 * agree with it: the rows are read, filtered by reference and age, and printed
 * — then the sweep is simply not called.
 */

type Aged = Pick<MediaRow, 'id' | 'ext' | 'created_at'> & { bytes: number };

export function unreferencedOlderThan(
  db: ReturnType<typeof openDb>,
  olderThanMs: number,
  nowMs = Date.now(),
): Aged[] {
  const referenced = new Set(referencedMedia(db));
  const cutoff = nowMs - olderThanMs;
  return db
    .query<Aged, []>('SELECT id, ext, bytes, created_at FROM media ORDER BY created_at')
    .all()
    .filter((row) => {
      if (referenced.has(row.id)) return false;
      const age = Date.parse(row.created_at);
      return Number.isFinite(age) && age < cutoff;
    });
}

if (import.meta.main) {
  const dry = process.argv.includes('--dry-run');
  const windowMs = 24 * 60 * 60 * 1000;

  const db = openDb(defaultDbPath(), allMigrations());
  const candidates = unreferencedOlderThan(db, windowMs);

  console.log(`database  ${defaultDbPath()}`);
  console.log(`media     ${MEDIA_DIR}`);
  console.log(`window    unreferenced for more than 24h`);

  if (dry) {
    for (const row of candidates) {
      console.log(`  would sweep  ${row.id}.${row.ext}  ${row.bytes} bytes  uploaded ${row.created_at}`);
    }
    console.log(`media sweep: ${candidates.length} row(s) — DRY RUN, nothing deleted`);
  } else {
    const swept = sweepUnreferencedMedia(db, { olderThanMs: windowMs });
    for (const id of swept) console.log(`  swept  ${id}`);
    console.log(`media sweep: ${swept.length} row(s)`);
  }

  db.close();
}
