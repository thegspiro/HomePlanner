// examples/pi-kiosk/setup-kiosk.sh, run under POSIX sh with systemctl, sudo, id and chromium
// stubbed: a dry run changes nothing, a real run writes the user unit with both placeholders filled,
// only the opt-in flags call raspi-config, and a URL that is not a plain /panel address (or a run
// as root) is refused before anything is written.
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dir, '..', 'examples', 'pi-kiosk', 'setup-kiosk.sh');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function pi(uid = 1000) {
  const root = mkdtempSync(join(tmpdir(), 'pi-kiosk-'));
  roots.push(root);
  const bin = join(root, 'bin');
  const home = join(root, 'home');
  mkdirSync(bin);
  mkdirSync(home);
  const log = join(root, 'calls.log');
  const stub = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  stub('systemctl', `echo "systemctl $*" >> '${log}'`);
  stub('sudo', `echo "sudo $*" >> '${log}'`);
  stub('chromium', 'exit 0');
  stub('id', `echo ${uid}`);
  const run = (...args: string[]) => {
    const out = Bun.spawnSync(['sh', SCRIPT, ...args], { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` } });
    return { code: out.exitCode, text: out.stdout.toString() + out.stderr.toString() };
  };
  const unit = join(home, '.config', 'systemd', 'user', 'homeplanner-kiosk.service');
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  return { run, unit, calls, bin };
}

describe('setup-kiosk.sh', () => {
  test('a dry run prints the steps and changes nothing', () => {
    const p = pi();
    const out = p.run('--url', 'http://192.168.1.50:7780/panel', '--no-blanking', '--dry-run');
    expect(out.code).toBe(0);
    expect(out.text).toContain('[dry-run] systemctl --user enable homeplanner-kiosk.service');
    expect(out.text).toContain('[dry-run] sudo raspi-config nonint do_blanking 1');
    expect(existsSync(p.unit)).toBe(false);
    expect(p.calls()).toEqual([]);
  });

  test('a real run writes the unit with the browser and the wall filled in, and enables it', () => {
    const p = pi();
    const out = p.run('--url', 'http://192.168.1.50:7780/panel?a=1&b=2');
    expect(out.code).toBe(0);
    const unit = readFileSync(p.unit, 'utf8');
    expect(unit).toContain('Environment=HOMEPLANNER_WALL_URL=http://192.168.1.50:7780/panel?a=1&b=2\n');
    expect(unit).toContain(`ExecStart=${join(p.bin, 'chromium')} \\\n`);
    expect(unit.split('\n').filter((line) => !line.startsWith('#') && line.includes('@'))).toEqual([]);
    expect(p.calls()).toEqual(['systemctl --user daemon-reload', 'systemctl --user enable homeplanner-kiosk.service']);
  });

  test('system settings change only when asked', () => {
    const p = pi();
    expect(p.run('--url', 'http://pi.lan/panel', '--no-blanking', '--autologin').code).toBe(0);
    expect(p.calls().filter((call) => call.startsWith('sudo'))).toEqual([
      'sudo raspi-config nonint do_blanking 1',
      'sudo raspi-config nonint do_boot_behaviour B4',
    ]);
  });

  test('anything but a plain /panel address is refused before a file is written', () => {
    for (const url of ['', 'ftp://x/panel', 'http://x/other', 'http://x:7780/panel;rm -rf ~', 'http://x/panel?a=$(id)', 'http://x/panel\nExecStart=/bin/sh']) {
      const p = pi();
      const out = p.run('--url', url);
      expect(out.code, JSON.stringify(url)).toBe(2);
      expect(existsSync(p.unit)).toBe(false);
      expect(p.calls()).toEqual([]);
    }
  });

  test('it will not run as root', () => {
    const p = pi(0);
    const out = p.run('--url', 'http://192.168.1.50:7780/panel');
    expect(out.code).toBe(2);
    expect(out.text).toContain('not root');
    expect(existsSync(p.unit)).toBe(false);
  });
});
