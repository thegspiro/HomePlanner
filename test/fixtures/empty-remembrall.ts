import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../../server/db.ts';
import { writeExport } from '../../server/export.ts';
import { allMigrations } from '../../server/modules/index.ts';

/**
 * Copies the scriptorium/ folder of an empty Burrow's export into `exportDir`.
 * A restore requires a Remembrall (#130), so a hand-built older-format export
 * carries this one.
 */
export function addEmptyRemembrall(exportDir: string): void {
  const scratch = mkdtempSync(join(tmpdir(), 'burrow-empty-remembrall-'));
  try {
    const emptyBurrow = openDb(':memory:', allMigrations());
    try {
      writeExport(emptyBurrow, scratch);
    } finally {
      emptyBurrow.close();
    }
    cpSync(join(scratch, 'scriptorium'), join(exportDir, 'scriptorium'), { recursive: true });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
