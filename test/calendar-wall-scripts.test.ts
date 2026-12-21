/**
 * The two the server scripts for the wall's key (run ISA wall-kit
 * ISC-145, calendar write plan v3 sections 14 and 19). They need root and are
 * run by hand, so here they are checked for what can be checked without it:
 * they parse, they refuse a non-root run before touching anything, the key is
 * read without echo and kept out of argv, and going back to read-only removes
 * only the wall's own drop-in and env file.
 */

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(import.meta.dir, '..', 'tools', 'calendar-write');
const SCRIPTS = ['wall-key.sh', 'wall-off.sh'];
const source = (name: string) => readFileSync(join(DIR, name), 'utf8');

test('both scripts parse and refuse a non-root run before doing anything', () => {
  if (process.getuid?.() === 0) return;
  for (const name of SCRIPTS) {
    expect(Bun.spawnSync(['bash', '-n', join(DIR, name)], { timeout: 10_000 }).exitCode, name).toBe(0);
    const run = Bun.spawnSync(['bash', join(DIR, name)], { stdin: new TextEncoder().encode('x\n'), timeout: 10_000, env: { PATH: process.env.PATH ?? '' } });
    expect(run.exitCode, name).toBe(1);
    expect(run.stderr.toString(), name).toContain('REFUSED: run this as root');
  }
});

test('the key is read hidden, written 0600 through a drop-in of its own, and never restarted by the key script', () => {
  const key = source('wall-key.sh');
  expect(key).toContain('IFS= read -r -s TOKEN');
  expect(key).toContain('chmod 0600 "$TMP_ENV"');
  expect(key).toContain('burrow.service.d/calendar-wall.conf');
  expect(key).toContain('EnvironmentFile=%s');
  expect(key).not.toMatch(/burrow\.service\.d\/calendar\.conf/);
  expect(key).not.toMatch(/^\s*systemctl /m);
  expect(key).toContain("if the parents' switch is off, or resumes if a parent already turned it on");
});

test('going back to read-only removes only the wall\'s drop-in and key, then restarts', () => {
  const off = source('wall-off.sh');
  expect(off).toContain('rm -f "$DROPIN" "$ENV_FILE"');
  expect(off).toContain('calendar-wall.conf) ;;');
  // Review notes: the key file's name is guarded too, and the running unit is checked afterwards.
  expect(off).toContain('calendar-wall.env) ;;');
  expect(off).toContain('-p DropInPaths -p EnvironmentFiles');
  expect(off).not.toMatch(/\|\s*grep\s+-q\b/);
  expect(off).toContain("grep -e '^HOUSE_CALENDAR_WRITE_TOKEN=' -e '^BURROW_CAL_WALL_REFRESH_TOKEN=' >/dev/null");
  expect(off.indexOf('systemctl restart burrow')).toBeLessThan(off.indexOf('/proc/$PID/environ'));
  expect(off).toMatch(/^systemctl restart burrow$/m);
  expect(off).not.toMatch(/rm .*calendar\.conf/);
});

test('wall-off.sh check pattern does not fail with SIGPIPE under pipefail on large environ', () => {
  const payload = `BURROW_CAL_WALL_REFRESH_TOKEN=secret\0${'OTHER_VAR=value_padding_1234567890\0'.repeat(5000)}`;
  const script = `
    set -euo pipefail
    if tr '\\0' '\\n' | grep '^BURROW_CAL_WALL_REFRESH_TOKEN=' >/dev/null; then
      echo "DETECTED"
    else
      echo "MISSED"
    fi
  `;
  const run = Bun.spawnSync(['bash', '-c', script], { stdin: new TextEncoder().encode(payload), timeout: 10_000 });
  expect(run.exitCode).toBe(0);
  expect(run.stdout.toString().trim()).toBe('DETECTED');
});
