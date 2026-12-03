/**
 * Pure guided practice, one state per person. Millisecond timestamps and the
 * catalog are inputs. Nothing here reads a clock, database, or FSRS scheduler.
 *
 * Phase 2 owns transactions: persist state + event together; apply effect intents
 * through the existing legacy grader in that same transaction. Undo deltas hold
 * only touched progress, day totals and task/global counters, never the library.
 */
import { buildPassagePlan, type PassagePlan, type GuidedTarget } from '../../../../shared/guided-passage.ts';
import { dayKey } from '../day.ts';

export type Stage = 'new' | 'waiting' | 'read' | 'learning' | 'supported' | 'recall' | 'maintaining';
export type PassageDefinition = {
  id: string;
  deckId: string;
  plan: PassagePlan;
  startedBeforeActivation: boolean;
  /** Persistence distinguishes a later legacy read from placement eligibility. */
  hasRead?: boolean;
  atFinalRung: boolean;
  lastStudiedAt: number | null;
  /** The current authoritative FSRS due time, supplied anew by the caller. */
  dueAt: number | null;
  /** Previous non-suspended part of an ordered deck, even when unavailable today. */
  previousId?: string;
};
export function definePassage(
  input: { id: string; text: string } & Partial<Omit<PassageDefinition, 'id' | 'plan'>>,
): PassageDefinition {
  return {
    id: input.id,
    deckId: input.deckId ?? '',
    plan: buildPassagePlan(input.text),
    startedBeforeActivation: input.startedBeforeActivation ?? false,
    atFinalRung: input.atFinalRung ?? false,
    hasRead: input.hasRead,
    lastStudiedAt: input.lastStudiedAt ?? null,
    dueAt: input.dueAt ?? null,
    previousId: input.previousId,
  };
}
export type TargetProgress = {
  day: string | null;
  shows: number;
  totalShows: number;
  successes: number;
  misses: number;
  firstSuccessDay: string | null;
  cueDay: string | null;
  carryCue: boolean;
  restedAt: number | null;
  learnedAt: number | null;
  lastAttemptAt: number | null;
  lastAttemptOrdinal: number;
};
export type PassageProgress = {
  stage: Stage;
  placement: boolean;
  admittedAt: number | null;
  /** Sparse: an absent key is fresh. Only serving a target creates its entry. */
  targets: Partial<Record<string, TargetProgress>>;
  supportedAttemptAt: number | null;
  supportedSuccessAt: number | null;
  recallAttemptAt: number | null;
  lastAttemptOrdinal: number;
};
export type DayProgress = { spentMs: number; recallMs: number; newPassages: string[] };
type PassageUndo = {
  fields: Omit<PassageProgress, 'targets'>;
  /** Null restores absence rather than persisting a fabricated fresh row. */
  targets: Record<string, TargetProgress | null>;
};
type NavigationUndo = {
  passages: Record<string, PassageUndo>;
  days: Record<string, DayProgress | null>;
};
export type Answer = 'ready' | 'success' | 'miss' | 'help';
export type Task = {
  passageId: string;
  kind: 'read' | 'target' | 'supported' | 'recall';
  targetKey: string | null;
  servedAt: number;
  day: string;
  cue: boolean;
  firstOfDay: boolean;
  firstEver: boolean;
  phase: 'question' | 'answer' | 'feedback';
  showWords: boolean;
  outcome: Answer | null;
  /** Sparse rollback of unanswered serves since the last accepted answer. */
  navigation: NavigationUndo;
};
export type PracticeState = {
  version: 1;
  /** Monotonic task invalidation revision, including across undo. */
  revision: number;
  /** Identity of the most recent accepted answer, unaffected by serving/reveal. */
  lastAnswerRevision: number | null;
  allowanceMs: number;
  attemptOrdinal: number;
  lastAttempt: { passageId: string; targetKey: string | null } | null;
  passages: Record<string, PassageProgress>;
  days: Record<string, DayProgress>;
  current: Task | null;
};
export type AnswerUndo = {
  passageId: string;
  passage: PassageUndo;
  day: string;
  dayProgress: DayProgress | null;
  attemptOrdinal: number;
  lastAttempt: PracticeState['lastAttempt'];
  current: Task;
  lastAnswerRevision: number | null;
};
export type AnswerEvent = {
  before: AnswerUndo;
  afterRevision: number;
  answeredAt: number;
  outcome: Answer;
  spentMs: number;
  /** This is an intent, NEVER an FSRS write made by this module. */
  effect: { kind: 'read' | 'recall'; passageId: string; rating: 0 | 1 | 3 } | null;
};
export type Stop = { reason: 'nothing ready' | 'ten minutes done'; unservedDueRecalls: number };
const EIGHT_HOURS = 8 * 60 * 60 * 1000;
const familyDay = (now: number) => {
  if (!Number.isFinite(now)) throw new Error('invalid time');
  return dayKey(new Date(now));
};
const emptyDay = (): DayProgress => ({ spentMs: 0, recallMs: 0, newPassages: [] });
const daily = (s: PracticeState, day: string) => s.days[day] ?? emptyDay();
const laterDay = (now: number, then: number) => familyDay(now) > familyDay(then);
const rested = (now: number, then: number) => laterDay(now, then) && now - then >= EIGHT_HOURS;
const unfinished = new Set<Stage>(['read', 'learning', 'supported', 'recall']);
function occupiedSlots(s: PracticeState, defs: readonly PassageDefinition[]): number {
  return defs.filter(def => unfinished.has(passageStage(s.passages[def.id], def.plan))).length;
}
const freshTarget = (): TargetProgress => ({ day: null, shows: 0, totalShows: 0, successes: 0, misses: 0,
  firstSuccessDay: null, cueDay: null, carryCue: false, restedAt: null, learnedAt: null,
  lastAttemptAt: null, lastAttemptOrdinal: 0 });
const targetProgress = (p: PassageProgress, key: string): TargetProgress => p.targets[key] ?? freshTarget();

/** An edit can remove the last unlearned phrase without another target answer. */
export function passageStage(p: PassageProgress, plan: PassagePlan): Stage {
  if (p.stage !== 'learning') return p.stage;
  const phrases = plan.targets.filter(t => t.kind === 'phrase');
  return phrases.length && phrases.every(t => targetProgress(p, t.key).learnedAt !== null) ? 'supported' : p.stage;
}

/** Pure projection for reads; the next explicit save persists the promotion. */
export function promoteCompletedPassages(s: PracticeState, defs: readonly PassageDefinition[]): PracticeState {
  let next = s;
  for (const def of defs) {
    const p = s.passages[def.id];
    const stage = passageStage(p, def.plan);
    if (stage === p.stage) continue;
    if (next === s) next = { ...s, passages: { ...s.passages } };
    next.passages[def.id] = { ...p, stage };
  }
  return next;
}

function passageUndo(p: PassageProgress, key: string | null): PassageUndo {
  const { targets, ...fields } = p;
  return { fields: structuredClone(fields), targets: key === null ? {} : { [key]: structuredClone(targets[key] ?? null) } };
}
function restorePassage(p: PassageProgress, undo: PassageUndo): void {
  Object.assign(p, structuredClone(undo.fields));
  for (const [key, value] of Object.entries(undo.targets)) {
    if (value === null) delete p.targets[key];
    else p.targets[key] = structuredClone(value);
  }
}
function rememberServe(undo: NavigationUndo, s: PracticeState, id: string, key: string | null): void {
  const entry = undo.passages[id] ??= passageUndo(s.passages[id], null);
  if (key !== null && !Object.hasOwn(entry.targets, key)) entry.targets[key] = structuredClone(s.passages[id].targets[key] ?? null);
}
function restoreDay(s: PracticeState, day: string, before: DayProgress | null): void {
  if (before === null) delete s.days[day];
  else s.days[day] = structuredClone(before);
}

export function createPractice(defs: readonly PassageDefinition[], allowanceMs = 600000): PracticeState {
  if (!Number.isFinite(allowanceMs) || allowanceMs <= 0) throw new Error('invalid allowance');
  if (new Set(defs.map(d => d.id)).size !== defs.length) throw new Error('duplicate passage');
  return {
    version: 1,
    revision: 0,
    lastAnswerRevision: null,
    allowanceMs,
    attemptOrdinal: 0,
    lastAttempt: null,
    days: {},
    current: null,
    passages: Object.fromEntries(defs.map(d => [d.id, {
      stage: d.atFinalRung && (d.hasRead ?? d.startedBeforeActivation)
        ? 'maintaining'
        : (d.hasRead ?? d.startedBeforeActivation) ? 'waiting' : 'new',
      placement: d.startedBeforeActivation,
      admittedAt: null,
      targets: {},
      supportedAttemptAt: null,
      supportedSuccessAt: null,
      recallAttemptAt: null,
      lastAttemptOrdinal: 0,
    }])),
  };
}

/** The ordered-deck explanation and admission use this exact predicate. */
export function waitingForAdmission(s: PracticeState, def: PassageDefinition, now: number): {
  passageId: string;
  reason: 'supported' | 'tomorrow';
} | null {
  const p = s.passages[def.id];
  if (!['new', 'waiting'].includes(p.stage)) return null;
  if (def.previousId && !['supported', 'recall', 'maintaining'].includes(s.passages[def.previousId]?.stage)) {
    return { passageId: def.previousId, reason: 'supported' };
  }
  const first = daily(s, familyDay(now)).newPassages[0];
  if (p.stage === 'new' && first) return { passageId: first, reason: 'tomorrow' };
  return null;
}

function admissionError(s: PracticeState, def: PassageDefinition, defs: readonly PassageDefinition[], now: number): string | null {
  const p = s.passages[def.id];
  if (!p || !['new', 'waiting'].includes(p.stage)) return 'passage is not waiting for admission';
  if (!def.plan.words.length) return 'passage has no words';
  const day = daily(s, familyDay(now));
  if (day.spentMs >= s.allowanceMs) return 'allowance spent';
  // A read screen reserves a slot so multiple unread admissions cannot overfill
  // the unfinished count when they become learning passages.
  if (occupiedSlots(s, defs) >= 3) return 'three unfinished passages';
  if (p.stage === 'new' && day.newPassages.length >= 1) return 'one new passage per family day';
  if (waitingForAdmission(s, def, now)) return 'waiting for parts';
  return null;
}
export function admitPassage(
  s: PracticeState,
  defs: readonly PassageDefinition[],
  id: string,
  now: number,
  activeDefs: readonly PassageDefinition[] = defs,
): PracticeState {
  s = promoteCompletedPassages(s, activeDefs);
  const def = defs.find(d => d.id === id);
  if (!def) throw new Error('unknown passage');
  const error = admissionError(s, def, activeDefs, now);
  if (error) throw new Error(error);
  const next = structuredClone(s);
  const day = familyDay(now);
  next.days[day] ??= emptyDay();
  if (next.passages[id].stage === 'new') next.days[day].newPassages.push(id);
  next.passages[id].stage = 'read';
  next.passages[id].admittedAt = now;
  next.revision++;
  return next;
}

export function openTargets(s: PracticeState, def: PassageDefinition): GuidedTarget[] {
  const p = s.passages[def.id];
  if (passageStage(p, def.plan) !== 'learning') return [];
  const targets: GuidedTarget[] = [];
  for (const chunk of def.plan.chunks) {
    const chunkTargets = def.plan.targets.filter(t => t.chunk === chunk.index);
    const phrase = chunkTargets.find(t => t.kind === 'phrase')!;
    if (targetProgress(p, phrase.key).learnedAt !== null) continue;
    const next = chunkTargets.find(t => targetProgress(p, t.key).learnedAt === null);
    if (next) targets.push(next);
    if (targets.length === 3) break;
  }
  return targets;
}

function eligibleTarget(s: PracticeState, def: PassageDefinition, t: GuidedTarget, now: number): boolean {
  const p = targetProgress(s.passages[def.id], t.key);
  if (p.learnedAt !== null) return false;
  if (s.lastAttempt?.passageId === def.id && s.lastAttempt.targetKey === t.key) return false;
  if (p.lastAttemptAt !== null && laterDay(now, p.lastAttemptAt) && !rested(now, p.lastAttemptAt)) return false;
  return p.restedAt === null || (p.lastAttemptAt !== null && rested(now, p.lastAttemptAt));
}
function recallDue(s: PracticeState, d: PassageDefinition, now: number): boolean {
  const p = s.passages[d.id];
  if (p.stage === 'recall') return p.supportedSuccessAt !== null && rested(now, p.supportedSuccessAt);
  return p.stage === 'maintaining' && d.dueAt !== null && d.dueAt <= now &&
    (p.recallAttemptAt === null || rested(now, p.recallAttemptAt));
}
function supportedReady(p: PassageProgress, now: number): boolean {
  const recallSpaced = p.recallAttemptAt === null ||
    !laterDay(now, p.recallAttemptAt) || rested(now, p.recallAttemptAt);
  return p.stage === 'supported' &&
    (p.supportedAttemptAt === null || rested(now, p.supportedAttemptAt)) && recallSpaced;
}

/** Planner census shares serving's gates, without cloning a library per note. */
export function servablePassages(
  s: PracticeState,
  defs: readonly PassageDefinition[],
  now: number,
): string[] {
  s = promoteCompletedPassages(s, defs);
  if (daily(s, familyDay(now)).spentMs >= s.allowanceMs) return [];
  const open = defs.filter(d => {
    const p = s.passages[d.id];
    return recallDue(s, d, now) || p.stage === 'read' || supportedReady(p, now) ||
      openTargets(s, d).some(t => eligibleTarget(s, d, t, now));
  }).map(d => d.id);
  const free = Math.max(0, 3 - occupiedSlots(s, defs));
  let newOffered = false;
  const admissions = admissionCandidates(s, defs, defs, now).filter(def => {
    if (s.passages[def.id].stage !== 'new') return true;
    if (newOffered) return false;
    newOffered = true;
    return true;
  }).slice(0, free);
  return [...open, ...admissions.map(def => def.id)];
}
type Candidate = { def: PassageDefinition; kind: Task['kind']; target: GuidedTarget | null; ordinal: number };

function admissionCandidates(s: PracticeState, defs: readonly PassageDefinition[], activeDefs: readonly PassageDefinition[], now: number) {
  return defs.filter(d => admissionError(s, d, activeDefs, now) === null).sort((a, b) =>
    Number(s.passages[b.id].stage === 'waiting') - Number(s.passages[a.id].stage === 'waiting') ||
    (b.lastStudiedAt ?? 0) - (a.lastStudiedAt ?? 0));
}

/** Resume an unanswered/revealed task; after feedback, serve the next task. */
export function serveTask(
  s: PracticeState,
  defs: readonly PassageDefinition[],
  now: number,
  activeDefs: readonly PassageDefinition[] = defs,
): {
  state: PracticeState; task: Task | null; stop: Stop | null;
} {
  s = promoteCompletedPassages(s, activeDefs);
  const day = familyDay(now);
  const due = defs.filter(d => recallDue(s, d, now)).sort((a, b) =>
    (a.dueAt ?? s.passages[a.id].supportedSuccessAt ?? 0) - (b.dueAt ?? s.passages[b.id].supportedSuccessAt ?? 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const stop = (reason: Stop['reason']) => ({ state: s, task: null, stop: { reason, unservedDueRecalls: due.length } });
  if (daily(s, day).spentMs >= s.allowanceMs) return stop('ten minutes done');
  if (s.current && s.current.day === day && s.current.phase !== 'feedback') {
    return { state: s, task: s.current, stop: null };
  }
  const learning: Candidate[] = [];
  for (const def of defs) {
    const p = s.passages[def.id];
    if (p.stage === 'read') learning.push({ def, kind: 'read', target: null, ordinal: p.lastAttemptOrdinal });
    if (supportedReady(p, now)) {
      learning.push({ def, kind: 'supported', target: null, ordinal: p.lastAttemptOrdinal });
    }
    for (const target of openTargets(s, def)) {
      if (eligibleTarget(s, def, target, now)) learning.push({ def, kind: 'target', target, ordinal: targetProgress(p, target.key).lastAttemptOrdinal });
    }
  }
  learning.sort((a, b) => a.ordinal - b.ordinal); // Stable ties follow catalog/chunk order.
  const admit = admissionCandidates(s, defs, activeDefs, now)[0];
  const hasLearning = learning.length > 0 || !!admit;
  let next = structuredClone(s);
  // Retain only the first before-image of each touched entry if an unanswered
  // task expires and another is served. Never chain whole tasks or states.
  const navigation: NavigationUndo = s.current && s.current.phase !== 'feedback'
    ? structuredClone(s.current.navigation) : { passages: {}, days: {} };
  let candidate: Candidate;
  // Time is not predictable before an answer: 60% is a dispatch threshold, so
  // the last recall can cross it by at most the per-answer 90-second charge.
  // The unfinished cap governs admission, never due recall. A failed recall
  // can increase unfinished work beyond three; admission then waits.
  if (due.length && (daily(s, day).recallMs < s.allowanceMs * 0.6 || !hasLearning)) {
    candidate = { def: due[0], kind: 'recall', target: null, ordinal: 0 };
  } else if (learning.length) candidate = learning[0];
  else if (admit) {
    rememberServe(navigation, next, admit.id, null);
    if (!Object.hasOwn(navigation.days, day)) navigation.days[day] = structuredClone(next.days[day] ?? null);
    next = admitPassage(next, defs, admit.id, now, activeDefs);
    candidate = { def: admit, kind: 'read', target: null, ordinal: 0 };
  } else return stop('nothing ready');

  const task: Task = { passageId: candidate.def.id, kind: candidate.kind, targetKey: candidate.target?.key ?? null,
    servedAt: now, day, cue: candidate.kind === 'supported', firstOfDay: false, firstEver: false,
    phase: 'question', showWords: candidate.kind === 'read', outcome: null, navigation };
  if (candidate.target) {
    rememberServe(navigation, next, candidate.def.id, candidate.target.key);
    const t = next.passages[candidate.def.id].targets[candidate.target.key] ??= freshTarget();
    if (t.day !== day) { t.day = day; t.shows = 0; t.successes = 0; t.misses = 0; }
    task.firstOfDay = t.shows === 0;
    task.firstEver = t.totalShows === 0;
    task.cue = t.cueDay === day || t.carryCue;
    // A carried cue is for the first showing on the next practice day. A miss
    // today establishes cueDay, which keeps support for ALL remaining shows.
    t.carryCue = false;
    t.restedAt = null;
    t.shows++;
    t.totalShows++;
  }
  next.current = task;
  next.revision++;
  return { state: next, task, stop: null };
}

export function revealTask(s: PracticeState): PracticeState {
  if (!s.current || s.current.kind === 'read' || s.current.phase !== 'question') throw new Error('cannot reveal this task');
  const next = structuredClone(s);
  next.current!.phase = 'answer';
  next.current!.showWords = true;
  next.revision++;
  return next;
}

export function answerTask(s: PracticeState, defs: readonly PassageDefinition[], outcome: Answer, now: number): {
  state: PracticeState; event: AnswerEvent;
} {
  const task = s.current;
  const day = familyDay(now);
  if (!task || task.phase === 'feedback') throw new Error('no task to answer');
  if (now < task.servedAt) throw new Error('answer time precedes served time');
  if (day !== task.day) throw new Error('task belongs to a previous family day');
  if (task.kind === 'read' ? outcome !== 'ready' : outcome === 'ready') throw new Error('invalid answer for task');
  if (outcome === 'help' && task.phase !== 'question') throw new Error('help is before revealing');
  if ((outcome === 'success' || outcome === 'miss') && task.phase !== 'answer') throw new Error('reveal before answering');
  const def = defs.find(d => d.id === task.passageId);
  if (!def || (task.targetKey && !def.plan.targets.some(t => t.key === task.targetKey))) throw new Error('task passage changed');
  const before: AnswerUndo = {
    passageId: task.passageId, passage: passageUndo(s.passages[task.passageId], task.targetKey),
    day, dayProgress: structuredClone(s.days[day] ?? null), attemptOrdinal: s.attemptOrdinal,
    lastAttempt: structuredClone(s.lastAttempt), current: structuredClone(task), lastAnswerRevision: s.lastAnswerRevision,
  };
  const next = structuredClone(s);
  const p = next.passages[task.passageId];
  const spentMs = Math.min(90000, now - task.servedAt);
  next.days[day] ??= emptyDay();
  next.days[day].spentMs += spentMs;
  if (task.kind === 'recall') next.days[day].recallMs += spentMs;
  let effect: AnswerEvent['effect'] = null;
  if (task.kind === 'read') {
    p.stage = 'learning';
    if (!(def.hasRead ?? p.placement)) {
      effect = { kind: 'read', passageId: def.id, rating: 0 };
    }
  } else {
    next.attemptOrdinal++;
    next.lastAttempt = { passageId: def.id, targetKey: task.targetKey };
    p.lastAttemptOrdinal = next.attemptOrdinal;
    if (task.kind === 'target') {
      const t = p.targets[task.targetKey!]!;
      const earlierSuccess = t.firstSuccessDay !== null && t.firstSuccessDay < day;
      t.lastAttemptAt = now;
      t.lastAttemptOrdinal = next.attemptOrdinal;
      if (outcome === 'success') {
        t.successes++;
        if (!task.cue && ((task.firstOfDay && earlierSuccess) || (p.placement && task.firstEver))) t.learnedAt = now;
        t.firstSuccessDay ??= day;
      } else {
        t.misses++;
        t.cueDay = day;
      }
      if (t.learnedAt === null && (t.successes >= 2 || t.misses >= 2)) {
        t.restedAt = now;
        if (t.misses >= 2) t.carryCue = true;
      }
      p.stage = passageStage(p, def.plan);
    } else if (task.kind === 'supported') {
      p.supportedAttemptAt = now;
      if (outcome === 'success') { p.supportedSuccessAt = now; p.stage = 'recall'; }
    } else {
      p.recallAttemptAt = now;
      p.stage = outcome === 'success' ? 'maintaining' : 'supported';
      if (outcome !== 'success') p.supportedSuccessAt = null;
      effect = { kind: 'recall', passageId: def.id, rating: outcome === 'success' ? 3 : 1 };
    }
  }
  next.current!.phase = 'feedback';
  next.current!.showWords = true;
  next.current!.outcome = outcome;
  next.revision++;
  next.lastAnswerRevision = next.revision;
  return { state: next, event: { before, afterRevision: next.revision,
    answeredAt: now, outcome, spentMs, effect } };
}

/**
 * Serving/revealing another task does not make an answer non-undoable. Restore
 * touched domain state exactly, but advance the control revision to invalidate stale
 * tasks and prevent an old event from matching a replacement answer. Phase 2
 * must also arbitrate against the legacy log and keep both operations atomic.
 */
export function undoAnswer(s: PracticeState, event: AnswerEvent): PracticeState {
  if (s.lastAnswerRevision !== event.afterRevision) throw new Error('only the newest answer can be undone');
  const next = structuredClone(s);
  // Undo unanswered navigation first: it may have created a sparse target row
  // or admitted a passage after this answer. Its before-images are compact and
  // independent of the size of the person's library.
  if (next.current && next.current.phase !== 'feedback') {
    for (const [id, before] of Object.entries(next.current.navigation.passages)) restorePassage(next.passages[id], before);
    for (const [day, before] of Object.entries(next.current.navigation.days)) restoreDay(next, day, before);
  }
  const before = event.before;
  restorePassage(next.passages[before.passageId], before.passage);
  restoreDay(next, before.day, before.dayProgress);
  next.attemptOrdinal = before.attemptOrdinal;
  next.lastAttempt = structuredClone(before.lastAttempt);
  next.current = structuredClone(before.current);
  next.lastAnswerRevision = before.lastAnswerRevision;
  next.revision++;
  return next;
}
