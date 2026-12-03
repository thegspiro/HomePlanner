import type { Route } from '../../../module.ts';
import { HttpError } from '../../../lib/http.ts';
import { studySwitched } from './state.ts';

/**
 * The old Remembrall's routes that go away at the switch (P10b; ISC-124, ISC-86, ISC-108).
 *
 * After the switch marker exists each of these answers 410 `retired` before its handler runs, so
 * nothing it would have done (an answer on a verse's ladder, a guided step, a deck or note edit, a
 * push to the October Anki) reaches a stored row. Before the switch every one of them works
 * exactly as it did. The refusal sits in the route's `preflight`, which the router runs after the
 * scope check and before the grown-up gate and the handler; the handler itself is left as written,
 * so its own audit call stays in its source.
 *
 * Reads that only show the old record stay for the parents (`/stats`, `/progress`, `/overview`,
 * `/decks`, the notes and prefs reads), and so do the two that write nothing (`POST /preview`, and
 * `/passage`). The new Remembrall's own routes live under `/study/*` and are never retired.
 */
export const RETIRED_ROUTES: readonly string[] = [
  // the old queue and review, and the verse grade
  'GET /queue',
  'POST /review',
  'POST /undo',
  'POST /cards/:id/act',
  'POST /verses/:noteId/act',
  // guided lessons
  'GET /guided/current',
  'POST /guided/start',
  'POST /guided/continue',
  'POST /guided/reveal',
  'POST /guided/answer',
  'POST /guided/finish',
  // the level and stuck-card reads the old screens drew
  'GET /ladder',
  'GET /stuck',
  // the old dials (guided learning, its minutes, the per-person numbers)
  'PATCH /prefs',
  // deck and note writes on the old shelf
  'POST /decks',
  'PATCH /decks/:slug',
  'POST /decks/:slug/study',
  'POST /decks/:slug/notes',
  'POST /decks/:slug/members',
  'PATCH /notes/:id',
  'DELETE /notes/:id',
  'POST /bulk',
  // the Illuminator's drafts and pictures
  'POST /generate-set',
  'PATCH /draft/:id',
  'POST /draft/:id/approve',
  'DELETE /draft/:id',
  'POST /illustrate',
];

export const RETIRED_MESSAGE = 'This part of the old Remembrall is gone. Your decks are in the Remembrall.';

const key = (route: Pick<Route, 'method' | 'path'>) => `${route.method} ${route.path}`;

/** One route, refusing with 410 once the switch marker exists and working as written before it. */
export function retiredAfterSwitch(route: Route): Route {
  const before = route.preflight;
  return {
    ...route,
    preflight: (ctx) => {
      if (studySwitched(ctx.db)) throw new HttpError(410, RETIRED_MESSAGE, 'retired');
      before?.(ctx);
    },
  };
}

/**
 * Every route of the module, with each one `RETIRED_ROUTES` names wrapped. Throws when a name in the
 * list matches no route, so a renamed route can never quietly drop out of the retirement.
 */
export function retireAfterSwitch(routes: readonly Route[]): Route[] {
  const named = new Set(RETIRED_ROUTES);
  const found = new Set<string>();
  const out = routes.map((route) => {
    if (!named.has(key(route))) return route;
    found.add(key(route));
    return retiredAfterSwitch(route);
  });
  const missing = RETIRED_ROUTES.filter((name) => !found.has(name));
  if (missing.length) throw new Error(`retired Remembrall routes not found: ${missing.join(', ')}`);
  return out;
}

/** Whether a module route is one the switch retires. */
export function isRetiredRoute(route: Pick<Route, 'method' | 'path'>): boolean {
  return RETIRED_ROUTES.includes(key(route));
}
