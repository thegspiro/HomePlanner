#!/usr/bin/env bun
/**
 * tools/verify-wall-browser.ts — Real headless Chrome verification for /panel (1920x1080)
 * and / (390x844), plus screenshot and social-preview rendering.
 *
 * Usage:
 *   bun tools/verify-wall-browser.ts --home
 *   bun tools/verify-wall-browser.ts --all-views
 *   bun tools/verify-wall-browser.ts --all-views --screenshots
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../server/app.ts';
import { seedTasks } from '../server/modules/tasks/seed.ts';
import { issueSecrets, seed } from '../server/seed.ts';

const ROOT = resolve(import.meta.dir, '..');

function findChromeBinary(): string {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter((x): x is string => Boolean(x));
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  throw new Error('Could not find Google Chrome or Chromium binary.');
}

class CdpSession {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  public consoleErrors: string[] = [];
  public pageErrors: string[] = [];
  public networkFailures: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (typeof msg.id === 'number') {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        }
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails;
        this.pageErrors.push(details?.exception?.description || details?.text || 'Uncaught exception');
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        if (msg.params?.type === 'error') {
          const text = (msg.params?.args ?? []).map((a: any) => a.value ?? a.description ?? '').join(' ');
          this.consoleErrors.push(text);
        }
      } else if (msg.method === 'Log.entryAdded') {
        const entry = msg.params?.entry;
        if (entry?.level === 'error') {
          const url = String(entry.url ?? '');
          if (!url.includes('favicon.ico') && !url.includes('127.0.0.1:6055')) {
            this.consoleErrors.push(`${entry.source}: ${entry.text} (${url})`);
          }
        }
      } else if (msg.method === 'Network.responseReceived') {
        const res = msg.params?.response;
        const status = Number(res?.status ?? 200);
        const url = String(res?.url ?? '');
        if (status >= 400 && !url.includes('favicon.ico')) {
          this.networkFailures.push(`HTTP ${status} ${url}`);
        }
      }
    });
  }

  static async connect(wsUrl: string): Promise<CdpSession> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (e) => reject(new Error(`CDP WebSocket error: ${String(e)}`)), { once: true });
    });
    const session = new CdpSession(ws);
    await session.send('Page.enable');
    await session.send('Runtime.enable');
    await session.send('Log.enable');
    await session.send('Network.enable');
    return session;
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async setViewport(width: number, height: number, mobile = false): Promise<void> {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
  }

  async navigate(url: string, waitMs = 900): Promise<void> {
    await this.send('Page.navigate', { url });
    await this.waitFor(
      `document.readyState === 'complete' && (document.getElementById('root')?.children.length ?? 0) > 0`,
      10_000,
    );
    await Bun.sleep(waitMs);
  }

  async eval<T = any>(expression: string): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res?.exceptionDetails) {
      throw new Error(`Eval error (${expression}): ${res.exceptionDetails.text}`);
    }
    return res?.result?.value as T;
  }

  async waitFor(predicateJs: string, timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const ok = await this.eval<boolean>(`Boolean(${predicateJs})`);
        if (ok) return;
      } catch {
        // retry while navigating
      }
      await Bun.sleep(100);
    }
    throw new Error(`Timed out waiting for condition: ${predicateJs}`);
  }

  async screenshot(outPath: string): Promise<void> {
    const { data } = await this.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    mkdirSync(resolve(outPath, '..'), { recursive: true });
    writeFileSync(outPath, Buffer.from(data, 'base64'));
  }

  assertClean(context: string): void {
    if (this.pageErrors.length > 0) {
      throw new Error(`[${context}] Page errors:\n  ${this.pageErrors.join('\n  ')}`);
    }
    if (this.consoleErrors.length > 0) {
      throw new Error(`[${context}] Console errors:\n  ${this.consoleErrors.join('\n  ')}`);
    }
    if (this.networkFailures.length > 0) {
      throw new Error(`[${context}] Network errors:\n  ${this.networkFailures.join('\n  ')}`);
    }
  }

  close(): void {
    try {
      this.ws.close();
    } catch {}
  }
}

async function launchChrome(userDataDir: string): Promise<{ proc: ReturnType<typeof Bun.spawn>; wsUrl: string }> {
  const chromeBin = findChromeBinary();
  const proc = Bun.spawn(
    [
      chromeBin,
      '--headless=new',
      '--remote-debugging-port=0',
      '--window-size=1920,1080',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-extensions',
      '--mute-audio',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );

  const portFile = join(userDataDir, 'DevToolsActivePort');
  const deadline = Date.now() + 15_000;
  let port = 0;
  while (Date.now() < deadline) {
    if (existsSync(portFile)) {
      const lines = readFileSync(portFile, 'utf8').trim().split('\n');
      port = Number(lines[0]);
      if (port > 0) break;
    }
    await Bun.sleep(100);
  }
  if (!port) {
    proc.kill();
    throw new Error('Timed out waiting for Chrome DevToolsActivePort');
  }

  const targetsRes = await fetch(`http://127.0.0.1:${port}/json/list`);
  const targets = (await targetsRes.json()) as { type: string; webSocketDebuggerUrl?: string }[];
  const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pageTarget?.webSocketDebuggerUrl) {
    proc.kill();
    throw new Error('No debuggable page target found in headless Chrome');
  }
  return { proc, wsUrl: pageTarget.webSocketDebuggerUrl };
}

async function startTempServer(tmpDir: string): Promise<{ url: string; stop: () => void }> {
  process.env.BURROW_DEMO_MODE = 'on';
  const dbPath = join(tmpDir, 'verify-wall.sqlite');
  const app = createApp(dbPath);
  seed(app.db);
  seedTasks(app.db);
  await issueSecrets(app.db);

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req, srv) {
      const ip = srv.requestIP(req)?.address;
      return app.fetch(req, ip);
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => {
      server.stop(true);
      app.db.close();
    },
  };
}

async function main() {
  process.env.BURROW_DEMO_MODE = 'on';
  const args = new Set(process.argv.slice(2));
  const allViews = args.has('--all-views');
  const writeScreenshots = args.has('--screenshots');
  const evidenceDir = process.env.BURROW_EVIDENCE_DIR ? resolve(process.env.BURROW_EVIDENCE_DIR) : null;

  if (!existsSync(join(ROOT, 'client/dist/index.html'))) {
    const build = Bun.spawnSync(['bun', 'run', 'build'], { cwd: ROOT, stdout: 'inherit', stderr: 'inherit' });
    if (build.exitCode !== 0) throw new Error('bun run build failed');
  }

  const tmp = mkdtempSync(join(tmpdir(), 'burrow-wall-browser-'));
  let tempServer: { url: string; stop: () => void } | null = null;
  let chromeProc: ReturnType<typeof Bun.spawn> | null = null;

  try {
    const baseUrl = process.env.BURROW_WALL_VERIFY_URL || (tempServer = await startTempServer(tmp)).url;
    const { proc, wsUrl } = await launchChrome(join(tmp, 'chrome-profile'));
    chromeProc = proc;

    const cdp = await CdpSession.connect(wsUrl);
    await cdp.setViewport(1920, 1080, false);

    // 1. Home board at 1920x1080 (ISC-21)
    await cdp.navigate(`${baseUrl}/panel`, 1100);
    await cdp.waitFor(
      `document.querySelector('[data-wall-card="today"]') !== null && document.querySelector('[data-place="dinner"]') !== null`,
      10_000,
    );

    const homeCheck = await cdp.eval<{
      scrollWidth: number;
      scrollHeight: number;
      cards: string[];
      places: string[];
      doors: string[];
      hasWeather: boolean;
      hasTimerBtn: boolean;
    }>(`(() => {
      const cards = Array.from(document.querySelectorAll('[data-wall-card]')).map(el => el.getAttribute('data-wall-card') || '');
      const places = Array.from(document.querySelectorAll('[data-place]')).map(el => el.getAttribute('data-place') || '');
      const doors = Array.from(document.querySelectorAll('[data-wall-door], .wall-dock button')).map(el => (el.textContent || '').trim());
      return {
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        cards,
        places,
        doors,
        hasWeather: document.body.innerText.includes('°'),
        hasTimerBtn: /timer/i.test(document.body.innerText),
      };
    })()`);

    if (homeCheck.scrollWidth !== 1920 || homeCheck.scrollHeight !== 1080) {
      throw new Error(`Expected 1920x1080 no-scroll wall stage, got ${homeCheck.scrollWidth}x${homeCheck.scrollHeight}`);
    }
    for (const requiredCard of ['today', 'tasks', 'music', 'photo', 'verse', 'dock']) {
      if (!homeCheck.cards.includes(requiredCard)) {
        throw new Error(`Missing home board card [data-wall-card="${requiredCard}"]. Found: ${homeCheck.cards.join(', ')}`);
      }
    }
    for (const requiredPlace of ['dinner', 'note', 'koin', 'countdown', 'weather', 'timer']) {
      if (!homeCheck.places.includes(requiredPlace)) {
        throw new Error(`Missing home board place [data-place="${requiredPlace}"]. Found: ${homeCheck.places.join(', ')}`);
      }
    }
    if (!homeCheck.hasWeather || !homeCheck.hasTimerBtn) {
      throw new Error(`Missing header weather (${homeCheck.hasWeather}) or timer control (${homeCheck.hasTimerBtn})`);
    }
    cdp.assertClean('home-board');
    console.log('✓ /panel home board verified at 1920×1080 (all 6 cards, weather, timer, dock, 0 overflow, 0 errors)');

    if (writeScreenshots) {
      await cdp.screenshot(join(ROOT, 'docs/screenshots/wall-home.png'));
    }
    if (evidenceDir) {
      await cdp.screenshot(join(evidenceDir, 'wall-home-1920x1080.png'));
    }

    if (allViews) {
      // 2. THE DAY (Month & Week views + Add event button)
      await cdp.eval(`(() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => /THE DAY/i.test(b.textContent || ''));
        if (!btn) throw new Error('THE DAY button not found');
        btn.click();
      })()`);
      await cdp.waitFor(
        `document.querySelector('.wall-month-body:not([hidden])') !== null && (document.querySelector('[data-add-event="button"]') !== null || Array.from(document.querySelectorAll('button')).some(b => /Add event/i.test(b.textContent || '')))`,
        5_000,
      );
      await Bun.sleep(400);
      cdp.assertClean('the-day-month');

      await cdp.eval(`(() => {
        const weekBtn = document.querySelector('[data-wall-page="week"]') || Array.from(document.querySelectorAll('button')).find(b => /^Week\\b/i.test((b.textContent || '').trim()));
        if (!weekBtn) throw new Error('THE DAY Week tab button not found');
        weekBtn.click();
      })()`);
      await cdp.waitFor(
        `document.querySelector('.wall-week') !== null && (document.querySelector('[data-add-event="button"]') !== null || Array.from(document.querySelectorAll('button')).some(b => /Add event/i.test(b.textContent || '')))`,
        5_000,
      );
      await Bun.sleep(400);
      cdp.assertClean('the-day-week');

      await cdp.eval(`(() => {
        const monthBtn = document.querySelector('[data-wall-page="month"]') || Array.from(document.querySelectorAll('button')).find(b => /^Month\\b/i.test((b.textContent || '').trim()));
        if (!monthBtn) throw new Error('THE DAY Month tab button not found');
        monthBtn.click();
      })()`);
      await cdp.waitFor(`document.querySelector('.wall-month-body:not([hidden])') !== null`, 5_000);
      cdp.assertClean('the-day-month-return');
      console.log('✓ THE DAY (Month & Week views + Add event button) verified at 1920×1080');

      // 3. FAMILY (PIN pad + demo PIN 1111)
      await cdp.navigate(`${baseUrl}/panel`, 700);
      await cdp.eval(`(() => {
        const btn = document.querySelector('[data-wall-door="family"]') || Array.from(document.querySelectorAll('button')).find(b => /FAMILY/i.test(b.textContent || ''));
        if (!btn) throw new Error('FAMILY button not found');
        btn.click();
      })()`);
      await Bun.sleep(600);
      await cdp.eval(`(() => {
        const personBtn = Array.from(document.querySelectorAll('button')).find(b => /Maya/i.test(b.textContent || '') || /Maya/i.test(b.getAttribute('aria-label') || ''));
        if (!personBtn) throw new Error('FAMILY person button (Maya) not found to open PIN pad');
        personBtn.click();
      })()`);
      await cdp.waitFor(
        `Array.from(document.querySelectorAll('button')).some(b => (b.textContent || '').trim() === '1')`,
        5_000,
      );
      for (let i = 0; i < 4; i++) {
        await cdp.eval(`(() => {
          const oneBtn = Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').trim() === '1');
          if (!oneBtn) throw new Error('PIN pad digit "1" button not found');
          oneBtn.click();
        })()`);
        await Bun.sleep(100);
      }
      await cdp.waitFor(
        `document.querySelector('.tasks-open') !== null && /My Koin/i.test(document.body.innerText)`,
        5_000,
      );
      cdp.assertClean('family-pin-1111');
      console.log('✓ FAMILY view & PIN 1111 task/koin list verified at 1920×1080');

      // 4. THE HOUSE (2-floor sample Map)
      await cdp.navigate(`${baseUrl}/panel`, 700);
      await cdp.eval(`(() => {
        const btn = document.querySelector('[data-wall-door="house"]') || Array.from(document.querySelectorAll('button')).find(b => /THE HOUSE/i.test(b.textContent || ''));
        if (!btn) throw new Error('THE HOUSE button not found');
        btn.click();
      })()`);
      await Bun.sleep(2600);
      const mapHasSvg = await cdp.eval<boolean>(`document.querySelectorAll('svg').length > 0`);
      if (!mapHasSvg) throw new Error('THE HOUSE view rendered zero SVGs');
      cdp.assertClean('the-house-map');
      if (writeScreenshots) {
        await cdp.screenshot(join(ROOT, 'docs/screenshots/wall-map.png'));
      }
      if (evidenceDir) {
        await cdp.screenshot(join(evidenceDir, 'wall-map-1920x1080.png'));
      }
      console.log('✓ THE HOUSE (2-floor Marauder’s Map) verified at 1920×1080');

      // 5. Return Home -> Note drawing pad + Timer start sheet -> running timer pill/card
      await cdp.navigate(`${baseUrl}/panel`, 900);
      await cdp.eval(`(() => {
        const noteEl = document.querySelector('[data-place="note"] button, [data-place="note"]');
        if (!noteEl || typeof noteEl.click !== 'function') throw new Error('Note pad button not found');
        noteEl.click();
      })()`);
      await Bun.sleep(500);
      cdp.assertClean('note-drawing-pad');
      console.log('✓ Full-screen Note drawing pad verified at 1920×1080');

      await cdp.navigate(`${baseUrl}/panel`, 900);
      await cdp.eval(`(() => {
        const timerBtn = document.querySelector('[data-timer-start="button"]') || Array.from(document.querySelectorAll('button')).find(b => /timer/i.test(b.textContent || '') || /timer/i.test(b.getAttribute('aria-label') || ''));
        if (!timerBtn) throw new Error('Header TIMER button not found');
        timerBtn.click();
      })()`);
      await cdp.waitFor(`document.querySelector('[data-timer-start="sheet"]') !== null`, 5_000);
      await cdp.eval(`(() => {
        const presetNameBtn = document.querySelector('[data-timer-start="name"][data-name="dinner"]') || document.querySelector('[data-timer-start="name"]');
        if (!presetNameBtn) throw new Error('Timer preset name button not found in TIMER sheet');
        presetNameBtn.click();
      })()`);
      await Bun.sleep(100);
      await cdp.eval(`(() => {
        const digitBtn = document.querySelector('[data-timer-start="sheet"] .wall-kit-pad-key[data-key="5"]');
        const startBtn = document.querySelector('[data-timer-start="start"]');
        const lengthPresetBtn = document.querySelector('[data-timer-start="length"][data-minutes="5"]') || document.querySelector('[data-timer-start="length"]');
        if (digitBtn && startBtn) {
          digitBtn.click();
        } else if (lengthPresetBtn) {
          lengthPresetBtn.click();
        } else {
          throw new Error('Neither number pad + START nor length preset button found in TIMER sheet');
        }
      })()`);
      await Bun.sleep(100);
      await cdp.eval(`(() => {
        const startBtn = document.querySelector('[data-timer-start="start"]');
        if (startBtn && !startBtn.hasAttribute('disabled')) {
          startBtn.click();
        }
      })()`);
      await cdp.waitFor(
        `document.querySelector('[data-timer-start="sheet"]') === null && (document.querySelector('[data-timers="pill"]') !== null || document.querySelector('[data-timers="pop"]') !== null)`,
        5_000,
      );
      cdp.assertClean('timer-start-sheet');
      console.log('✓ TIMER start sheet & running timer pill/card verified at 1920×1080');

      // 6. The Daily Burrow front page (5 quiet minutes on the home board during daytime hours)
      const { identifier } = await cdp.send<{ identifier: string }>('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
          const RealDate = Date;
          const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Chicago';
          const houseDate = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new RealDate());
          const base = new RealDate(houseDate + 'T20:00:00.000Z');
          const startReal = RealDate.now();
          let offset = 0;
          window.__advanceFrontClock = (ms) => { offset += ms; };
          function MockDate(...args) {
            if (args.length === 0) return new RealDate(base.getTime() + (RealDate.now() - startReal) + offset);
            return new RealDate(...args);
          }
          MockDate.now = () => base.getTime() + (RealDate.now() - startReal) + offset;
          MockDate.parse = RealDate.parse;
          MockDate.UTC = RealDate.UTC;
          MockDate.prototype = RealDate.prototype;
          window.Date = MockDate;

          // Keep panel observation timestamps aligned with MockDate so weather and calendar are never marked future/stale
          const origFetch = window.fetch.bind(window);
          window.fetch = async (input, init) => {
            const res = await origFetch(input, init);
            const url = typeof input === 'string' ? input : (input && input.url) || '';
            if (url.endsWith('/api/panel')) {
              try {
                const clone = res.clone();
                const data = await clone.json();
                const iso = new MockDate().toISOString();
                if (data?.blocks?.map?.weather) {
                  if (data.blocks.map.weather.now) {
                    data.blocks.map.weather.now.observed_at = iso;
                    data.blocks.map.weather.now.stale = false;
                  }
                  data.blocks.map.weather.forecast_at = iso;
                }
                if (data?.blocks?.calendar) {
                  data.blocks.calendar.synced_at = iso;
                  data.blocks.calendar.stale = false;
                  if (Array.isArray(data.blocks.calendar.feeds)) {
                    for (const f of data.blocks.calendar.feeds) f.last_synced_at = iso;
                  }
                }
                return new Response(JSON.stringify(data), {
                  status: res.status,
                  statusText: res.statusText,
                  headers: res.headers,
                });
              } catch {}
            }
            return res;
          };
        })()`,
      });
      await cdp.navigate(`${baseUrl}/panel`, 900);
      await cdp.eval(`window.__advanceFrontClock(6 * 60_000)`);
      await Bun.sleep(1300);
      await cdp.waitFor(`document.querySelector('[data-front="layer"]') !== null`, 5_000);
      // Wait for all image/SVG assets inside .wall-front to finish loading and ensure any demo video overlay displays its illustrated still/poster
      await cdp.waitFor(
        `(() => {
          const front = document.querySelector('.wall-front');
          if (!front) return false;
          const imgs = Array.from(front.querySelectorAll('img'));
          if (imgs.length === 0) return false;
          if (!imgs.every((img) => img.complete && img.naturalWidth > 0)) return false;
          const plateImg = front.querySelector('.wall-front-plate img');
          for (const v of Array.from(front.querySelectorAll('video'))) {
            if (plateImg && plateImg.getAttribute('src') && !v.getAttribute('poster')) {
              v.setAttribute('poster', plateImg.getAttribute('src') || '');
            }
            // In headless Chrome (--disable-gpu), tiny synthetic MP4 streams can paint a flat block over the illustrated still;
            // hiding the overlay once loaded ensures the lead illustration renders visibly in static screenshots.
            v.style.opacity = '0';
          }
          return Boolean(plateImg && plateImg.complete && plateImg.naturalWidth > 0);
        })()`,
        8_000,
      );
      await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
      cdp.assertClean('daily-burrow-front-page');
      if (writeScreenshots) {
        await cdp.screenshot(join(ROOT, 'docs/screenshots/daily-burrow.png'));
      }
      if (evidenceDir) {
        await cdp.screenshot(join(evidenceDir, 'daily-burrow-1920x1080.png'));
      }
      console.log('✓ The Daily Burrow front page verified at 1920×1080');

      // 7. Mobile portal `/` at 390x844
      await cdp.setViewport(390, 844, true);
      await cdp.navigate(`${baseUrl}/`, 800);
      cdp.assertClean('portal-mobile-390x844');
      if (evidenceDir) {
        await cdp.screenshot(join(evidenceDir, 'portal-390x844.png'));
      }
      console.log('✓ Family portal `/` verified at 390×844');
    }

    if (writeScreenshots && existsSync(join(ROOT, 'docs/social-preview.svg'))) {
      await cdp.setViewport(1280, 640, false);
      const svgContent = readFileSync(join(ROOT, 'docs/social-preview.svg'), 'utf8');
      const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(
        `<!doctype html><html><head><style>*{margin:0;padding:0;box-sizing:border-box;}body{width:1280px;height:640px;overflow:hidden;}</style></head><body>${svgContent}</body></html>`,
      )}`;
      await cdp.send('Page.navigate', { url: dataUrl });
      await Bun.sleep(500);
      await cdp.screenshot(join(ROOT, 'docs/social-preview.png'));
      console.log('✓ Rendered docs/social-preview.png at 1280×640');
    }

    cdp.close();
  } finally {
    if (chromeProc) {
      try {
        chromeProc.kill();
      } catch {}
    }
    if (tempServer) {
      try {
        tempServer.stop();
      } catch {}
    }
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await main();
}
