import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { exportDifferences, filesUnder, sidecarExportPath } from './lib/export-differences.ts';

/**
 * The golden round trip (#115): restore an export into scratch files, export
 * the restored database again, and require every file of the second export to
 * be byte-identical to the first. Only the manifest's `exported_at` line may
 * differ. Every differing path is printed and any difference exits non-zero.
 *
 *   bun run roundtrip [export-dir] [--keep]
 *
 * The export dir defaults to the committed `export/` (the golden export) and
 * is only read. Everything written goes under one fresh folder in the system
 * temp dir, removed afterwards unless `--keep` says otherwise. Nothing here
 * opens `var/` or the live instance: the restore and the second export run in
 * a child process whose database, media, export, narration and video paths
 * all point into that folder (`MEDIA_DIR` is fixed when `media.ts` loads, so
 * only a process started with `BURROW_MEDIA` at the scratch media exports the
 * restored pictures; see `secondGeneration` in the restore drill). This
 * process imports nothing from the app but the comparison itself
 * (`lib/export-differences.ts`, which reads only the two folders).
 */

const REPO = resolve(import.meta.dir, '..');

/** The argument that makes this file the child that restores and exports. Only this file passes it. */
const INSIDE = '--inside';

function within(path: string, folder: string): boolean {
  const rel = relative(resolve(folder), resolve(path));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function scratchPaths(scratch: string) {
  return {
    db: join(scratch, 'restored.sqlite'),
    media: join(scratch, 'restored.sqlite-media'),
    export: join(scratch, 'export'),
    narration: join(scratch, 'narration'),
    videos: join(scratch, 'videos'),
  };
}

/** Restore `exportDir` into `scratch`, then export the restored database into `scratch/export`. */
async function inside(exportDir: string, scratch: string): Promise<void> {
  const paths = scratchPaths(scratch);
  // Dynamic imports, after the parent set the environment: these modules fix
  // their paths at load.
  const { defaultDbPath, openDb } = await import('./db.ts');
  const { MEDIA_DIR } = await import('./media.ts');
  const { restore } = await import('./restore-drill.ts');
  const { collectExport } = await import('./export.ts');
  const { allMigrations, MODULES } = await import('./modules/index.ts');
  for (const [name, path] of [['database', defaultDbPath()], ['media', MEDIA_DIR]] as const) {
    if (!within(path, scratch)) throw new Error(`the round trip's ${name} path ${path} is outside its scratch folder ${scratch}`);
  }

  restore(exportDir, paths.db, paths.media);
  const db = openDb(paths.db, allMigrations());
  let files: ReturnType<typeof collectExport>;
  try {
    // No prior export to re-adopt media from: every picture in the second
    // export must have come back through the restore.
    files = collectExport(db, MODULES);
  } finally {
    db.close();
  }
  for (const file of files) {
    const path = join(paths.export, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.bytes ?? file.content ?? '');
  }
}

if (import.meta.main && process.argv[2] === INSIDE) {
  await inside(process.argv[3]!, process.argv[4]!);
} else if (import.meta.main) {
  const args = process.argv.slice(2);
  const keep = args.includes('--keep');
  const exportDir = resolve(args.find((arg) => arg !== '--keep') ?? join(REPO, 'export'));
  if (!existsSync(join(exportDir, 'manifest.json'))) {
    console.error(`${exportDir} has no manifest.json; it is not an export`);
    process.exit(2);
  }
  const golden = filesUnder(exportDir);

  const scratch = mkdtempSync(join(tmpdir(), 'burrow-roundtrip-'));
  if (within(scratch, join(REPO, 'var'))) throw new Error(`refusing a scratch folder inside var/: ${scratch}`);
  const paths = scratchPaths(scratch);
  let ok = false;
  try {
    const child = Bun.spawnSync([process.execPath, import.meta.path, INSIDE, exportDir, scratch], {
      env: {
        ...process.env,
        BURROW_DB: paths.db,
        BURROW_MEDIA: paths.media,
        BURROW_EXPORT: paths.export,
        BURROW_NARRATION: paths.narration,
        BURROW_VIDEOS: paths.videos,
        BURROW_ANKI_MANIFEST: '',
      },
      stdout: 'inherit',
      stderr: 'inherit',
    });
    if (child.exitCode !== 0) {
      console.error(`the restore or the second export failed (exit ${child.exitCode}); the output is above`);
    } else {
      const problems = exportDifferences(exportDir, paths.export);
      for (const problem of problems) console.log(`✗ ${problem}`);
      ok = problems.length === 0;
      console.log(
        ok
          ? `${golden.filter(path => !sidecarExportPath(path)).length} database-owned files byte-identical after restore and export (manifest exported_at ignored; sidecar paths excluded)`
          : `${problems.length} of ${new Set([...golden, ...filesUnder(paths.export)].filter(path => !sidecarExportPath(path))).size} database-owned paths differ`,
      );
    }
  } finally {
    if (keep) console.log(`kept the scratch folder: ${scratch}`);
    else rmSync(scratch, { recursive: true, force: true });
  }
  console.log(ok ? 'ROUND TRIP PASSED' : 'ROUND TRIP FAILED');
  process.exit(ok ? 0 : 1);
}
