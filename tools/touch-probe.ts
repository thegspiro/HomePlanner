/**
 * Operator-run Owlery genuine-touch probe. It starts no server or browser.
 *
 * Usage:
 *   bun tools/touch-probe.ts --user <slug> --secret <value>
 *     [--url http://localhost:7799] [--chrome-port 9222]
 *
 * Chrome must already be running with remote debugging on the given loopback
 * port. The probe signs in, claims a probe owl only when the account has none,
 * installs the session cookie through CDP, then drives browser-native
 * Input.dispatchTouchEvent events. Credentials and cookies are never printed.
 */
import { did, slugify } from '../server/lib/ids.ts';

type Config = {
  base: URL;
  chromePort: number;
  userSlug: string;
  secret: string;
};

type MailboxShape = {
  owl: unknown | null;
  owl_away: boolean;
};

type ChromeTarget = {
  type?: string;
  webSocketDebuggerUrl?: string;
};

type CdpResponse = {
  id?: number;
  result?: unknown;
  error?: { message?: string };
};

type PendingCall = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type EvaluateResponse = {
  result: { value?: unknown; description?: string };
  exceptionDetails?: {
    text?: string;
    exception?: { description?: string };
  };
};

type Point = { x: number; y: number };

type TouchMonitor = {
  touchStarts: number;
  touchMoves: number;
  pointerTypes: string[];
};

let failureReported = false;

const USAGE =
  'Usage: bun tools/touch-probe.ts --user <slug> --secret <value> ' +
  '[--url http://localhost:7799] [--chrome-port 9222]';

function usageError(message: string): never {
  throw new Error(`${message}\n${USAGE}`);
}

function parseArgs(argv: string[]): Config {
  const values = new Map<string, string>();
  const allowed = new Set(['--url', '--chrome-port', '--user', '--secret']);

  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag || !allowed.has(flag)) usageError(`unknown argument: ${flag ?? '(empty)'}`);
    if (!value || value.startsWith('--')) usageError(`missing value for ${flag}`);
    if (values.has(flag)) usageError(`duplicate argument: ${flag}`);
    values.set(flag, value);
  }

  const user = values.get('--user');
  const secret = values.get('--secret');
  if (!user) usageError('--user is required');
  if (!secret) usageError('--secret is required');

  let base: URL;
  try {
    base = new URL(values.get('--url') ?? 'http://localhost:7799');
  } catch {
    usageError('--url must be a valid absolute URL');
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    usageError('--url must use http or https');
  }
  if (base.username || base.password || base.search || base.hash) {
    usageError('--url must not contain credentials, a query, or a fragment');
  }
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(base.hostname)) {
    usageError('--url must point to loopback so the supplied secret stays on this machine');
  }

  const portText = values.get('--chrome-port') ?? '9222';
  const chromePort = Number(portText);
  if (!Number.isInteger(chromePort) || chromePort < 1 || chromePort > 65_535) {
    usageError('--chrome-port must be a whole number from 1 to 65535');
  }

  const userSlug = slugify(user);
  if (!userSlug) usageError('--user must contain a usable slug');
  base.pathname = base.pathname.replace(/\/+$/, '') || '/';

  return { base, chromePort, userSlug, secret };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function responseJson<T>(response: Response, label: string): Promise<T> {
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(`${label} returned non-JSON`);
    }
  }
  if (!response.ok) {
    const message =
      body && typeof body === 'object' && 'message' in body
        ? String((body as { message: unknown }).message)
        : `HTTP ${response.status}`;
    throw new Error(`${label} failed: ${message}`);
  }
  return body as T;
}

function apiUrl(base: URL, path: string): URL {
  return new URL(path, `${base.origin}/`);
}

async function apiFetch<T>(
  base: URL,
  path: string,
  init: { method?: 'GET' | 'POST'; body?: unknown; cookie?: string } = {},
): Promise<{ body: T; response: Response }> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = {
    accept: 'application/json',
    'user-agent': 'burrow-genuine-touch-probe',
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  if (method !== 'GET') headers.origin = base.origin;

  const response = await fetch(apiUrl(base, path), {
    method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15_000),
  });
  return { body: await responseJson<T>(response, path), response };
}

function cookiePair(setCookie: string | null): {
  header: string;
  name: string;
  value: string;
} {
  if (!setCookie) throw new Error('sign-in did not return a session cookie');
  const header = setCookie.split(';', 1)[0]?.trim() ?? '';
  const separator = header.indexOf('=');
  if (separator < 1 || separator === header.length - 1) {
    throw new Error('sign-in returned a malformed session cookie');
  }
  return {
    header,
    name: header.slice(0, separator),
    value: header.slice(separator + 1),
  };
}

async function signInAndPrepareOwl(config: Config): Promise<{
  cookieName: string;
  cookieValue: string;
}> {
  const userId = did('user', config.userSlug);
  const signedIn = await apiFetch<unknown>(config.base, '/api/session', {
    method: 'POST',
    body: { user_id: userId, secret: config.secret },
  });
  const cookie = cookiePair(signedIn.response.headers.get('set-cookie'));

  let mailbox = (
    await apiFetch<MailboxShape>(config.base, '/api/m/owlery/mailbox', {
      cookie: cookie.header,
    })
  ).body;
  if (mailbox.owl === null) {
    await apiFetch(config.base, '/api/m/owlery/owl', {
      method: 'POST',
      cookie: cookie.header,
      body: { portrait: 1, name: 'Touch Probe' },
    });
    mailbox = (
      await apiFetch<MailboxShape>(config.base, '/api/m/owlery/mailbox', {
        cookie: cookie.header,
      })
    ).body;
  }
  if (mailbox.owl === null) throw new Error('the Owlery account still has no owl after claim');
  if (mailbox.owl_away) {
    throw new Error('the owl is away; use an account whose owl is home so compose can open');
  }
  return { cookieName: cookie.name, cookieValue: cookie.value };
}

class CdpClient {
  private readonly socket: WebSocket;
  private readonly pending = new Map<number, PendingCall>();
  private nextId = 1;

  private constructor(webSocketUrl: string) {
    this.socket = new WebSocket(webSocketUrl);
    this.socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return;
      let response: CdpResponse;
      try {
        response = JSON.parse(event.data) as CdpResponse;
      } catch {
        return;
      }
      if (response.id === undefined) return;
      const pending = this.pending.get(response.id);
      if (!pending) return;
      this.pending.delete(response.id);
      clearTimeout(pending.timer);
      if (response.error) {
        pending.reject(new Error(response.error.message ?? 'Chrome rejected a CDP command'));
      } else {
        pending.resolve(response.result);
      }
    });
    this.socket.addEventListener('close', () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('Chrome closed the CDP connection'));
      }
      this.pending.clear();
    });
  }

  static async connect(webSocketUrl: string): Promise<CdpClient> {
    const client = new CdpClient(webSocketUrl);
    await new Promise<void>((resolve, reject) => {
      const fail = (error: Error) => {
        clearTimeout(timer);
        client.close();
        reject(error);
      };
      const timer = setTimeout(
        () => fail(new Error('timed out connecting to Chrome CDP')),
        5_000,
      );
      client.socket.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      client.socket.addEventListener(
        'error',
        () => {
          fail(new Error('could not connect to Chrome CDP'));
        },
        { once: true },
      );
    });
    return client;
  }

  call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, 10_000);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.socket.close();
  }
}

async function chromePageTarget(port: number): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/json`, {
    signal: AbortSignal.timeout(5_000),
  });
  const targets = await responseJson<ChromeTarget[]>(response, 'Chrome /json');
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new Error('Chrome /json returned no targets');
  }
  const page = targets.find(
    (target) => target.type === 'page' && typeof target.webSocketDebuggerUrl === 'string',
  );
  if (!page?.webSocketDebuggerUrl) {
    throw new Error('Chrome /json returned no debuggable page target');
  }
  return page.webSocketDebuggerUrl;
}

async function evaluate<T>(cdp: CdpClient, expression: string): Promise<T> {
  const response = await cdp.call<EvaluateResponse>('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (response.exceptionDetails) {
    throw new Error(
      response.exceptionDetails.exception?.description ??
        response.exceptionDetails.text ??
        'page evaluation failed',
    );
  }
  return response.result.value as T;
}

async function waitFor<T>(
  description: string,
  probe: () => Promise<T | null | false>,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value !== null && value !== false) return value;
    } catch (error) {
      lastError = error;
    }
    await Bun.sleep(100);
  }
  const suffix = lastError ? `: ${errorMessage(lastError)}` : '';
  throw new Error(`timed out waiting for ${description}${suffix}`);
}

async function step(
  number: number,
  label: string,
  run: () => Promise<string | void>,
): Promise<void> {
  try {
    const detail = await run();
    console.log(`PASS ${number} — ${label}${detail ? ` (${detail})` : ''}`);
  } catch (error) {
    failureReported = true;
    console.error(`FAIL ${number} — ${label}: ${errorMessage(error)}`);
    throw error;
  }
}

function touchPoint(point: Point, id = 1): Record<string, number> {
  return {
    x: point.x,
    y: point.y,
    radiusX: 1,
    radiusY: 1,
    force: 1,
    id,
  };
}

async function dispatchTouch(
  cdp: CdpClient,
  type: 'touchStart' | 'touchMove' | 'touchEnd',
  points: Record<string, number>[],
): Promise<void> {
  await cdp.call('Input.dispatchTouchEvent', { type, touchPoints: points });
}

async function run(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    console.log(USAGE);
    return;
  }
  const config = parseArgs(argv);
  const cookie = await signInAndPrepareOwl(config);
  const cdp = await CdpClient.connect(await chromePageTarget(config.chromePort));

  try {
    await cdp.call('Page.enable');
    await cdp.call('Runtime.enable');
    await cdp.call('Network.enable');
    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 3,
      mobile: true,
    });
    await cdp.call('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 5,
    });
    const installed = await cdp.call<{ success?: boolean }>('Network.setCookie', {
      name: cookie.cookieName,
      value: cookie.cookieValue,
      url: `${config.base.origin}/`,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    });
    if (installed.success !== true) throw new Error('Chrome refused the session cookie');

    await step(1, 'navigate to /owlery and enter compose', async () => {
      const destination = apiUrl(config.base, '/owlery').toString();
      const navigation = await cdp.call<{ errorText?: string }>('Page.navigate', {
        url: destination,
      });
      if (navigation.errorText) throw new Error(navigation.errorText);
      await waitFor('the Owlery mailbox', () =>
        evaluate<boolean>(
          cdp,
          `location.pathname === "/owlery" &&
            document.readyState === "complete" &&
            document.querySelector(".ow-send") !== null`,
        ),
      );
      const sendState = await evaluate<{ found: boolean; disabled: boolean }>(
        cdp,
        `(() => {
          const button = document.querySelector(".ow-send");
          return {
            found: button instanceof HTMLButtonElement,
            disabled: button instanceof HTMLButtonElement ? button.disabled : false
          };
        })()`,
      );
      if (!sendState.found) throw new Error('the Send a letter control did not appear');
      if (sendState.disabled) throw new Error('the owl is away and compose is disabled');
      await evaluate(
        cdp,
        `(() => {
          const button = document.querySelector(".ow-send");
          if (!(button instanceof HTMLButtonElement)) throw new Error("missing send control");
          button.click();
        })()`,
      );
      await waitFor('the compose parchment', () =>
        evaluate<boolean>(
          cdp,
          `document.querySelector(".ow-parch") !== null &&
            document.querySelector(".ow-parch .ow-inkwrap") !== null`,
        ),
      );
    });

    await evaluate(
      cdp,
      `(() => {
        window.__burrowTouchProbe = {
          touchStarts: 0,
          touchMoves: 0,
          pointerTypes: []
        };
        document.addEventListener("touchstart", () => {
          window.__burrowTouchProbe.touchStarts += 1;
        }, { capture: true, passive: true });
        document.addEventListener("touchmove", () => {
          window.__burrowTouchProbe.touchMoves += 1;
        }, { capture: true, passive: true });
        document.addEventListener("pointerdown", (event) => {
          window.__burrowTouchProbe.pointerTypes.push(event.pointerType);
        }, { capture: true });
      })()`,
    );

    await step(2, 'genuine touch creates and focuses a positioned text box', async () => {
      const before = await evaluate<TouchMonitor & { point: Point; textBoxes: number }>(
        cdp,
        `(() => {
          const parchment = document.querySelector(".ow-parch");
          if (!(parchment instanceof HTMLElement)) throw new Error("missing parchment");
          parchment.scrollIntoView({ block: "center" });
          const rect = parchment.getBoundingClientRect();
          return {
            point: {
              x: rect.left + rect.width * 0.18,
              y: rect.top + rect.height * 0.18
            },
            textBoxes: parchment.querySelectorAll(".ow-positioned-text").length,
            touchStarts: window.__burrowTouchProbe.touchStarts,
            touchMoves: window.__burrowTouchProbe.touchMoves,
            pointerTypes: window.__burrowTouchProbe.pointerTypes
          };
        })()`,
      );
      await dispatchTouch(cdp, 'touchStart', [touchPoint(before.point)]);
      await dispatchTouch(cdp, 'touchEnd', []);
      const result = await waitFor(
        'the positioned text box to focus for the mobile keyboard',
        () =>
          evaluate<
            TouchMonitor & {
              count: number;
              focused: boolean;
              editable: boolean;
            } | false
          >(
            cdp,
            `(() => {
              const boxes = Array.from(document.querySelectorAll(".ow-positioned-text"));
              const textBox = boxes.at(-1);
              if (!(textBox instanceof HTMLTextAreaElement)) return false;
              return {
                count: boxes.length,
                focused: document.activeElement === textBox,
                editable: !textBox.disabled && !textBox.readOnly && textBox.tabIndex === 0,
                touchStarts: window.__burrowTouchProbe.touchStarts,
                touchMoves: window.__burrowTouchProbe.touchMoves,
                pointerTypes: window.__burrowTouchProbe.pointerTypes
              };
            })()`,
          ).then((value) =>
            value &&
            value.count === before.textBoxes + 1 &&
            value.focused &&
            value.editable
              ? value
              : false,
          ),
      );
      const touchStarts = result.touchStarts - before.touchStarts;
      const pointerTypes = result.pointerTypes.slice(before.pointerTypes.length);
      if (touchStarts < 1) throw new Error('the page observed no touchstart');
      if (!pointerTypes.includes('touch')) {
        throw new Error('the page observed no pointerType "touch"');
      }
      return `one editable box focused, touchstart ${touchStarts}, pointerType touch`;
    });

    await step(3, 'switch to Draw', async () => {
      await evaluate(
        cdp,
        `(() => {
          const draw = Array.from(document.querySelectorAll(".ow-tool")).find(
            (button) => button.textContent?.includes("Draw")
          );
          if (!(draw instanceof HTMLButtonElement)) throw new Error("missing Draw control");
          draw.click();
        })()`,
      );
      const state = await waitFor('Draw mode and wrapper touch-action', () =>
        evaluate<{ drawMode: boolean; touchAction: string; pointerEvents: string } | false>(
          cdp,
          `(() => {
            const parchment = document.querySelector(".ow-parch");
            const wrapper = document.querySelector(".ow-inkwrap");
            if (!(parchment instanceof HTMLElement) || !(wrapper instanceof HTMLElement)) {
              return false;
            }
            const style = getComputedStyle(wrapper);
            return {
              drawMode: parchment.classList.contains("ow-tool-draw"),
              touchAction: style.touchAction,
              pointerEvents: style.pointerEvents
            };
          })()`,
        ).then((value) =>
          value && value.drawMode && value.touchAction === 'none' && value.pointerEvents === 'auto'
            ? value
            : false,
        ),
      );
      return `touch-action ${state.touchAction}, pointer-events ${state.pointerEvents}`;
    });

    await step(4, 'genuine touch drag draws ink without scrolling', async () => {
      const before = await evaluate<
        TouchMonitor & {
          start: Point;
          end: Point;
          scrollY: number;
          maxScroll: number;
          fingerDirection: 'up' | 'down';
          scrollDirection: 'up' | 'down';
          scrollRoom: number;
          polylines: number;
        }
      >(
        cdp,
        `(() => {
          const wrapper = document.querySelector(".ow-inkwrap");
          if (!(wrapper instanceof HTMLElement)) throw new Error("missing ink wrapper");
          wrapper.scrollIntoView({ block: "center" });
          const maxScroll = Math.max(
            0,
            document.documentElement.scrollHeight - window.innerHeight
          );
          if (maxScroll < 8) {
            throw new Error("the page has too little scroll range to prove suppression");
          }
          const margin = Math.min(24, Math.max(2, Math.floor(maxScroll / 4)));
          const interiorScroll = Math.max(
            margin,
            Math.min(window.scrollY, maxScroll - margin)
          );
          window.scrollTo({ top: interiorScroll, behavior: "instant" });
          const scrollY = window.scrollY;
          if (!(scrollY > 0 && scrollY < maxScroll)) {
            throw new Error("could not establish an interior scroll position");
          }
          const roomDown = maxScroll - scrollY;
          const roomUp = scrollY;
          const fingerDirection = roomDown >= roomUp ? "up" : "down";
          const scrollDirection = fingerDirection === "up" ? "down" : "up";
          const scrollRoom = scrollDirection === "down" ? roomDown : roomUp;
          const rect = wrapper.getBoundingClientRect();
          const startY =
            rect.top + rect.height * (fingerDirection === "up" ? 0.70 : 0.30);
          const endY =
            rect.top + rect.height * (fingerDirection === "up" ? 0.30 : 0.70);
          return {
            start: { x: rect.left + rect.width * 0.25, y: startY },
            end: { x: rect.left + rect.width * 0.75, y: endY },
            scrollY,
            maxScroll,
            fingerDirection,
            scrollDirection,
            scrollRoom,
            polylines: wrapper.querySelectorAll(".ow-inkpad polyline").length,
            touchStarts: window.__burrowTouchProbe.touchStarts,
            touchMoves: window.__burrowTouchProbe.touchMoves,
            pointerTypes: window.__burrowTouchProbe.pointerTypes
          };
        })()`,
      );
      if (before.maxScroll <= 0) {
        throw new Error('the page has no scroll range, so scroll suppression cannot be proved');
      }
      if (before.scrollRoom <= 0) {
        throw new Error('the chosen drag direction starts at its scroll boundary');
      }

      let started = false;
      try {
        await dispatchTouch(cdp, 'touchStart', [touchPoint(before.start)]);
        started = true;
        for (let index = 1; index <= 12; index += 1) {
          const fraction = index / 12;
          const point = {
            x: before.start.x + (before.end.x - before.start.x) * fraction,
            y: before.start.y + (before.end.y - before.start.y) * fraction,
          };
          await dispatchTouch(cdp, 'touchMove', [touchPoint(point)]);
        }
      } finally {
        if (started) await dispatchTouch(cdp, 'touchEnd', []);
      }

      const after = await waitFor(
        'React to paint the touch stroke',
        async () => {
          const state = await evaluate<
            TouchMonitor & {
              scrollY: number;
              polylines: number;
              pointCounts: number[];
            }
          >(
            cdp,
            `(() => {
              const wrapper = document.querySelector(".ow-inkwrap");
              if (!(wrapper instanceof HTMLElement)) throw new Error("missing ink wrapper");
              const lines = Array.from(
                wrapper.querySelectorAll(".ow-inkpad polyline")
              );
              return {
                scrollY: window.scrollY,
                polylines: lines.length,
                pointCounts: lines.map((line) =>
                  line instanceof SVGPolylineElement ? line.points.numberOfItems : 0
                ),
                touchStarts: window.__burrowTouchProbe.touchStarts,
                touchMoves: window.__burrowTouchProbe.touchMoves,
                pointerTypes: window.__burrowTouchProbe.pointerTypes
              };
            })()`,
          );
          const newPointCount = Math.max(
            0,
            ...state.pointCounts.slice(before.polylines)
          );
          return state.polylines > before.polylines && newPointCount > 1 ? state : null;
        },
        5_000,
      );

      const touchStarts = after.touchStarts - before.touchStarts;
      const touchMoves = after.touchMoves - before.touchMoves;
      const pointerTypes = after.pointerTypes.slice(before.pointerTypes.length);
      const newPointCount = Math.max(0, ...after.pointCounts.slice(before.polylines));
      if (touchStarts < 1) throw new Error('the drag emitted no observed touchstart');
      if (touchMoves < 1) throw new Error('the drag emitted no observed touchmove');
      if (!pointerTypes.includes('touch')) {
        throw new Error('the drag emitted no pointerType "touch"');
      }
      if (newPointCount <= 1) {
        throw new Error('the newly drawn stroke did not render multiple points');
      }
      if (after.scrollY !== before.scrollY) {
        throw new Error(`the page scrolled from ${before.scrollY} to ${after.scrollY}`);
      }
      return (
        `touchstart ${touchStarts}, touchmove ${touchMoves}, pointerType touch, ` +
        `new stroke points ${newPointCount}, finger ${before.fingerDirection} ` +
        `(would scroll ${before.scrollDirection}, room ${before.scrollRoom}), ` +
        `startScroll ${before.scrollY}, maxScroll ${before.maxScroll}, ` +
        `endScroll ${after.scrollY}`
      );
    });

    await step(5, 'genuine touch carries and places a stamp', async () => {
      const before = await evaluate<
        TouchMonitor & {
          chip: Point;
          glyph: string;
          stamps: number;
        }
      >(
        cdp,
        `(() => {
          const chip = Array.from(document.querySelectorAll(".ow-chip")).find(
            (candidate) => candidate instanceof HTMLButtonElement && !candidate.disabled
          );
          if (!(chip instanceof HTMLButtonElement)) throw new Error("missing enabled stamp chip");
          chip.scrollIntoView({ block: "center" });
          const rect = chip.getBoundingClientRect();
          return {
            chip: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
            glyph: chip.textContent?.trim() ?? "",
            stamps: document.querySelectorAll(".ow-positioned-stamp-shell").length,
            touchStarts: window.__burrowTouchProbe.touchStarts,
            touchMoves: window.__burrowTouchProbe.touchMoves,
            pointerTypes: window.__burrowTouchProbe.pointerTypes
          };
        })()`,
      );
      if (!before.glyph) throw new Error('the enabled stamp chip had no glyph');

      await dispatchTouch(cdp, 'touchStart', [touchPoint(before.chip)]);
      await dispatchTouch(cdp, 'touchEnd', []);
      await waitFor('the touched stamp to be carried', () =>
        evaluate<boolean>(
          cdp,
          `(() => {
            const pressed = Array.from(document.querySelectorAll(".ow-chip")).find(
              (chip) => chip.getAttribute("aria-pressed") === "true"
            );
            const parchment = document.querySelector(".ow-parch");
            return pressed?.textContent?.trim() === ${JSON.stringify(before.glyph)} &&
              parchment?.classList.contains("ow-stamp-holding") === true;
          })()`,
        ),
      );

      const landing = await evaluate<Point>(
        cdp,
        `(() => {
          const parchment = document.querySelector(".ow-parch");
          if (!(parchment instanceof HTMLElement)) throw new Error("missing parchment");
          parchment.scrollIntoView({ block: "center" });
          const rect = parchment.getBoundingClientRect();
          return { x: rect.left + rect.width * 0.80, y: rect.top + rect.height * 0.72 };
        })()`,
      );
      await dispatchTouch(cdp, 'touchStart', [touchPoint(landing)]);
      await dispatchTouch(cdp, 'touchEnd', []);

      const after = await waitFor(
        'the carried stamp to land at the touched parchment point',
        () =>
          evaluate<
            TouchMonitor & {
              stamps: number;
              glyph: string;
              left: number;
              top: number;
              holding: boolean;
            } | false
          >(
            cdp,
            `(() => {
              const shells = Array.from(
                document.querySelectorAll(".ow-positioned-stamp-shell")
              );
              const shell = shells.at(-1);
              if (!(shell instanceof HTMLElement)) return false;
              const stamp = shell.querySelector(".ow-positioned-stamp");
              return {
                stamps: shells.length,
                glyph: stamp?.textContent?.trim() ?? "",
                left: Number.parseFloat(shell.style.left),
                top: Number.parseFloat(shell.style.top),
                holding: document.querySelector('.ow-chip[aria-pressed="true"]') !== null,
                touchStarts: window.__burrowTouchProbe.touchStarts,
                touchMoves: window.__burrowTouchProbe.touchMoves,
                pointerTypes: window.__burrowTouchProbe.pointerTypes
              };
            })()`,
          ).then((value) =>
            value &&
            value.stamps === before.stamps + 1 &&
            value.glyph === before.glyph &&
            !value.holding
              ? value
              : false,
          ),
      );
      const touchStarts = after.touchStarts - before.touchStarts;
      const pointerTypes = after.pointerTypes.slice(before.pointerTypes.length);
      if (touchStarts < 2) throw new Error('the two-tap placement emitted fewer than two touchstarts');
      if (!pointerTypes.includes('touch')) {
        throw new Error('the stamp gesture emitted no pointerType "touch"');
      }
      if (Math.abs(after.left - 80) > 3 || Math.abs(after.top - 72) > 3) {
        throw new Error(`the stamp landed at ${after.left}%,${after.top}% instead of the touch`);
      }
      return (
        `${before.glyph} at ${after.left.toFixed(1)}%,${after.top.toFixed(1)}%, ` +
        `touchstart ${touchStarts}, pointerType touch`
      );
    });

    await step(6, 'genuine long-press drags the stamp without scrolling', async () => {
      const before = await evaluate<
        TouchMonitor & {
          start: Point;
          end: Point;
          left: number;
          top: number;
          scrollY: number;
          maxScroll: number;
          scrollDirection: 'up' | 'down';
          scrollRoom: number;
        }
      >(
        cdp,
        `(() => {
          const shells = Array.from(document.querySelectorAll(".ow-positioned-stamp-shell"));
          const shell = shells.at(-1);
          if (!(shell instanceof HTMLElement)) throw new Error("missing placed stamp");
          const handle = shell.querySelector(".ow-stamp-drag-handle");
          if (!(handle instanceof HTMLButtonElement)) throw new Error("missing HTML stamp handle");
          handle.scrollIntoView({ block: "center" });
          const maxScroll = Math.max(
            0,
            document.documentElement.scrollHeight - window.innerHeight
          );
          if (maxScroll < 8) {
            throw new Error("the page has too little scroll range to prove suppression");
          }
          const margin = Math.min(24, Math.max(2, Math.floor(maxScroll / 4)));
          const interiorScroll = Math.max(margin, Math.min(window.scrollY, maxScroll - margin));
          window.scrollTo({ top: interiorScroll, behavior: "instant" });
          const scrollY = window.scrollY;
          if (!(scrollY > 0 && scrollY < maxScroll)) {
            throw new Error("could not establish an interior scroll position");
          }
          const roomDown = maxScroll - scrollY;
          const roomUp = scrollY;
          const fingerDirection = roomDown >= roomUp ? "up" : "down";
          const scrollDirection = fingerDirection === "up" ? "down" : "up";
          const scrollRoom = scrollDirection === "down" ? roomDown : roomUp;
          const rect = handle.getBoundingClientRect();
          const distance = 44;
          return {
            start: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
            end: {
              x: rect.left + rect.width / 2 - 36,
              y: rect.top + rect.height / 2 + (fingerDirection === "up" ? -distance : distance)
            },
            left: Number.parseFloat(shell.style.left),
            top: Number.parseFloat(shell.style.top),
            scrollY,
            maxScroll,
            scrollDirection,
            scrollRoom,
            touchStarts: window.__burrowTouchProbe.touchStarts,
            touchMoves: window.__burrowTouchProbe.touchMoves,
            pointerTypes: window.__burrowTouchProbe.pointerTypes
          };
        })()`,
      );
      if (before.scrollRoom <= 0) {
        throw new Error('the chosen drag direction starts at its scroll boundary');
      }

      let started = false;
      try {
        await dispatchTouch(cdp, 'touchStart', [touchPoint(before.start)]);
        started = true;
        await Bun.sleep(380);
        for (let index = 1; index <= 8; index += 1) {
          const fraction = index / 8;
          const point = {
            x: before.start.x + (before.end.x - before.start.x) * fraction,
            y: before.start.y + (before.end.y - before.start.y) * fraction,
          };
          await dispatchTouch(cdp, 'touchMove', [touchPoint(point)]);
        }
      } finally {
        if (started) await dispatchTouch(cdp, 'touchEnd', []);
      }

      const after = await waitFor(
        'the long-pressed stamp to move',
        () =>
          evaluate<
            TouchMonitor & {
              left: number;
              top: number;
              scrollY: number;
            } | false
          >(
            cdp,
            `(() => {
              const shells = Array.from(
                document.querySelectorAll(".ow-positioned-stamp-shell")
              );
              const shell = shells.at(-1);
              if (!(shell instanceof HTMLElement)) return false;
              return {
                left: Number.parseFloat(shell.style.left),
                top: Number.parseFloat(shell.style.top),
                scrollY: window.scrollY,
                touchStarts: window.__burrowTouchProbe.touchStarts,
                touchMoves: window.__burrowTouchProbe.touchMoves,
                pointerTypes: window.__burrowTouchProbe.pointerTypes
              };
            })()`,
          ).then((value) =>
            value &&
            (Math.abs(value.left - before.left) > 1 || Math.abs(value.top - before.top) > 1)
              ? value
              : false,
          ),
        5_000,
      );
      const touchStarts = after.touchStarts - before.touchStarts;
      const touchMoves = after.touchMoves - before.touchMoves;
      const pointerTypes = after.pointerTypes.slice(before.pointerTypes.length);
      if (touchStarts < 1) throw new Error('the long-press emitted no observed touchstart');
      if (touchMoves < 1) throw new Error('the drag emitted no observed touchmove');
      if (!pointerTypes.includes('touch')) {
        throw new Error('the long-press drag emitted no pointerType "touch"');
      }
      if (after.scrollY !== before.scrollY) {
        throw new Error(`the page scrolled from ${before.scrollY} to ${after.scrollY}`);
      }
      return (
        `${before.left.toFixed(1)}%,${before.top.toFixed(1)}% → ` +
        `${after.left.toFixed(1)}%,${after.top.toFixed(1)}%, touchstart ${touchStarts}, ` +
        `touchmove ${touchMoves}, pointerType touch, would scroll ${before.scrollDirection} ` +
        `(room ${before.scrollRoom}), startScroll ${before.scrollY}, ` +
        `maxScroll ${before.maxScroll}, endScroll ${after.scrollY}`
      );
    });
  } finally {
    cdp.close();
  }
}

try {
  await run();
} catch (error) {
  if (!failureReported) console.error(`FAIL setup — ${errorMessage(error)}`);
  process.exitCode = 1;
}
