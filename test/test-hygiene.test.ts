import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test.each([
  ['successful export, switch, keeper and Map fixtures', [
    'test/verse-derive.test.ts', 'test/anki-switch-tool.test.ts', 'test/keeper-scopes.test.ts',
    'test/map-arrange.test.ts',
  ], 0],
  ['failed HTTP fixture setup', [
    '--preload', join(import.meta.dir, 'fixtures/refuse-test-server.ts'), 'test/request-body-binary.test.ts',
  ], 1],
] as const)('B1016-ISC-3 %s leave no temporary entries behind', (_name, args, exitCode) => {
  const root = mkdtempSync(join(tmpdir(), 'burrow-test-hygiene-'));
  try {
    const result = Bun.spawnSync([
      process.execPath, 'test', ...args,
    ], {
      cwd: join(import.meta.dir, '..'),
      env: { ...process.env, TMPDIR: root },
      timeout: 20_000,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(result.exitCode, result.stderr.toString()).toBe(exitCode);
    if (exitCode !== 0) expect(result.stderr.toString()).toContain('B1016 fixture server setup refused');
    expect(readdirSync(root)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
