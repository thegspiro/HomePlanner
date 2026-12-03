#!/usr/bin/env bun
/**
 * tools/harness-pass.ts — End-to-end harness pass (ISC-32):
 *   1. Seeds an isolated temporary database
 *   2. Launches `PORT=7790 bun server/index.ts`
 *   3. Polls `http://127.0.0.1:7790/healthz` until ready
 *   4. Runs doctor (`bun run verify-custom`)
 *   5. Drives `/panel` (1920×1080) and `/` (390×844) in headless Chrome, saving evidence to `./.harness/evidence`
 *   6. Tears down only the server it started and verifies evidence persists
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
const EVIDENCE_DIR = join(ROOT, '.harness', 'evidence');
const PORT = Number(process.env.BURROW_HARNESS_PORT ?? 7790);
const BASE_URL = `http://127.0.0.1:${PORT}`;

async function waitForHealthz(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/healthz`);
      if (res.ok) return;
    } catch {
      // wait for server boot
    }
    await Bun.sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}/healthz after ${timeoutMs}ms`);
}

async function main() {
  process.env.BURROW_DEMO_MODE = 'on';
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), 'burrow-harness-db-'));
  const dbPath = join(tmp, 'burrow.sqlite');

  const env = {
    ...process.env,
    PORT: String(PORT),
    BURROW_PORT: String(PORT),
    BURROW_DB: dbPath,
    BURROW_DEMO_MODE: 'on',
  };

  console.log('[harness] 1/5 seeding temporary database...');
  const seedRes = Bun.spawnSync(['bun', 'server/seed.ts'], {
    cwd: ROOT,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (seedRes.exitCode !== 0) {
    rmSync(tmp, { recursive: true, force: true });
    throw new Error(`seed failed:\n${seedRes.stderr.toString()}`);
  }

  console.log(`[harness] 2/5 launching server on ${BASE_URL}...`);
  const serverProc = Bun.spawn(['bun', 'server/index.ts'], {
    cwd: ROOT,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  try {
    await waitForHealthz(BASE_URL, 30_000);
    console.log('[harness] 3/5 /healthz ready; running doctor (verify-custom)...');

    const doctor = Bun.spawnSync(['bun', 'run', 'verify-custom'], {
      cwd: ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (doctor.exitCode !== 0) {
      throw new Error(`doctor (verify-custom) failed:\n${doctor.stderr.toString()}`);
    }

    console.log('[harness] 4/5 driving /panel (1920×1080) and / (390×844) in headless Chrome...');
    const drive = Bun.spawnSync(['bun', 'tools/verify-wall-browser.ts', '--all-views'], {
      cwd: ROOT,
      env: {
        ...env,
        BURROW_WALL_VERIFY_URL: BASE_URL,
        BURROW_EVIDENCE_DIR: EVIDENCE_DIR,
      },
      stdout: 'inherit',
      stderr: 'inherit',
    });
    if (drive.exitCode !== 0) {
      throw new Error('verify-wall-browser --all-views failed');
    }

    const report = {
      ok: true,
      target: BASE_URL,
      timestamp: new Date().toISOString(),
      files: [
        'wall-home-1920x1080.png',
        'wall-map-1920x1080.png',
        'daily-burrow-1920x1080.png',
        'portal-390x844.png',
      ],
    };
    writeFileSync(join(EVIDENCE_DIR, 'harness-report.json'), JSON.stringify(report, null, 2) + '\n');
  } finally {
    console.log('[harness] 5/5 tearing down server...');
    try {
      serverProc.kill();
      await serverProc.exited;
    } catch {}
    rmSync(tmp, { recursive: true, force: true });
  }

  for (const f of ['harness-report.json', 'wall-home-1920x1080.png', 'portal-390x844.png']) {
    if (!existsSync(join(EVIDENCE_DIR, f))) {
      throw new Error(`Missing harness evidence file after teardown: ${f}`);
    }
  }
  console.log(`[harness] PASSED — evidence persisted in ${EVIDENCE_DIR}`);
}

if (import.meta.main) {
  await main();
}
