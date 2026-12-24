// tools/auto-update.sh against a real git clone of a local "GitHub" remote, with a fake `docker`
// on PATH that records every call and fails on request. Proves the order the nightly update keeps:
// nothing happens when main has not moved; a verified snapshot comes before the code moves; a failed
// snapshot, a stopped stack, local edits or a branch that cannot fast-forward leave everything as
// it was; a failed build puts the code back so the next night tries again; a server that does not
// come back is reported loudly but not rolled back (its migrations may already have run).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';

const SCRIPT = join(import.meta.dir, '..', 'tools', 'auto-update.sh');

let tmp: string;
let bin: string;
let n = 0;

function sh(cmd: string[], cwd: string, env: Record<string, string> = {}) {
  const p = Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' });
  return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
}
function git(cwd: string, ...args: string[]) {
  const r = sh(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], cwd);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.out}`);
  return r.out.trim();
}

/** A remote with one commit, a clone of it (the house's install), and a second working copy to push from. */
function setup() {
  const dir = join(tmp, `case-${++n}`);
  mkdirSync(dir);
  const origin = join(dir, 'origin.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  const dev = join(dir, 'dev');
  git(dir, 'clone', '-q', origin, dev);
  writeFileSync(join(dev, 'docker-compose.yml'), 'services: {}\n');
  git(dev, 'add', '.');
  git(dev, 'commit', '-q', '-m', 'one');
  git(dev, 'push', '-q', 'origin', 'HEAD:main');
  const home = join(dir, 'homeplanner');
  git(dir, 'clone', '-q', origin, home);
  const calls = join(dir, 'docker-calls.log');
  const push = (name: string) => {
    writeFileSync(join(dev, name), name);
    git(dev, 'add', '.');
    git(dev, 'commit', '-q', '-m', name);
    git(dev, 'push', '-q', 'origin', 'HEAD:main');
    return git(dev, 'rev-parse', 'HEAD');
  };
  return { dir, home, calls, push, head: () => git(home, 'rev-parse', 'HEAD') };
}

/** As a run leaves it: the checkout's commit is the one in the container. */
function deployed(c: ReturnType<typeof setup>) {
  writeFileSync(join(c.home, '.git', 'homeplanner-update.deployed'), `${c.head()}\n`);
}

function run(c: ReturnType<typeof setup>, fail = '', ...args: string[]) {
  return runWith(c, { FAKE_DOCKER_FAIL: fail }, ...args);
}
function runWith(c: ReturnType<typeof setup>, env: Record<string, string>, ...args: string[]) {
  const r = sh(['sh', SCRIPT, '--dir', c.home, ...args], c.dir, {
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_DOCKER_LOG: c.calls,
    FAKE_DOCKER_FAIL: '',
    HOMEPLANNER_UPDATE_WAIT: '0',
    ...env,
  });
  const calls = existsSync(c.calls) ? readFileSync(c.calls, 'utf8').trim().split('\n') : [];
  return { ...r, calls };
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'auto-update-'));
  bin = join(tmp, 'bin');
  mkdirSync(bin);
  // The fake docker: logs its arguments; FAKE_DOCKER_FAIL names the step that fails
  // (snapshot, build, up, health) or `stopped` for a stack that is not running.
  writeFileSync(
    join(bin, 'docker'),
    `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_DOCKER_LOG"
case "$*" in
  "compose version") exit 0 ;;
  *"ps --status running --quiet burrow"*) [ "$FAKE_DOCKER_FAIL" = stopped ] || echo abc123; exit 0 ;;
  *"run snapshot"*) [ "$FAKE_DOCKER_FAIL" = snapshot ] && exit 1; echo "snapshot /app/var/backups/burrow-x.sqlite"; exit 0 ;;
  *"compose build"*)
    [ "$FAKE_DOCKER_FAIL" = build ] && exit 1
    # The operator (or a shutdown) stops the job mid-build: TERM to the updater.
    [ "$FAKE_DOCKER_FAIL" = killbuild ] && { kill -TERM "$PPID"; exit 1; }
    exit 0 ;;
  *"compose up -d"*) [ "$FAKE_DOCKER_FAIL" = up ] && exit 1; exit 0 ;;
  *healthz*)
    [ "$FAKE_DOCKER_FAIL" = health ] && exit 1
    # Run the updater's own probe for real (compose exec -T burrow <bun -e CODE>).
    [ -n "\${FAKE_DOCKER_REAL_HEALTH:-}" ] && { shift 4; exec "$@"; }
    exit 0 ;;
esac
exit 0
`,
  );
  chmodSync(join(bin, 'docker'), 0o755);
});

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('auto-update.sh', () => {
  test('main has not moved: says so and touches nothing', () => {
    const c = setup();
    deployed(c);
    const before = c.head();
    const r = run(c);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('already up to date');
    expect(c.head()).toBe(before);
    expect(r.calls.some((l) => l.includes('build'))).toBe(false);
    expect(r.calls.some((l) => l.includes('snapshot'))).toBe(false);
  });

  test('main moved: snapshot into the data volume, then fast-forward, build, restart, health check', () => {
    const c = setup();
    const target = c.push('two');
    const r = run(c);
    expect(r.code, r.out).toBe(0);
    expect(c.head()).toBe(target);
    const steps = r.calls.filter((l) => /run snapshot|compose build|compose up -d|healthz/.test(l));
    expect(steps.map((l) => (/snapshot/.test(l) ? 'snapshot' : /build/.test(l) ? 'build' : /up -d/.test(l) ? 'up' : 'health')))
      .toEqual(['snapshot', 'build', 'up', 'health']);
    expect(steps[0]).toContain('BURROW_BACKUP=/app/var/backups');
    expect(r.out).toContain(`updated to ${target.slice(0, 7)}`);
  });

  test('code pulled by hand and never rebuilt is deployed, once', () => {
    const c = setup();
    deployed(c);
    const target = c.push('two');
    git(c.home, 'pull', '-q', '--ff-only');
    const built = (r: ReturnType<typeof run>) => r.calls.filter((l) => l.includes('compose build')).length;
    const dry = run(c, '', '--dry-run');
    expect(dry.out).toContain('the container may be older');
    expect(built(dry)).toBe(0);
    // A failed build is tried again; the code was there already, so it stays.
    expect(run(c, 'build').code).toBe(1);
    expect(c.head()).toBe(target);
    const r = run(c);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`updated to ${target.slice(0, 7)}`);
    expect(built(r)).toBe(2);
    const again = run(c);
    expect(again.out).toContain('already up to date');
    expect(built(again)).toBe(2);
  });

  test('a failed snapshot stops the update before the code moves', () => {
    const c = setup();
    const before = c.head();
    c.push('two');
    const r = run(c, 'snapshot');
    expect(r.code).toBe(1);
    expect(c.head()).toBe(before);
    expect(r.calls.some((l) => l.includes('compose build'))).toBe(false);
    expect(r.out).toContain('snapshot failed');
  });

  test('a stopped stack is left stopped and not updated', () => {
    const c = setup();
    const before = c.head();
    c.push('two');
    const r = run(c, 'stopped');
    expect(r.code).toBe(1);
    expect(c.head()).toBe(before);
    expect(r.calls.some((l) => /snapshot|compose build|up -d/.test(l))).toBe(false);
    expect(r.out).toContain('not running');
  });

  test('a failed build puts the code back, so the next night tries again', () => {
    const c = setup();
    const before = c.head();
    const target = c.push('two');
    const r = run(c, 'build');
    expect(r.code).toBe(1);
    expect(c.head()).toBe(before);
    expect(r.calls.some((l) => l.includes('up -d'))).toBe(false);
    const again = run(c);
    expect(again.code, again.out).toBe(0);
    expect(c.head()).toBe(target);
  });

  test('a server that does not come back is reported, not rolled back', () => {
    const c = setup();
    const target = c.push('two');
    const r = run(c, 'health');
    expect(r.code).toBe(1);
    expect(c.head()).toBe(target);
    expect(r.out).toContain('did not answer');
    expect(r.out).toContain('/app/var/backups');
  });

  test('edited tracked files: refuses and changes nothing', () => {
    const c = setup();
    const before = c.head();
    c.push('two');
    writeFileSync(join(c.home, 'docker-compose.yml'), 'services: {local: {}}\n');
    const r = run(c);
    expect(r.code).toBe(1);
    expect(c.head()).toBe(before);
    expect(readFileSync(join(c.home, 'docker-compose.yml'), 'utf8')).toContain('local');
    expect(r.out).toContain('local changes');
    expect(r.calls.some((l) => l.includes('snapshot'))).toBe(false);
  });

  test('untracked files (a house pack, .env) do not block the update', () => {
    const c = setup();
    const target = c.push('two');
    writeFileSync(join(c.home, '.env'), 'BURROW_TZ=America/New_York\n');
    const r = run(c);
    expect(r.code, r.out).toBe(0);
    expect(c.head()).toBe(target);
    expect(readFileSync(join(c.home, '.env'), 'utf8')).toContain('New_York');
  });

  test('a local commit that main does not have: refuses rather than merge', () => {
    const c = setup();
    c.push('two');
    writeFileSync(join(c.home, 'mine'), 'x');
    git(c.home, 'add', '.');
    git(c.home, 'commit', '-q', '-m', 'mine');
    const before = c.head();
    const r = run(c);
    expect(r.code).toBe(1);
    expect(c.head()).toBe(before);
    expect(r.out).toContain('fast-forward');
    expect(r.calls.some((l) => l.includes('snapshot'))).toBe(false);
  });

  test('--dry-run reports the update and changes nothing', () => {
    const c = setup();
    const before = c.head();
    const target = c.push('two');
    const r = run(c, '', '--dry-run');
    expect(r.code, r.out).toBe(0);
    expect(c.head()).toBe(before);
    expect(r.out).toContain(target.slice(0, 7));
    expect(r.calls.some((l) => /snapshot|compose build|up -d/.test(l))).toBe(false);
  });

  test('a second run while one is in progress refuses', () => {
    const c = setup();
    c.push('two');
    mkdirSync(join(c.home, '.git', 'homeplanner-update.lock'));
    const before = c.head();
    const r = run(c);
    expect(r.code).toBe(1);
    expect(r.out).toContain('already running');
    expect(c.head()).toBe(before);
    // and the lock it did not take is left in place
    expect(existsSync(join(c.home, '.git', 'homeplanner-update.lock'))).toBe(true);
  });

  test('the lock is released after a run', () => {
    const c = setup();
    c.push('two');
    expect(run(c).code).toBe(0);
    expect(existsSync(join(c.home, '.git', 'homeplanner-update.lock'))).toBe(false);
  });

  test('refuses a --dir that is not a HomePlanner checkout', () => {
    const c = setup();
    const r = sh(['sh', SCRIPT, '--dir', c.dir], c.dir, { PATH: `${bin}:${process.env.PATH}`, FAKE_DOCKER_LOG: c.calls });
    expect(r.code).toBe(2);
    expect(r.out).toContain('docker-compose.yml');
  });

  test('a build stopped by TERM leaves the update pending, and the next run deploys it', () => {
    const c = setup();
    const target = c.push('two');
    const r = run(c, 'killbuild');
    expect(r.code).not.toBe(0);
    expect(r.calls.some((l) => l.includes('up -d'))).toBe(false);
    const again = run(c);
    expect(again.code, again.out).toBe(0);
    expect(again.out).not.toContain('already up to date');
    expect(again.calls.filter((l) => l.includes('compose build')).length).toBe(2);
    expect(again.calls.some((l) => l.includes('up -d'))).toBe(true);
    expect(c.head()).toBe(target);
    // and once deployed, the night after is quiet again
    expect(run(c).out).toContain('already up to date');
  });

  test('an ignored household file that main starts tracking is not overwritten', () => {
    const c = setup();
    const dev = join(c.dir, 'dev');
    writeFileSync(join(dev, '.gitignore'), '/local/\n');
    git(dev, 'add', '.');
    git(dev, 'commit', '-q', '-m', 'ignore local');
    git(dev, 'push', '-q', 'origin', 'HEAD:main');
    git(c.home, 'pull', '-q', '--ff-only');
    mkdirSync(join(c.home, 'local', 'overlay'), { recursive: true });
    writeFileSync(join(c.home, 'local', 'overlay', 'kitchen.svg'), 'our kitchen');
    mkdirSync(join(dev, 'local', 'overlay'), { recursive: true });
    writeFileSync(join(dev, 'local', 'overlay', 'kitchen.svg'), 'sample kitchen');
    git(dev, 'add', '-f', 'local/overlay/kitchen.svg');
    git(dev, 'commit', '-q', '-m', 'track a sample');
    git(dev, 'push', '-q', 'origin', 'HEAD:main');
    const before = c.head();
    const r = run(c);
    expect(r.code).toBe(1);
    expect(readFileSync(join(c.home, 'local', 'overlay', 'kitchen.svg'), 'utf8')).toBe('our kitchen');
    expect(c.head()).toBe(before);
    expect(r.calls.some((l) => l.includes('compose build'))).toBe(false);
    // and nothing is left pending: the next run tries the fast-forward again, not a build
    const again = run(c);
    expect(again.code).toBe(1);
    expect(again.calls.filter((l) => l.includes('compose build')).length).toBe(0);
  });

  test('the health probe passes a server that only allows its LAN host names', async () => {
    const c = setup();
    const target = c.push('two');
    const saved = process.env.BURROW_ALLOWED_HOSTS;
    process.env.BURROW_ALLOWED_HOSTS = '10.0.0.5:7780,server.tailnet.ts.net';
    const app = createApp(join(c.dir, 'probe.sqlite'));
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (req) => app.fetch(req, '127.0.0.1') });
    try {
      // The server really refuses the loopback name.
      expect((await fetch(`http://127.0.0.1:${server.port}/healthz`)).status).toBe(421);
      const proc = Bun.spawn(['sh', SCRIPT, '--dir', c.home], {
        cwd: c.dir,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          FAKE_DOCKER_LOG: c.calls,
          FAKE_DOCKER_FAIL: '',
          FAKE_DOCKER_REAL_HEALTH: '1',
          HOMEPLANNER_UPDATE_WAIT: '0',
          BURROW_PORT: String(server.port),
        },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const code = await proc.exited;
      const out = (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text());
      expect(code, out).toBe(0);
      expect(out).toContain(`updated to ${target.slice(0, 7)} and answering`);
    } finally {
      server.stop(true);
      if (saved === undefined) delete process.env.BURROW_ALLOWED_HOSTS; else process.env.BURROW_ALLOWED_HOSTS = saved;
    }
  });

  test('unknown options are refused', () => {
    const r = sh(['sh', SCRIPT, '--nope'], tmp);
    expect(r.code).toBe(2);
    expect(r.out).toContain('Unknown option');
  });
});
