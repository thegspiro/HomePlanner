import type { DB } from '../../../db.ts';
import type { Actor } from '../../../auth.ts';
import type { Ctx, Route } from '../../../module.ts';
import { actorPerson, boundKeeper, getUser, keeperPerson } from '../../../actor.ts';
import { audit } from '../../../audit.ts';
import { badRequest, forbidden, HttpError, notFound } from '../../../lib/http.ts';
import { maskGuest } from '../../../lib/guests.ts';
import { takesPart } from '../../../lib/kids.ts';
import { hasLineBreak } from '../../../lib/text.ts';
import { shiftDay, tz } from '../../calendar/time.ts';
import { FAMILY, userId as seededId } from '../../../seed.ts';
import { cardAction, changeDeckOptions, CARD_ACTIONS, type CardActionId, type OptionsChange } from './actions.ts';
import { answer, OWN_ANSWER_SQL, presserOf, previewCard } from './answer.ts';
import { requireSwitched } from './gate.ts';
import { deckQueue, newLimitFor, type DeckCounts, type QueuedCard } from './queue.ts';
import { todayOf, type Rating, type SchedClock } from './sched.ts';
import { switchRecord } from './state.ts';
import {
  addDeckMember,
  clearPersonLimit,
  decksFor,
  getDeck,
  getDeckBySlug,
  getDeckOptions,
  getNote,
  getPersonLimit,
  getVerse,
  insertAction,
  insertDeck,
  removeDeckMember,
  setDeckOptions,
  setPersonLimit,
  studyDeckIdentity,
  type DeckOptions,
  type DeckRow,
} from './store.ts';
import { undoDepth, undoLast } from './undo.ts';
import { addNote, deleteNote, editNote, notePayload, NOTE_TYPES, saveVerse, versePayload } from './edit.ts';
import { buildPile, PileError, pileFaces, readPile, type Pile } from './pile.ts';
import { approveDraft, deleteDraft, draftMeaning, draftPayload, editDraft, waitingDrafts, waitingOn } from './meaning.ts';
import { moveVerse, verseOrder } from './order.ts';
import { requestImage } from '../../../ai.ts';
import { discardUnreferencedMediaRow, storeMedia } from '../../../media.ts';

/**
 * The new Remembrall's study routes (P5), mounted in the scriptorium module under
 * `/api/m/scriptorium/study/*`.
 *
 * - **Dormant.** Every route answers 409 `not_switched` until the switch marker exists. The check
 *   is the first line of every handler, so it runs after the scope check and the grown-up gate: a
 *   girl is refused a parents' route with 403 whether or not the house is switched, and a member
 *   token reaches no admin route (test/agent-reach.test.ts). The writers one layer down refuse the
 *   same way (gate.ts).
 * - **Whose cards.** A person studies her own decks. A parent may name another person with
 *   `?user=` (studying out loud with a little one, starting a girl on a deck). An agent acts as the
 *   person its token is bound to; only a Keeper's agent, carrying `scriptorium:keeper` and bound to
 *   a parent who is an enabled admin right now, may name someone else.
 * - **Parents only** (ISC-93, ISC-95): changing a deck's options, a person's new-cards number and
 *   reading the parents' page; the meaning drafts and the verse order (P7b: ISC-66, 67, 69). Each
 *   is an `admin` route (a Keeper's agent passes the module's gate through `scriptorium:keeper`)
 *   with a live role check inside the handler as well.
 * - **Who pressed** (ISC-110): every answer and action names whose card it was and who pressed.
 * - **Audited.** Every mutating handler writes one audit row naming the mouth it came through.
 *
 * The deck list, the study screen and the agent lane read the same queue function (queue.ts), so
 * their numbers cannot disagree (ISC-9, ISC-14, ISC-23).
 */

// ── the clock, whose cards, who may do what ─────────────────────────────────────

/** The routes read the wall clock; every decision below it takes this one instant. */
function clockNow(): SchedClock {
  return { now: Date.now(), zone: tz() };
}

/** The only gate before the switch: 409 `not_switched` on every route. */
const dormant = (ctx: Ctx) => requireSwitched(ctx.db);

/** A person who exists and is not switched off; anyone else is "no such person". */
function existingPerson(db: DB, id: string): string {
  const person = getUser(db, id);
  if (!person || person.disabled_at) throw notFound('no such person');
  return person.id;
}

/**
 * The Keeper's lane for an agent: its token carries `scriptorium:keeper` and the person it is bound
 * to is an enabled admin at this instant (the same four locks as `keeperByProxy` in auth.ts, which a
 * module file may not import as a value).
 */
function keeperAgent(db: DB, actor: Actor): boolean {
  return actor.kind === 'agent' && actor.scopes.includes('scriptorium:keeper') && boundKeeper(db, actor);
}

/** A parent behind this request, right now: a signed-in admin, or a Keeper's agent. */
export function mayParent(db: DB, actor: Actor): boolean {
  if (actor.kind === 'user') {
    const person = getUser(db, actor.user.id);
    return !!person && !person.disabled_at && person.role === 'admin';
  }
  return keeperAgent(db, actor);
}

/**
 * The parent behind a parents' route, checked at this instant (as Cycle's routes are): a signed-in
 * admin, or a Keeper's agent bound to one, whose parent is the person recorded.
 */
function parentBehind(ctx: Ctx): string {
  const parent = keeperPerson(ctx.db, ctx.actor);
  if (!mayParent(ctx.db, ctx.actor)) throw forbidden('that one is for grown-ups');
  return parent;
}

/** A drafting outcome as the screen reads it: the writer's status and the drafts it left waiting. */
function meaningReply(db: DB, m: Awaited<ReturnType<typeof draftMeaning>>) {
  return { status: m.status, drafts: m.drafts.map((d) => draftPayload(db, d)) };
}

/**
 * Whose cards this request studies: the caller's own, unless a parent (or a Keeper's agent) names
 * someone with `?user=`.
 */
export function studyPerson(ctx: Ctx): string {
  const asked = ctx.url.searchParams.get('user');
  const named = asked === null || asked === '' ? null : asked;
  const actor = ctx.actor;
  if (actor.kind === 'user') {
    const me = actor.user.id;
    if (named === null || named === me) return me;
    if (!mayParent(ctx.db, actor)) throw forbidden('a person studies only her own cards');
    return existingPerson(ctx.db, named);
  }
  if (actor.kind === 'agent') {
    const bound = actor.user_id;
    if (!bound) throw forbidden('this token is not bound to a person');
    if (named === null || named === bound) return existingPerson(ctx.db, bound);
    if (!keeperAgent(ctx.db, actor)) throw forbidden('a bound token acts only as its own person');
    return existingPerson(ctx.db, named);
  }
  throw forbidden('sign in first');
}

/**
 * May this caller edit or delete the deck's shared cards? Any active admin parent, or an agent bound
 * to one. The same rule as `canChangeNotes` in the module's index.ts.
 */
export function mayEditCards(actor: Actor, db?: DB): boolean {
  if (actor.kind === 'user') return !actor.via && actor.user.role === 'admin' && !actor.user.disabled_at;
  if (actor.kind === 'agent' && actor.user_id) {
    if (db) {
      const bound = getUser(db, actor.user_id);
      return !!bound && !bound.disabled_at && bound.role === 'admin';
    }
    // No db at hand: the roster's admins, exactly as `canChangeNotes` answers.
    return FAMILY.some((f) => f.role === 'admin' && seededId(f.name) === actor.user_id);
  }
  return false;
}

/** Anyone who may write to the Remembrall may make a deck (Anki's Create Deck; the old shelf's rule). */
export function mayCreateDecks(actor: Actor): boolean {
  return actor.kind !== 'anon' && (actor.scopes.includes('*') || actor.scopes.includes('scriptorium:write'));
}

function studyDeck(db: DB, slug: string): DeckRow {
  const deck = getDeckBySlug(db, slug);
  if (!deck) throw notFound('no such deck');
  return deck;
}

function studies(db: DB, deckId: string, person: string): boolean {
  return db.query('SELECT 1 FROM scriptorium_deck_members WHERE deck_id = ? AND user_id = ?').get(deckId, person) != null;
}

// ── the deck list ───────────────────────────────────────────────────────────────

/** Anki's column words, in Anki's order (`decks_deck`, `statistics_counts_new_cards`, `decks_learn_header`, `decks_review_header`). */
export const DECK_LIST_COLUMNS = ['Deck', 'New', 'Learn', 'Due'] as const;

/**
 * Anki's deck-list actions in Anki's places (ISC-16): Create Deck beneath the list (Import File
 * joins it once milestone 2's importer exists, never as a dead button), Browse and Stats in the top
 * bar. Create Deck is listed only for a caller who may make one.
 */
function deckListActions(actor: Actor) {
  return {
    top: [
      { id: 'browse', label: 'Browse' },
      { id: 'stats', label: 'Stats' },
    ],
    below: mayCreateDecks(actor) ? [{ id: 'create_deck', label: 'Create Deck' }] : [],
  };
}

/** The line a person who studies no deck sees (ISC-19, the approved deck list's empty state). */
export const NO_DECKS = { text: 'No decks yet.', link: 'Browse', after: 'to start one.' } as const;

export type DeckListRow = {
  id: string;
  slug: string;
  name: string;
  kind: DeckRow['kind'];
  counts: DeckCounts;
  /** Edit shows on the study screen only to whoever may edit this deck's cards (ISC-32, ISC-96). */
  may_edit_cards: boolean;
  may_change_options: boolean;
};

export function deckListFor(db: DB, actor: Actor, person: string, clock: SchedClock): DeckListRow[] {
  const editor = mayEditCards(actor, db);
  const parent = mayParent(db, actor);
  return decksFor(db, person).map((deck) => ({
    id: deck.id,
    slug: deck.slug,
    name: deck.name,
    kind: deck.kind,
    counts: deckQueue(db, person, deck.id, clock).counts,
    may_edit_cards: editor,
    may_change_options: parent,
  }));
}

function deckListPayload(db: DB, actor: Actor, person: string, clock: SchedClock) {
  const decks = deckListFor(db, actor, person, clock);
  return {
    user: person,
    columns: DECK_LIST_COLUMNS,
    decks,
    empty: decks.length === 0 ? NO_DECKS : null,
    actions: deckListActions(actor),
    may_create_decks: mayCreateDecks(actor),
  };
}

// ── the study screen ────────────────────────────────────────────────────────────

/** Anki's four grade buttons, in Anki's order. */
export const GRADE_WORDS = ['Again', 'Hard', 'Good', 'Easy'] as const;

function cardFace(db: DB, person: string, queued: QueuedCard, clock: SchedClock) {
  const note = getNote(db, queued.noteId)!;
  const preview = previewCard(db, person, queued.cardId, clock);
  return {
    id: queued.cardId,
    note_id: queued.noteId,
    ord: queued.ord,
    queue: queued.kind,
    note: { kind: note.kind, fields: note.fields, pile_kind: note.pile_kind },
    leech: queued.state?.leech === 1,
    buttons: GRADE_WORDS.map((label, i) => ({ rating: (i + 1) as Rating, label, time: preview.labels[i]! })),
  };
}

/**
 * What the study screen shows next in one deck: the card (or the congratulations line) and the
 * deck's three numbers at this moment, which are the deck list's (ISC-23). `prefer` puts a card
 * back on screen first when it is in the queue (undo returns the card it undid, ISC-26).
 */
export function studyNext(db: DB, actor: Actor, person: string, deck: DeckRow, clock: SchedClock, prefer: string | null = null) {
  const queue = deckQueue(db, person, deck.id, clock);
  const card = (prefer ? queue.cards.find((c) => c.cardId === prefer) : undefined) ?? queue.cards[0] ?? null;
  return {
    user: person,
    deck: { id: deck.id, slug: deck.slug, name: deck.name },
    counts: queue.counts,
    congratulations: card === null,
    card: card ? cardFace(db, person, card, clock) : null,
    more: CARD_ACTIONS,
    may_edit: mayEditCards(actor, db),
    undo: undoDepth(db, person, clock),
  };
}

/** The deck a card belongs to, for the reply that shows the next card. */
function deckOfCard(db: DB, cardId: string): DeckRow | null {
  const row = db
    .query<{ deck_id: string }, [string]>(
      'SELECT n.deck_id FROM scriptorium_cards c JOIN scriptorium_notes n ON n.id = c.note_id WHERE c.id = ?',
    )
    .get(cardId);
  return row ? getDeck(db, row.deck_id) : null;
}

// ── body readers ────────────────────────────────────────────────────────────────

type Body = Record<string, unknown>;

async function bodyOf(ctx: Ctx): Promise<Body> {
  const raw = await ctx.body<unknown>({ optional: true });
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('expected a JSON object');
  return raw as Body;
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw badRequest(`${field} is required`);
  return value;
}

/** Deck options travel in the API's snake_case; the store reads camelCase. */
const OPTION_KEYS: Record<string, keyof OptionsChange> = {
  preset_name: 'presetName',
  new_per_day: 'newPerDay',
  reviews_per_day: 'reviewsPerDay',
  learning_steps: 'learningSteps',
  relearning_steps: 'relearningSteps',
  leech_threshold: 'leechThreshold',
  leech_action: 'leechAction',
  desired_retention: 'desiredRetention',
  bury_new: 'buryNew',
  bury_reviews: 'buryReviews',
  bury_interday: 'buryInterday',
  max_interval_days: 'maxIntervalDays',
  weights: 'weights',
};

export function optionsPayload(o: DeckOptions) {
  return {
    preset_name: o.presetName,
    new_per_day: o.newPerDay,
    reviews_per_day: o.reviewsPerDay,
    learning_steps: o.learningSteps,
    relearning_steps: o.relearningSteps,
    leech_threshold: o.leechThreshold,
    leech_action: o.leechAction,
    desired_retention: o.desiredRetention,
    bury_new: o.buryNew,
    bury_reviews: o.buryReviews,
    bury_interday: o.buryInterday,
    max_interval_days: o.maxIntervalDays,
    weights: o.weights,
    updated_at: o.updatedAt,
  };
}

/**
 * Anki's stock preset, which a deck made with Create Deck starts on (AB-51): 20 new a day, 200
 * reviews, steps 1m 10m, relearning 10m, leech at 8 tagged, retention 0.90, maximum interval 36,500
 * days, burying off. Its weights are left to the deck default, the family's own (ISC-133).
 */
export function stockOptions(by: string | null, at: string): DeckOptions {
  return {
    presetName: 'Default',
    newPerDay: 20,
    reviewsPerDay: 200,
    learningSteps: [1, 10],
    relearningSteps: [10],
    leechThreshold: 8,
    leechAction: 'tag',
    desiredRetention: 0.9,
    buryNew: false,
    buryReviews: false,
    buryInterday: false,
    maxIntervalDays: 36500,
    weights: null,
    updatedBy: by,
    updatedAt: at,
  };
}

// ── the parents' page ───────────────────────────────────────────────────────────

/** The fourteen family days the parents' page shows, oldest first, ending today (ISC-79). */
export const FAMILY_DAYS = 14;
/** Each answer's time counts up to 60 seconds, the deck file's "Maximum answer seconds" (ISC-80). */
export const ANSWER_CAP_MS = 60_000;

export type FamilyDay = { day: string; cards: number; ms: number; minutes: number; again: number; again_share: number | null };

/**
 * One girl's fourteen days, from her own answers only (ISC-116): not a parent's or an agent's on
 * her cards, not an undone one, only on the new store's cards and after the switch (ISC-122).
 */
export function familyDays(db: DB, girl: string, today: string): FamilyDay[] {
  const days = Array.from({ length: FAMILY_DAYS }, (_, i) => shiftDay(today, i - (FAMILY_DAYS - 1)));
  const switched = switchRecord(db)?.switched_at ?? '9999';
  const rows = db
    .query<{ day: string; cards: number; ms: number; again: number }, [number, string, string, string, string]>(
      `SELECT a.day, COUNT(*) AS cards,
              COALESCE(SUM(MIN(COALESCE(a.duration_ms, 0), ?1)), 0) AS ms,
              SUM(a.rating = 1) AS again
         FROM scriptorium_answers a
         JOIN scriptorium_cards c ON c.id = a.card_id
        WHERE a.user_id = ?2 AND a.undone_at IS NULL AND a.answered_at >= ?3
          AND a.day >= ?4 AND a.day <= ?5 AND ${OWN_ANSWER_SQL}
        GROUP BY a.day`,
    )
    .all(ANSWER_CAP_MS, girl, switched, days[0]!, days.at(-1)!);
  const byDay = new Map(rows.map((r) => [r.day, r]));
  return days.map((day) => {
    const r = byDay.get(day);
    const cards = r?.cards ?? 0;
    const ms = r?.ms ?? 0;
    const again = r?.again ?? 0;
    return { day, cards, ms, minutes: Math.round(ms / 6000) / 10, again, again_share: cards === 0 ? null : again / cards };
  });
}

function familyPayload(db: DB, viewer: string, clock: SchedClock) {
  const today = todayOf(clock);
  // guests: filtered by helper: the parents' page roster of girls, each name through maskGuest below
  const girls = db
    .query<{ id: string; name: string; role: string }, []>(
      `SELECT id, name, role FROM users WHERE role IN ('member', 'admin') AND disabled_at IS NULL ORDER BY sort, name`,
    )
    .all()
    .filter(takesPart(db));
  return {
    days: Array.from({ length: FAMILY_DAYS }, (_, i) => shiftDay(today, i - (FAMILY_DAYS - 1))),
    girls: girls
      .map((girl) => ({ girl, decks: decksFor(db, girl.id), days: familyDays(db, girl.id, today) }))
      .filter(({ decks, days }) => decks.length > 0 || days.some((d) => d.cards > 0))
      .map(({ girl, decks, days }) => ({
        id: girl.id,
        name: maskGuest(db, { id: girl.id, name: girl.name }, viewer).name,
        days,
        // From her row to the control that sets her number on each deck (ISC-82).
        decks: decks.map((deck) => ({
          slug: deck.slug,
          name: deck.name,
          new_per_day: newLimitFor(db, deck.id, girl.id),
          own_new_per_day: getPersonLimit(db, deck.id, girl.id)?.new_per_day ?? null,
          limit: { method: 'PUT', path: `/api/m/scriptorium/study/decks/${encodeURIComponent(deck.slug)}/limits/${encodeURIComponent(girl.id)}` },
        })),
      })),
  };
}

/**
 * Everyone who studies a deck, each with her new-cards number on it and the path that sets it
 * (deck options' Daily Limits, P8b). Names go through the one name seam, as the parents' page's do.
 */
function deckPeople(db: DB, deck: DeckRow, viewer: string) {
  // guests: filtered by helper: a deck's members, each name through maskGuest and a hidden guest left out
  return db
    .query<{ id: string; name: string; role: string }, [string]>(
      `SELECT u.id, u.name, u.role FROM scriptorium_deck_members m JOIN users u ON u.id = m.user_id
        WHERE m.deck_id = ? AND u.disabled_at IS NULL ORDER BY u.sort, u.name`,
    )
    .all(deck.id)
    .map((p) => ({ ...p, seen: maskGuest(db, { id: p.id, name: p.name }, viewer) }))
    // A guest this parent may not see is left out whole: no id, no name, no path naming her.
    .filter((p) => p.seen.id !== '')
    .map((p) => ({
      id: p.id,
      name: p.seen.name,
      parent: p.role === 'admin',
      new_per_day: newLimitFor(db, deck.id, p.id),
      own_new_per_day: getPersonLimit(db, deck.id, p.id)?.new_per_day ?? null,
      limit: { method: 'PUT', path: `/api/m/scriptorium/study/decks/${encodeURIComponent(deck.slug)}/limits/${encodeURIComponent(p.id)}` },
    }));
}

// ── the routes ──────────────────────────────────────────────────────────────────

const RATINGS = new Set([1, 2, 3, 4]);
const ACTIONS = new Set<string>([...CARD_ACTIONS.map((a) => a.id), 'unsuspend']);

export const studyRoutes: Route[] = [
  {
    // The deck list: one row per deck the person studies, three numbers each (ISC-12, 13, 19).
    method: 'GET',
    path: '/study/decks',
    scope: 'scriptorium:read',
    handler: (ctx) => {
      dormant(ctx);
      return deckListPayload(ctx.db, ctx.actor, studyPerson(ctx), clockNow());
    },
  },
  {
    // Anki's Create Deck: a plain deck on Anki's stock options, studied by whoever made it.
    method: 'POST',
    path: '/study/decks',
    scope: 'scriptorium:write',
    handler: async (ctx) => {
      dormant(ctx);
      const b = await bodyOf(ctx);
      const name = text(b.name, 'a deck name').trim();
      if (hasLineBreak(name) || name.length > 80) throw badRequest('a deck name is one line of at most 80 characters');
      const { slug } = studyDeckIdentity(name);
      if (!slug) throw badRequest('a deck name needs a letter or a number');
      const person = actorPerson(ctx.actor);
      const at = new Date().toISOString();
      const deck = ctx.db.transaction(() => {
        if (getDeckBySlug(ctx.db, slug)) throw new HttpError(409, 'there is already a deck by that name', 'deck_exists');
        // Sort 0: the deck list orders by name among them, as Anki's deck list is alphabetical.
        const made = insertDeck(ctx.db, { name, kind: 'plain', sort: 0, createdBy: person, at });
        setDeckOptions(ctx.db, made.id, stockOptions(person, at));
        if (person) addDeckMember(ctx.db, made.id, person, person, at);
        audit(ctx.db, ctx.actor, 'scriptorium.study.deck.create', made.id, { name });
        return made;
      })();
      return { id: deck.id, slug: deck.slug, name: deck.name };
    },
  },
  {
    method: 'GET',
    path: '/study/decks/:slug/next',
    scope: 'scriptorium:read',
    handler: (ctx) => {
      dormant(ctx);
      const person = studyPerson(ctx);
      const deck = studyDeck(ctx.db, ctx.params.slug!);
      if (!studies(ctx.db, deck.id, person)) throw forbidden('she does not study that deck');
      return studyNext(ctx.db, ctx.actor, person, deck, clockNow());
    },
  },
  {
    method: 'POST',
    path: '/study/answer',
    scope: 'scriptorium:write',
    handler: async (ctx) => {
      dormant(ctx);
      const person = studyPerson(ctx);
      const b = await bodyOf(ctx);
      const cardId = text(b.card_id, 'card_id');
      if (typeof b.rating !== 'number' || !RATINGS.has(b.rating)) throw badRequest('a grade is 1, 2, 3 or 4');
      const duration = b.duration_ms === undefined || b.duration_ms === null ? null : b.duration_ms;
      if (duration !== null && (typeof duration !== 'number' || !Number.isInteger(duration) || duration < 0)) {
        throw badRequest('duration_ms is a whole number of milliseconds');
      }
      const clock = clockNow();
      const result = answer(ctx.db, {
        answerId: typeof b.answer_id === 'string' ? b.answer_id : '',
        owner: person,
        cardId,
        rating: b.rating as Rating,
        presser: presserOf(ctx.actor),
        clock,
        durationMs: duration,
      });
      if (!result.duplicate) {
        audit(ctx.db, ctx.actor, 'scriptorium.study.answer', cardId, { user: person, rating: b.rating, answer_id: result.answer.answer_id });
      }
      const deck = deckOfCard(ctx.db, cardId)!;
      return {
        duplicate: result.duplicate,
        label: result.label,
        finished_day: result.finishedDay !== null,
        next: studyNext(ctx.db, ctx.actor, person, deck, clock),
      };
    },
  },
  {
    method: 'POST',
    path: '/study/undo',
    scope: 'scriptorium:write',
    handler: (ctx) => {
      dormant(ctx);
      const person = studyPerson(ctx);
      const clock = clockNow();
      const undone = undoLast(ctx.db, person, clock, { changeSharedOptions: mayParent(ctx.db, ctx.actor) });
      if (!undone) return { undone: null, next: null };
      const cardId = undone.cardId;
      audit(ctx.db, ctx.actor, 'scriptorium.study.undo', cardId ?? (undone.kind === 'action' ? undone.action.deck_id : null), {
        user: person,
        kind: undone.kind === 'answer' ? 'answer' : undone.action.kind,
      });
      const deck = cardId ? deckOfCard(ctx.db, cardId) : null;
      return {
        undone: { kind: undone.kind === 'answer' ? 'answer' : undone.action.kind, card_id: cardId },
        next: deck && studies(ctx.db, deck.id, person) ? studyNext(ctx.db, ctx.actor, person, deck, clock, cardId) : null,
      };
    },
  },
  {
    // The More menu: Bury Card, Suspend Card, Reset Card, Set Due Date (ISC-28), and unsuspend.
    method: 'POST',
    path: '/study/cards/:id/act',
    scope: 'scriptorium:write',
    handler: async (ctx) => {
      dormant(ctx);
      const person = studyPerson(ctx);
      const b = await bodyOf(ctx);
      if (typeof b.action !== 'string' || !ACTIONS.has(b.action)) throw badRequest('no such card action');
      const clock = clockNow();
      const cardId = ctx.params.id!;
      const result = cardAction(ctx.db, {
        owner: person,
        cardId,
        action: b.action as CardActionId | 'unsuspend',
        days: b.days === undefined ? undefined : (b.days as number),
        presser: presserOf(ctx.actor),
        clock,
      });
      audit(ctx.db, ctx.actor, 'scriptorium.study.card', cardId, { user: person, action: b.action });
      const deck = deckOfCard(ctx.db, cardId)!;
      return { action: result.action.kind, next: studyNext(ctx.db, ctx.actor, person, deck, clock) };
    },
  },
  {
    // A deck's options live on the deck (ISC-40); anyone may read them, a parent changes them.
    method: 'GET',
    path: '/study/decks/:slug/options',
    scope: 'scriptorium:read',
    handler: (ctx) => {
      dormant(ctx);
      const person = studyPerson(ctx);
      const deck = studyDeck(ctx.db, ctx.params.slug!);
      const options = getDeckOptions(ctx.db, deck.id) ?? stockOptions(null, deck.created_at);
      const parent = mayParent(ctx.db, ctx.actor);
      return {
        deck: { id: deck.id, slug: deck.slug, name: deck.name },
        options: optionsPayload(options),
        user: person,
        // The Burrow's per-person number (ISC-44): hers if a parent set one, else the deck's.
        new_per_day_for_user: newLimitFor(ctx.db, deck.id, person),
        own_new_per_day: getPersonLimit(ctx.db, deck.id, person)?.new_per_day ?? null,
        may_change: parent,
        // Daily Limits lists everyone who studies the deck with her own number, for a parent only.
        people: parent ? deckPeople(ctx.db, deck, keeperPerson(ctx.db, ctx.actor)) : [],
      };
    },
  },
  {
    method: 'PATCH',
    path: '/study/decks/:slug/options',
    scope: 'scriptorium:write',
    admin: true,
    handler: async (ctx) => {
      dormant(ctx);
      const parent = keeperPerson(ctx.db, ctx.actor);
      const deck = studyDeck(ctx.db, ctx.params.slug!);
      const b = await bodyOf(ctx);
      const change: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(b)) {
        const mapped = OPTION_KEYS[key];
        if (!mapped) throw badRequest(`deck options: no option ${key}`);
        change[mapped] = value;
      }
      if (Object.keys(change).length === 0) throw badRequest('deck options: nothing to change');
      const result = changeDeckOptions(ctx.db, {
        deckId: deck.id,
        change: change as OptionsChange,
        person: parent,
        presser: presserOf(ctx.actor),
        clock: clockNow(),
      });
      audit(ctx.db, ctx.actor, 'scriptorium.study.options', deck.id, { changed: (result.action.detail as { changed: string[] }).changed });
      return { deck: { id: deck.id, slug: deck.slug, name: deck.name }, options: optionsPayload(result.options) };
    },
  },
  {
    // A parent sets one person's new-cards number on one deck (ISC-44); null gives her the deck's again.
    method: 'PUT',
    path: '/study/decks/:slug/limits/:user',
    scope: 'scriptorium:write',
    admin: true,
    handler: async (ctx) => {
      dormant(ctx);
      const parent = keeperPerson(ctx.db, ctx.actor);
      const deck = studyDeck(ctx.db, ctx.params.slug!);
      const person = existingPerson(ctx.db, ctx.params.user!);
      const b = await bodyOf(ctx);
      const value = b.new_per_day;
      if (value !== null && (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 9999)) {
        throw badRequest('new_per_day is a whole number from 0 to 9999, or null for the deck\'s number');
      }
      const clock = clockNow();
      const at = new Date(clock.now).toISOString();
      const presser = presserOf(ctx.actor);
      ctx.db.transaction(() => {
        const before = getPersonLimit(ctx.db, deck.id, person)?.new_per_day ?? null;
        if (value === null) clearPersonLimit(ctx.db, deck.id, person);
        else setPersonLimit(ctx.db, { deckId: deck.id, userId: person, newPerDay: value, setBy: parent, at });
        insertAction(ctx.db, {
          userId: person,
          cardId: null,
          deckId: deck.id,
          kind: 'limit',
          byUser: presser.byUser,
          byActor: presser.byActor,
          day: todayOf(clock),
          at,
          detail: { before, after: value },
        });
        audit(ctx.db, ctx.actor, 'scriptorium.study.limit', deck.id, { user: person, new_per_day: value });
      })();
      return {
        deck: { id: deck.id, slug: deck.slug, name: deck.name },
        user: person,
        own_new_per_day: value,
        new_per_day_for_user: newLimitFor(ctx.db, deck.id, person),
      };
    },
  },
  {
    // Start or stop studying a deck (Browse, ISC-17). Stopping keeps every schedule row.
    method: 'POST',
    path: '/study/decks/:slug/members',
    scope: 'scriptorium:write',
    handler: async (ctx) => {
      dormant(ctx);
      const person = studyPerson(ctx);
      const deck = studyDeck(ctx.db, ctx.params.slug!);
      const b = await bodyOf(ctx);
      if (typeof b.studying !== 'boolean') throw badRequest('studying is true or false');
      const studying = b.studying;
      const clock = clockNow();
      const at = new Date(clock.now).toISOString();
      const presser = presserOf(ctx.actor);
      ctx.db.transaction(() => {
        const was = studies(ctx.db, deck.id, person);
        if (was !== studying) {
          if (studying) addDeckMember(ctx.db, deck.id, person, presser.byUser, at);
          else removeDeckMember(ctx.db, deck.id, person);
          insertAction(ctx.db, {
            userId: person,
            cardId: null,
            deckId: deck.id,
            kind: studying ? 'deck_start' : 'deck_stop',
            byUser: presser.byUser,
            byActor: presser.byActor,
            day: todayOf(clock),
            at,
            detail: null,
          });
        }
        audit(ctx.db, ctx.actor, 'scriptorium.study.deck.member', deck.id, { user: person, studying });
      })();
      return { studying, list: deckListPayload(ctx.db, ctx.actor, person, clock) };
    },
  },
  {
    // Browse: every deck in the house, and whether this person studies it (ISC-17).
    method: 'GET',
    path: '/study/browse',
    scope: 'scriptorium:read',
    handler: (ctx) => {
      dormant(ctx);
      const person = studyPerson(ctx);
      const parent = mayParent(ctx.db, ctx.actor);
      const editor = mayEditCards(ctx.actor, ctx.db);
      const decks = ctx.db
        .query<DeckRow & { notes: number; cards: number; members: number; studying: number }, [string]>(
          `SELECT d.*,
                  (SELECT COUNT(*) FROM scriptorium_notes n LEFT JOIN scriptorium_verses v ON v.id = n.verse_id
                    WHERE n.deck_id = d.id AND (n.verse_id IS NULL OR v.status = 'live')) AS notes,
                  (SELECT COUNT(*) FROM scriptorium_cards c JOIN scriptorium_notes n ON n.id = c.note_id
                     LEFT JOIN scriptorium_verses v ON v.id = n.verse_id
                    WHERE n.deck_id = d.id AND c.empty = 0 AND (n.verse_id IS NULL OR v.status = 'live')) AS cards,
                  (SELECT COUNT(*) FROM scriptorium_deck_members m WHERE m.deck_id = d.id) AS members,
                  EXISTS (SELECT 1 FROM scriptorium_deck_members m WHERE m.deck_id = d.id AND m.user_id = ?1) AS studying
             FROM scriptorium_decks d ORDER BY d.sort, d.name, d.id`,
        )
        .all(person);
      return {
        user: person,
        decks: decks.map((d) => ({
          id: d.id,
          slug: d.slug,
          name: d.name,
          kind: d.kind,
          notes: d.notes,
          cards: d.cards,
          members: d.members,
          studying: d.studying === 1,
          may_edit_cards: editor,
          may_change_options: parent,
        })),
        may_create_decks: mayCreateDecks(ctx.actor),
        // Anki's Add offers its three stock note types (ISC-64).
        note_types: NOTE_TYPES,
      };
    },
  },
  {
    // The parents' page (ISC-79, 80, 81, 82, 95, 116).
    method: 'GET',
    path: '/study/family',
    scope: 'scriptorium:read',
    admin: true,
    handler: (ctx) => {
      dormant(ctx);
      const parent = keeperPerson(ctx.db, ctx.actor);
      return familyPayload(ctx.db, parent, clockNow());
    },
  },
  {
    // The agent lane's and the Today line's one number: the sum of the deck list's numbers (ISC-9).
    method: 'GET',
    path: '/study/status',
    scope: 'scriptorium:read',
    handler: (ctx) => {
      dormant(ctx);
      const person = studyPerson(ctx);
      const decks = deckListFor(ctx.db, ctx.actor, person, clockNow());
      const counts = decks.reduce(
        (sum, d) => ({ new: sum.new + d.counts.new, learn: sum.learn + d.counts.learn, due: sum.due + d.counts.due }),
        { new: 0, learn: 0, due: 0 },
      );
      return {
        user: person,
        counts,
        total: counts.new + counts.learn + counts.due,
        decks: decks.map((d) => ({ slug: d.slug, name: d.name, counts: d.counts })),
      };
    },
  },
  {
    // Add a verse, step one: the proposed pile for a pasted reference and text (ISC-55). It writes no
    // card; with `paint` a parent also gets a painted picture for the whole-verse card (ISC-61).
    method: 'POST',
    path: '/study/piles/build',
    scope: 'scriptorium:write',
    handler: async (ctx) => {
      dormant(ctx);
      const b = await bodyOf(ctx);
      const reference = text(b.reference, 'a reference').trim();
      const verse = text(b.text, 'the verse');
      if (reference.length > 120 || hasLineBreak(reference)) throw badRequest('a reference is one line of at most 120 characters');
      if (verse.length > 20_000) throw badRequest('a verse is at most 20000 characters');
      let built;
      let edited: Pile | null = null;
      try {
        built = buildPile(reference, verse);
        // The editor's own pile, to show its cards as Save will write them (ISC-59).
        if (b.pile !== undefined) edited = readPile(b.pile, built.text);
      } catch (e) {
        if (e instanceof PileError) throw badRequest(e.message);
        throw e;
      }
      const picture = b.paint === true ? await paintPicture(ctx, built.reference, built.text, b.replaces) : { status: 'not_asked' as const, media_id: null };
      const pile: Pile = (edited ?? built.pile).map((item) =>
        item.pile === 'whole' && (picture.status === 'ok' || edited === null) ? { ...item, picture: picture.media_id } : item,
      );
      audit(ctx.db, ctx.actor, 'scriptorium.study.pile.build', null, { reference: built.reference, notes: pile.length, picture: picture.status });
      return {
        reference: built.reference,
        text: built.text,
        words: built.words,
        pile,
        faces: pileFaces(built.reference, built.text, pile),
        picture: { ...picture, choices: PICTURE_CHOICES },
      };
    },
  },
  {
    // Add a verse, step two: Save writes exactly the pile the editor shows (ISC-58, 59, 60).
    method: 'POST',
    path: '/study/decks/:slug/verses',
    scope: 'scriptorium:write',
    handler: async (ctx) => {
      dormant(ctx);
      const deck = studyDeck(ctx.db, ctx.params.slug!);
      const b = await bodyOf(ctx);
      const saved = saveVerse(ctx.db, {
        deck,
        reference: text(b.reference, 'a reference'),
        text: text(b.text, 'the verse'),
        pile: b.pile,
        person: actorPerson(ctx.actor),
        presser: presserOf(ctx.actor).byUser,
        parent: mayParent(ctx.db, ctx.actor),
        at: new Date().toISOString(),
      });
      const notes = saved.notes.map((n) => notePayload(ctx.db, n));
      audit(ctx.db, ctx.actor, 'scriptorium.study.verse.add', saved.verse.id, {
        deck: deck.id,
        reference: saved.verse.reference,
        notes: notes.length,
        cards: notes.reduce((sum, n) => sum + n.cards.length, 0),
        waited: saved.waited,
      });
      // Then its meaning questions, as drafts waiting for a parent (ISC-65). The verse is saved
      // whatever the writer does; a parent may ask again from the verse.
      const meaning = await draftMeaning(ctx.db, ctx.actor, saved.verse.id, new Date().toISOString());
      return { verse: versePayload(saved.verse), notes, meaning: meaningReply(ctx.db, meaning) };
    },
  },
  {
    // Draft again: a parent asks the writer for a verse's meaning questions when none is waiting.
    method: 'POST',
    path: '/study/verses/:id/meaning',
    scope: 'scriptorium:write',
    admin: true,
    handler: async (ctx) => {
      dormant(ctx);
      parentBehind(ctx);
      const verse = getVerse(ctx.db, ctx.params.id!);
      if (!verse) throw notFound('no such verse');
      if (waitingOn(ctx.db, verse.id) > 0) {
        throw new HttpError(409, `${verse.reference} already has meaning questions waiting for a parent`, 'drafts_waiting');
      }
      const meaning = await draftMeaning(ctx.db, ctx.actor, verse.id, new Date().toISOString(), { onlyIfNoneWaiting: true });
      audit(ctx.db, ctx.actor, 'scriptorium.study.meaning.draft', verse.id, { status: meaning.status, drafts: meaning.drafts.length });
      return { verse: versePayload(verse), meaning: meaningReply(ctx.db, meaning) };
    },
  },
  {
    // Waiting for a parent: every meaning draft in a deck no parent has approved or deleted (ISC-66, 67).
    method: 'GET',
    path: '/study/decks/:slug/meaning',
    scope: 'scriptorium:read',
    admin: true,
    handler: (ctx) => {
      dormant(ctx);
      parentBehind(ctx);
      const deck = studyDeck(ctx.db, ctx.params.slug!);
      return { deck: { id: deck.id, slug: deck.slug, name: deck.name }, drafts: waitingDrafts(ctx.db, deck.id).map((d) => draftPayload(ctx.db, d)) };
    },
  },
  {
    // A parent rewrites a draft's question or answer before approving it (ISC-67).
    method: 'PATCH',
    path: '/study/meaning/:id',
    scope: 'scriptorium:write',
    admin: true,
    handler: async (ctx) => {
      dormant(ctx);
      const parent = parentBehind(ctx);
      const b = await bodyOf(ctx);
      const extra = Object.keys(b).filter((k) => k !== 'question' && k !== 'answer');
      if (extra.length) throw badRequest(`a meaning draft has no field ${extra.join(', ')}`);
      const draft = editDraft(ctx.db, { draftId: ctx.params.id!, question: b.question, answer: b.answer, parent });
      audit(ctx.db, ctx.actor, 'scriptorium.study.meaning.edit', draft.id, { verse: draft.verse_id, question: b.question !== undefined, answer: b.answer !== undefined });
      return draftPayload(ctx.db, draft);
    },
  },
  {
    // A parent deletes a draft (ISC-67); the row stays, marked deleted.
    method: 'DELETE',
    path: '/study/meaning/:id',
    scope: 'scriptorium:write',
    admin: true,
    handler: (ctx) => {
      dormant(ctx);
      const parent = parentBehind(ctx);
      const draft = deleteDraft(ctx.db, { draftId: ctx.params.id!, parent });
      audit(ctx.db, ctx.actor, 'scriptorium.study.meaning.delete', draft.id, { verse: draft.verse_id });
      return draftPayload(ctx.db, draft);
    },
  },
  {
    // A parent approves a draft (ISC-66, 68): the meaning card at the end of its verse's pile.
    method: 'POST',
    path: '/study/meaning/:id/approve',
    scope: 'scriptorium:write',
    admin: true,
    handler: (ctx) => {
      dormant(ctx);
      const parent = parentBehind(ctx);
      const clock = clockNow();
      const approved = approveDraft(ctx.db, {
        draftId: ctx.params.id!,
        parent,
        presser: presserOf(ctx.actor),
        day: todayOf(clock),
        at: new Date(clock.now).toISOString(),
      });
      audit(ctx.db, ctx.actor, 'scriptorium.study.meaning.approve', approved.draft.id, {
        verse: approved.verse.id,
        note: approved.note.id,
        approved_by: parent,
      });
      return { draft: draftPayload(ctx.db, approved.draft), note: notePayload(ctx.db, approved.note) };
    },
  },
  {
    // Verse order: a deck's verses in the order every person's new cards come in (ISC-69, ISC-70).
    method: 'GET',
    path: '/study/decks/:slug/order',
    scope: 'scriptorium:read',
    handler: (ctx) => {
      dormant(ctx);
      const deck = studyDeck(ctx.db, ctx.params.slug!);
      return {
        deck: { id: deck.id, slug: deck.slug, name: deck.name },
        verses: verseOrder(ctx.db, deck.id),
        may_change: mayParent(ctx.db, ctx.actor),
      };
    },
  },
  {
    // A parent moves one verse to any place (ISC-69). Its place is rewritten; no card or schedule is.
    method: 'PATCH',
    path: '/study/decks/:slug/order',
    scope: 'scriptorium:write',
    admin: true,
    handler: async (ctx) => {
      dormant(ctx);
      const parent = parentBehind(ctx);
      const deck = studyDeck(ctx.db, ctx.params.slug!);
      const b = await bodyOf(ctx);
      const clock = clockNow();
      const moved = moveVerse(ctx.db, {
        deck,
        verseId: b.verse_id,
        to: b.to,
        parent,
        presser: presserOf(ctx.actor),
        day: todayOf(clock),
        at: new Date(clock.now).toISOString(),
      });
      audit(ctx.db, ctx.actor, 'scriptorium.study.order', deck.id, { verse: b.verse_id, from: moved.from, to: moved.to, moved: moved.moved });
      return { deck: { id: deck.id, slug: deck.slug, name: deck.name }, ...moved };
    },
  },
  {
    // Anki's Add: one card of a stock type into a plain deck (ISC-64). Anyone may add.
    method: 'POST',
    path: '/study/decks/:slug/notes',
    scope: 'scriptorium:write',
    handler: async (ctx) => {
      dormant(ctx);
      const deck = studyDeck(ctx.db, ctx.params.slug!);
      const b = await bodyOf(ctx);
      const note = addNote(ctx.db, { deck, kind: b.kind, fields: b.fields, person: actorPerson(ctx.actor), at: new Date().toISOString() });
      const payload = notePayload(ctx.db, note);
      audit(ctx.db, ctx.actor, 'scriptorium.study.note.add', note.id, { deck: deck.id, kind: note.kind, cards: payload.cards.length });
      return payload;
    },
  },
  {
    // Edit: Alex's alone (ISC-96). Removing a cloze number empties its card and keeps every schedule (ISC-121).
    method: 'PATCH',
    path: '/study/notes/:id',
    scope: 'scriptorium:write',
    handler: async (ctx) => {
      dormant(ctx);
      if (!mayEditCards(ctx.actor, ctx.db)) throw forbidden('only an admin edits a shared card');
      const b = await bodyOf(ctx);
      const note = editNote(ctx.db, { noteId: ctx.params.id!, fields: b.fields, person: actorPerson(ctx.actor), at: new Date().toISOString() });
      const payload = notePayload(ctx.db, note);
      audit(ctx.db, ctx.actor, 'scriptorium.study.note.edit', note.id, {
        cards: payload.cards.length,
        empty: payload.cards.filter((c) => c.empty).length,
      });
      return payload;
    },
  },
  {
    // Delete: Alex's alone (ISC-96). Only that note's cards and their schedules go.
    method: 'DELETE',
    path: '/study/notes/:id',
    scope: 'scriptorium:write',
    handler: (ctx) => {
      dormant(ctx);
      if (!mayEditCards(ctx.actor, ctx.db)) throw forbidden('only an admin deletes a shared card');
      const gone = deleteNote(ctx.db, ctx.params.id!);
      audit(ctx.db, ctx.actor, 'scriptorium.study.note.delete', gone.note.id, { deck: gone.note.deck_id, cards: gone.cards.length });
      return { deleted: gone.note.id, cards: gone.cards };
    },
  },
];

// ── the whole-verse picture ─────────────────────────────────────────────────────

/** What the editor offers for the painted picture (ISC-61): keep it, paint another, or go without. */
export const PICTURE_CHOICES = ['accept', 'repaint', 'remove'] as const;

/** The name a Remembrall painting is stored under, so a repaint forgets only its own. */
const PAINTING_NAME = 'remembrall-verse.png';

type PictureStatus = 'ok' | 'not_asked' | 'parents_only' | 'cap' | 'unavailable' | 'failed' | 'declined';

/**
 * One painting through the house's painter and its daily cap (`requestImage`, `ai_settings`), stored
 * as a picture. Parents only, as the old illustrator is: a painting is a paid call. A repaint names
 * the picture it replaces, which is forgotten if nothing uses it.
 */
async function paintPicture(ctx: Ctx, reference: string, verse: string, replaces: unknown): Promise<{ status: PictureStatus; media_id: string | null }> {
  if (!mayParent(ctx.db, ctx.actor)) return { status: 'parents_only', media_id: null };
  const outcome = await requestImage(ctx.db, ctx.actor, { model: 'nano-banana-2', prompt: `the scene of ${reference}: ${verse}` });
  if (outcome.kind !== 'ok') {
    return { status: outcome.kind === 'failed' && outcome.reason === 'cap' ? 'cap' : outcome.kind, media_id: null };
  }
  const file = new File([Uint8Array.from(outcome.bytes)], PAINTING_NAME, { type: outcome.mimeType });
  const stored = await storeMedia(ctx.db, file, actorPerson(ctx.actor));
  if (typeof replaces === 'string' && /^[0-9a-f]{64}$/.test(replaces) && replaces !== stored.id) {
    // Only a painting of this one's own, from this door; any other picture is someone else's to keep.
    const old = ctx.db
      .query<{ uploaded_by: string | null; original: string | null }, [string]>('SELECT uploaded_by, original FROM media WHERE id = ?')
      .get(replaces);
    if (old && old.original === PAINTING_NAME && old.uploaded_by === actorPerson(ctx.actor)) discardUnreferencedMediaRow(ctx.db, replaces);
  }
  return { status: 'ok', media_id: stored.id };
}
