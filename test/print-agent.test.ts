// examples/pi-kiosk/print-agent.sh against a real HomePlanner server on a random port, with a file
// standing in for the USB printer: a queued sheet is claimed, written to the printer and reported
// printed; with no printer present nothing is claimed; an empty queue is a quiet success; a server
// address that is not plain is refused. And setup-kiosk.sh --printer installs the agent's unit.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { rid } from '../server/lib/ids.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { enqueue, pendingJobs } from '../server/printer/store.ts';

const ROOT = join(import.meta.dir, '..');
const AGENT = join(ROOT, 'examples', 'pi-kiosk', 'print-agent.sh');
const SETUP = join(ROOT, 'examples', 'pi-kiosk', 'setup-kiosk.sh');

let tmp: string;
let app: ReturnType<typeof createApp>;
let server: ReturnType<typeof Bun.serve>;
let base: string;
const nets = process.env.BURROW_WALL_NETS;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'print-agent-'));
  process.env.BURROW_WALL_NETS = '127.0.0.1,::1';
  app = createApp(join(tmp, `${rid('agent')}.sqlite`));
  seedUsers(app.db);
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (req, srv) => app.fetch(req, srv.requestIP(req)?.address ?? ''),
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
  if (nets === undefined) delete process.env.BURROW_WALL_NETS; else process.env.BURROW_WALL_NETS = nets;
  rmSync(tmp, { recursive: true, force: true });
});

async function agent(...args: string[]) {
  const proc = Bun.spawn(['sh', AGENT, ...args], { stdout: 'pipe', stderr: 'pipe' });
  const code = await proc.exited;
  return { code, text: (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text()) };
}

describe('print-agent.sh', () => {
  test('claims the queued sheet, writes it to the printer, and reports it printed', async () => {
    const printer = join(tmp, 'lp0');
    writeFileSync(printer, '');
    const queued = enqueue(app.db, userId('Sam'), 'button', '2026-12-04', new Date())!;
    const run = await agent('--server', base, '--device', printer, '--once');
    expect(run.code, run.text).toBe(0);
    expect(run.text).toContain(`printed ${queued.id}`);
    const bytes = readFileSync(printer);
    expect([...bytes.subarray(0, 2)]).toEqual([0x1b, 0x40]);
    expect(bytes.toString('latin1')).toContain('For Sam');
    expect(pendingJobs(app.db)).toEqual([]);
  });

  test('with no printer present, nothing is claimed and the sheet waits', async () => {
    const queued = enqueue(app.db, userId('Alex'), 'button', '2026-12-04', new Date())!;
    const run = await agent('--server', base, '--device', join(tmp, 'unplugged'), '--once');
    expect(run.code).toBe(0);
    const waiting = pendingJobs(app.db).find((j) => j.id === queued.id)!;
    expect(waiting.claimed_at).toBeNull();
    // Plug it in: the next pass prints it.
    const printer = join(tmp, 'lp1');
    writeFileSync(printer, '');
    expect((await agent('--server', base, '--device', printer, '--once')).code).toBe(0);
    expect(pendingJobs(app.db)).toEqual([]);
  });

  test('an empty queue is a quiet success', async () => {
    const printer = join(tmp, 'lp2');
    writeFileSync(printer, '');
    const run = await agent('--server', base, '--device', printer, '--once');
    expect(run.code).toBe(0);
    expect(readFileSync(printer).length).toBe(0);
  });

  test('an unreachable server is a failure that loses nothing', async () => {
    const printer = join(tmp, 'lp3');
    writeFileSync(printer, '');
    const run = await agent('--server', 'http://127.0.0.1:1', '--device', printer, '--once');
    expect(run.code).toBe(1);
    expect(run.text).toContain('server unreachable');
  });

  test('a server address with anything after the port is refused', async () => {
    for (const bad of ['', `${base}/panel`, 'ftp://x', 'http://x;id', 'http://x\nhttp://y']) {
      expect((await agent('--server', bad, '--once')).code, JSON.stringify(bad)).toBe(2);
    }
  });
});

describe('setup-kiosk.sh --printer', () => {
  function pi() {
    const root = mkdtempSync(join(tmp, 'pi-'));
    const bin = join(root, 'bin');
    const home = join(root, 'home');
    mkdirSync(bin);
    mkdirSync(home);
    const log = join(root, 'calls.log');
    const stub = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
    stub('systemctl', `echo "systemctl $*" >> '${log}'`);
    stub('sudo', `echo "sudo $*" >> '${log}'`);
    stub('chromium', 'exit 0');
    stub('id', 'if [ "$1" = "-un" ]; then echo gabriel; else echo 1000; fi');
    return { bin, home, log };
  }

  test('installs the agent unit pointed at the wall URL\'s server, and joins the lp group', () => {
    const p = pi();
    const out = Bun.spawnSync(['sh', SETUP, '--url', 'http://192.168.1.50:7780/panel?x=1', '--printer'], {
      env: { HOME: p.home, PATH: `${p.bin}:/usr/bin:/bin` },
    });
    expect(out.exitCode, out.stderr.toString()).toBe(0);
    const unit = readFileSync(join(p.home, '.config', 'systemd', 'user', 'homeplanner-print.service'), 'utf8');
    expect(unit).toContain('Environment=HOMEPLANNER_SERVER=http://192.168.1.50:7780\n');
    expect(unit).toContain(`ExecStart=/bin/sh ${AGENT} --server \${HOMEPLANNER_SERVER} --device /dev/usb/lp0\n`);
    const calls = readFileSync(p.log, 'utf8');
    expect(calls).toContain('systemctl --user enable homeplanner-print.service');
    expect(calls).toContain('sudo usermod -aG lp gabriel');
  });

  test('without --printer, no agent and no group change', () => {
    const p = pi();
    expect(Bun.spawnSync(['sh', SETUP, '--url', 'http://192.168.1.50:7780/panel'], { env: { HOME: p.home, PATH: `${p.bin}:/usr/bin:/bin` } }).exitCode).toBe(0);
    expect(existsSync(join(p.home, '.config', 'systemd', 'user', 'homeplanner-print.service'))).toBe(false);
    expect(readFileSync(p.log, 'utf8')).not.toContain('usermod');
  });
});
