/**
 * A wall left open picks up a new deploy by itself (ISC-96), with no server
 * change. The page compares its own entry script and stylesheet (Vite names
 * both by content hash) with the ones GET /panel serves now; when the served
 * page names a file this page has not loaded it reloads, but only while nobody
 * is touching the wall, it is on the home
 * board and Pat is quiet. The season the server stamps on <html> is not part
 * of the mark, so a theme switch never reloads anything.
 */

/** How often the page asks /panel what build it serves. */
export const FRESH_CHECK_MS = 60_000;
/**
 * A check with no answer by now is abandoned and the next one is scheduled,
 * whatever the request is doing (headers sent and a body that never ends), so
 * no request can stop the wall from picking up a deploy. A little longer than
 * the page's own request deadline, which normally ends a stalled read first.
 */
export const FRESH_ANSWER_MS = 15_000;
/** The page's own /panel request, body included, is aborted after this (Bun itself drops a quiet request at 10 s). */
export const FRESH_REQUEST_MS = 10_000;
/** How long the wall must sit untouched before it may reload. */
export const FRESH_QUIET_MS = 60_000;
/** While a new build waits, how often the page looks for its chance. */
export const FRESH_RETRY_MS = 15_000;
/**
 * A reload step this tab already tried is not tried again for this long, so a
 * page that comes back still old reloads at most once in this window, and a
 * build the tab once went after is never shut out for the life of the tab.
 */
export const FRESH_SAME_STEP_MS = 15 * 60_000;

/** The last reload step this tab made, and when (Date.now() milliseconds). */
export type FreshReloaded = { attempt: string; at: number };

function pathOf(url: string, base: string): string | null {
  try { return new URL(url, base).pathname; } catch { return null; }
}

/**
 * The build a served page names: its module scripts and its stylesheets, as
 * sorted paths ("/assets/index-AbC123.css /assets/index-AbC123.js"). Vite
 * names both by content hash, so a change to either one is a new build.
 * Empty when the page names neither.
 */
export function buildMark(html: string, base: string): string {
  const paths: string[] = [];
  for (const tag of html.match(/<script\b[^>]*>/gi) ?? []) {
    if (!/\btype\s*=\s*["']module["']/i.test(tag)) continue;
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const path = src ? pathOf(src, base) : null;
    if (path) paths.push(path);
  }
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if (!/\brel\s*=\s*["']?stylesheet\b/i.test(tag)) continue;
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const path = href ? pathOf(href, base) : null;
    if (path) paths.push(path);
  }
  return paths.sort().join(' ');
}

/**
 * The mark of the document this page is running in, read the same way. It can
 * name more than the served HTML did: a chunk loaded later adds its own
 * stylesheet to the page. So a served mark is a new build only when it names a
 * file this one lacks (servesNewFile), never because this page holds an extra one.
 */
export function documentBuildMark(doc: Document): string {
  const scripts = [...doc.querySelectorAll('script[type="module"][src]')]
    .map((script) => pathOf((script as HTMLScriptElement).src, doc.baseURI));
  const sheets = [...doc.querySelectorAll('link[rel="stylesheet"][href]')]
    .map((link) => pathOf((link as HTMLLinkElement).href, doc.baseURI));
  return [...scripts, ...sheets].filter((path): path is string => path !== null).sort().join(' ');
}

/**
 * Whether the page the server serves now names a file this page has not
 * loaded. Every build names its entry script and stylesheet by content hash,
 * so a deploy, a rollback included, always names one this page lacks; the same
 * deployment names only files this page already has.
 */
export function servesNewFile(served: string, running: string): boolean {
  const mine = new Set(running.split(' '));
  return served.split(' ').some((path) => !mine.has(path));
}

export type FreshWatch = { start: () => () => void };

/**
 * One reload this tab tried: from the build it was running to the build the
 * server named. The guard remembers the whole step, so only the same step
 * from the same page is never tried twice. A later deploy of a build the tab
 * once went after (a rollback, then the same build again) is a new step.
 */
export function reloadAttempt(from: string, to: string): string {
  return `${from} -> ${to}`;
}

export function createFreshWatch(deps: {
  /** This page's own mark. */
  current: string;
  /** The mark /panel serves now, or null when it could not be read. */
  fetchMark: () => Promise<string | null>;
  /** Milliseconds since the last touch on the wall. */
  quietFor: () => number;
  /** True while the home board shows and Pat is idle. */
  canReload: () => boolean;
  /** The last reload step this tab made, so a page that came back still old never loops on the same step. */
  reloadedFor: () => FreshReloaded | null;
  /** Reload for this reloadAttempt (the caller records it with the time, then reloads). */
  reload: (attempt: string) => void;
  /** Date.now() milliseconds. */
  now: () => number;
  schedule: (run: () => void, ms: number) => number;
  cancel: (id: number) => void;
}): FreshWatch {
  /** The same step from the same page, tried within FRESH_SAME_STEP_MS: leave it. */
  const triedJustNow = (attempt: string): boolean => {
    const last = deps.reloadedFor();
    return last !== null && last.attempt === attempt && deps.now() - last.at < FRESH_SAME_STEP_MS;
  };
  return {
    start() {
      let live = true;
      let id = 0;
      // The check whose answer counts, and its deadline. A check abandoned at
      // its deadline moves `check` on, so its late answer, if one ever comes,
      // is ignored and never starts a second loop of checks.
      let check = 0;
      let deadline = 0;
      // True once the server has named a build this page is not running.
      let waiting = false;
      const later = (ms: number) => { if (live) id = deps.schedule(step, ms); };
      /** The step to take for what /panel serves now, or null when there is nothing to do. */
      const stepFor = (mark: string | null): string | null => {
        if (!mark || !deps.current || !servesNewFile(mark, deps.current)) return null;
        const attempt = reloadAttempt(deps.current, mark);
        return triedJustNow(attempt) ? null : attempt;
      };
      /** Nobody has touched the wall for a while, it shows home and Pat is quiet. */
      const mayReload = () => deps.quietFor() >= FRESH_QUIET_MS && deps.canReload();
      const step = () => {
        if (!live) return;
        // While waiting, nothing is fetched until the wall may reload.
        if (waiting && !mayReload()) {
          later(FRESH_RETRY_MS);
          return;
        }
        const mine = ++check;
        deadline = deps.schedule(() => {
          if (!live || mine !== check) return;
          check += 1;
          later(waiting ? FRESH_RETRY_MS : FRESH_CHECK_MS);
        }, FRESH_ANSWER_MS);
        /** This check's answer still counts: its deadline has not passed. */
        const counts = () => {
          if (!live || mine !== check) return false;
          deps.cancel(deadline);
          return true;
        };
        void deps.fetchMark().then(
          (mark) => {
            if (!counts()) return;
            const attempt = stepFor(mark);
            if (!attempt) {
              // Nothing new, or the server went back to this page's own build: stop waiting.
              waiting = false;
              later(FRESH_CHECK_MS);
              return;
            }
            if (waiting) {
              // The fetch took time: someone may have tapped, or Pat woken, while
              // it was out. The wall is asked again at the moment of the reload.
              if (!mayReload()) {
                later(FRESH_RETRY_MS);
                return;
              }
              // Checked again at the moment it may reload: reload for what the server serves now.
              live = false;
              deps.reload(attempt);
              return;
            }
            waiting = true;
            step();
          },
          () => { if (counts()) later(waiting ? FRESH_RETRY_MS : FRESH_CHECK_MS); },
        );
      };
      // A page with no mark (the dev server) has nothing to compare.
      if (deps.current) later(FRESH_CHECK_MS);
      return () => { live = false; deps.cancel(id); deps.cancel(deadline); };
    },
  };
}
