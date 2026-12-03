import type { DB, Migration } from './db.ts';
import type { Actor, Role } from './auth.ts';
import type { TextNormalization } from './lib/text.ts';
import type { JsonBodyOptions } from './lib/request-body.ts';

/**
 * THE MODULE CONTRACT.
 *
 * A module is one object. It brings its own schema, its own routes, its own nav
 * entry, its own home widget, its own panel block, and its own export — and it
 * reaches the app through nothing else. Deleting a module's line from the
 * registry removes it from the database plan, the API, the navigation, the home
 * screen, the wall panel and the export, with no other edit anywhere. (ISC-41/42)
 */
type ModuleParts = {
  /** URL and table namespace. Lowercase, no spaces. */
  id: string;
  title: string;
  nav: NavEntry;
  /** Navigation requires an explicitly identified parent; unknown viewers fail closed. */
  parentsOnly?: boolean;
  /** Applied after core migrations, named `<id>/<name>` in `_migrations`. */
  migrations: Migration[];
  /** Mounted under `/api/m/<id>`. */
  routes: Route[];
  /** Rendered on the personal home screen. */
  widget: (ctx: ViewCtx) => unknown;
  /** Rendered on the ambient wall panel. Omit to stay off the panel. */
  panel?: (ctx: ViewCtx) => unknown;
  /** Login-free LAN-only routes mounted under `/api/panel/m/<id>`. */
  panelApi?: (ctx: PanelApiCtx) => Response | null | Promise<Response | null>;
  /**
   * Optional background work — a timer, a queue, a sweep.
   *
   * Called by the SERVER ENTRY POINT and nowhere else (`startModules`), never
   * by `createApp`, so a test suite, a drill, or a one-shot script builds the
   * whole app without ever acquiring a lane that ticks, writes, or spends.
   * A module that needs no background work simply omits it.
   */
  start?: (db: DB) => void;
  /**
   * Optional: the season the house is in, for one viewer (Christmas run ISA,
   * D-season). `app.ts` asks the registered modules in order and the first
   * answer wins; no answer is Everyday (`base`). `name` is the season, `look`
   * the theme this viewer paints in it (omit for the season's own theme). Both
   * must be `data-theme` words. Asked for a signed-in session, the wall
   * (`userId: null`) and the served `index.html` (`userId: null`, not family).
   * It reads and never writes. A module that owns no season omits it.
   */
  season?: (ctx: SeasonCtx) => SeasonAnswer | null;
  /**
   * Optional: the daily habits this module keeps itself, for one person on one
   * family day (the Remembrall task P9). Tasks asks the registered
   * modules (`server/daily-habits.ts`) and shows each answer on her Today list,
   * her kitchen wall list and the parents' family lists, beside the habits a
   * parent wrote. The module says whether it is done and how long the streak
   * is; no Tasks mark is ever written for it, and every Tasks mark route
   * refuses its `provided:` id. `at` is the instant of the read; `day` may be
   * another day (a parent's week view), answered without writing. A module
   * that keeps no habit omits it.
   */
  dailyHabits?: (ctx: DailyHabitsCtx) => ProvidedHabit[];
};

/** What the daily-habits hook is asked with. */
export type DailyHabitsCtx = { db: DB; userId: string; day: string; at: number };

/** One habit a module keeps itself. `id` starts `provided:`; `href` is where tapping it goes. */
export type ProvidedHabit = { id: `provided:${string}`; name: string; picture: string; done: boolean; streak: number; href: string };

/** What the season hook is asked with. `today` is the app's reading of the wall clock. */
export type SeasonCtx = { db: DB; userId: string | null; family: boolean; today: Date };

/** A module's answer: the season's name, and this viewer's theme in it when it is not the name. */
export type SeasonAnswer = { name: string; look?: string };

/**
 * A module is one of two shapes, and the compiler holds it to one (#131):
 * either its export writes files and it restores them itself, or its export
 * is always empty (The Calendar) and it has nothing to restore. The registry
 * sweep (`test/restore-required.test.ts`) asks the same of every module's
 * actual export.
 */
export type BurrowModule = ModuleParts & (
  | {
      /** Everything a human would want to still have if the app stopped running. */
      exportContent: (db: DB, text?: TextNormalization) => ExportFile[];
      /**
       * Rebuild this module's rows from its own export: the reader of the format
       * `exportContent` writes, including any older version of it.
       *
       * `files` is every file under `<id>/` in the export, media excluded, paths
       * export-root-relative as `exportContent` writes them (`grocery/list.md`),
       * text in `content`. It may hold files today's exporter no longer writes (an
       * older export), and it is empty when the export predates the module. An
       * entry with no `content` was not a plain file. People and media are
       * already restored. Throw, naming the file, on anything malformed, inside
       * one transaction, so a refusal leaves none of this module's rows.
       * `text` is the restore's one TextNormalization (mirrors `exportContent`).
       * The restore drill holds no module's reader: a module that exports
       * files is the only code that brings them back.
       */
      restore: (db: DB, files: readonly ExportFile[], people: RestorePeople, text: TextNormalization) => void;
    }
  | {
      /** Nothing: every table this module holds is transient or derived. */
      exportContent: (db: DB, text?: TextNormalization) => [];
      restore?: undefined;
    }
);

export type NavEntry = { label: string; glyph: string; href: string; order: number };

export type Route = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Relative to the module mount. `:name` segments become `ctx.params.name`. */
  path: string;
  /** Required scope. Every route declares one; there is no unscoped route. */
  scope: string;
  /** Additionally require admin. */
  admin?: boolean;
  /** Read-only business refusal after scope validation, before the admin gate. */
  preflight?: (ctx: Ctx) => void;
  handler: (ctx: Ctx) => unknown | Promise<unknown>;
};

export type Ctx = {
  db: DB;
  actor: Actor;
  req: Request;
  url: URL;
  /**
   * The address the request came from, handed down as the wall's routes get it
   * (`PanelApiCtx.ip`): the listener's answer, the socket's address, or
   * `cf-connecting-ip` when the server trusts its tunnel. Unlike a wall route, a
   * module route can arrive through that tunnel, so a route that gates on this
   * address also refuses a request carrying `cf-connecting-ip` (wall beats
   * Skylight, foundation A-R1).
   */
  ip: string;
  params: Record<string, string>;
  body: <T>(options?: JsonBodyOptions) => Promise<T>;
};

export type PanelApiCtx = {
  db: DB;
  req: Request;
  /** The address the request came from: the socket's, since a panel request through the public tunnel is refused before it gets here. */
  ip: string;
  method: string;
  subPath: string;
  body: Ctx['body'];
};

/**
 * Read-only context for widgets: always rendered for one person. `seenAs` is
 * true when a parent is looking through "See the Burrow as…": the home screen
 * is hers, but a widget may keep back what is hers alone (the Christmas hunt).
 * Absent on the wall and for an agent.
 */
export type ViewCtx = { db: DB; userId: string; today: Date; seenAs?: boolean; ip?: string };

/**
 * One file in the durable export. Text for anything a human should be able to
 * read in 2036; raw bytes for the pictures and sound that cannot be text.
 */
export type ExportFile = { path: string; content?: string; bytes?: Uint8Array };

/** One person a restore has written, as people.md named them. */
export type RestorePerson = {
  id: string;
  name: string;
  /** The name exactly as people.md wrote it, before line normalisation (older prayer exports quote it). */
  originalName: string;
  username: string | null;
  role: Role;
};

/**
 * The people a restore has already written, and every way an export names
 * them. Each lookup reads `users`, so it answers exactly as the database does.
 */
export type RestorePeople = {
  /** Everyone, in people.md order. */
  readonly list: readonly RestorePerson[];
  /** The id of the person with this username, or undefined. */
  byUsername(username: unknown): string | undefined;
  /**
   * The id of the person with this display name. `null` stays null (an
   * export's "no person"); a value that is not a non-blank string, or names
   * nobody, is undefined: malformed.
   */
  byName(name: unknown): string | null | undefined;
  /** Whether this is the id of a restored person. */
  hasId(id: unknown): id is string;
};
