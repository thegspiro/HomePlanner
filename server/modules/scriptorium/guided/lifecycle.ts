import type { DB } from '../../../db.ts';
import { usesOldScheduler } from '../anki-state.ts';
import { buildPassagePlan } from '../../../../shared/guided-passage.ts';
import { createPractice, definePassage, passageStage, type PassageProgress, type PracticeState, type Task } from './rules.ts';
import { loadGuided } from './store.ts';

// saveNote also runs during rehearsals of schemas older than guided learning.
function installed(db: DB): boolean {
  return !!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'guided_passages'").get();
}

/** Capture before saveNote changes the legacy ladder that supplies sparse stages. */
export function guidedBeforeEdit(db: DB, noteId: string): Map<string, PassageProgress> {
  if (!installed(db)) return new Map();
  const people = db.query<{ user_id: string }, [string]>(
    `SELECT vs.user_id FROM verse_state vs JOIN scheduler_prefs sp ON sp.user_id = vs.user_id
      WHERE vs.note_id = ? AND sp.guided_activated_at IS NOT NULL`,
  ).all(noteId);
  return new Map(people.filter(person => usesOldScheduler(db, person.user_id)).flatMap(person => {
    const progress = loadGuided(db, person.user_id, new Date()).state.passages[noteId];
    return progress ? [[person.user_id, progress] as const] : [];
  }));
}

/** Match unchanged words across edits with linear-space LCS. Prefix/suffix
 * anchors disambiguate a local edit to one of several identical spans. */
function unchangedWords(before: string[], after: string[]): Map<number, number> {
  const pairs = new Map<number, number>();
  const lengths = (a0: number, a1: number, b0: number, b1: number, reverse: boolean) => {
    const row = new Uint32Array(b1 - b0 + 1);
    for (let i = 0; i < a1 - a0; i++) {
      let diagonal = 0;
      for (let j = 1; j < row.length; j++) {
        const prior = row[j];
        row[j] = before[reverse ? a1 - i - 1 : a0 + i] === after[reverse ? b1 - j : b0 + j - 1]
          ? diagonal + 1 : Math.max(row[j], row[j - 1]);
        diagonal = prior;
      }
    }
    return row;
  };
  const align = (a0: number, a1: number, b0: number, b1: number): void => {
    while (a0 < a1 && b0 < b1 && before[a0] === after[b0]) pairs.set(a0++, b0++);
    while (a0 < a1 && b0 < b1 && before[a1 - 1] === after[b1 - 1]) pairs.set(--a1, --b1);
    if (a0 === a1 || b0 === b1) return;
    if (a1 - a0 === 1) {
      for (let j = b0; j < b1; j++) if (before[a0] === after[j]) { pairs.set(a0, j); break; }
      return;
    }
    const mid = Math.floor((a0 + a1) / 2);
    const left = lengths(a0, mid, b0, b1, false);
    const right = lengths(mid, a1, b0, b1, true);
    let split = 0;
    for (let j = 1; j <= b1 - b0; j++) {
      if (left[j] + right[b1 - b0 - j] > left[split] + right[b1 - b0 - split]) split = j;
    }
    align(a0, mid, b0, b0 + split);
    align(mid, a1, b0 + split, b1);
  };
  align(0, before.length, 0, after.length);
  return pairs;
}

/** Invalidate questions and before-images that could resurrect a reset note. */
export function invalidateGuidedTask(db: DB, noteId: string, user?: string): void {
  if (!installed(db)) return;
  const sessions = db.query<{ user_id: string; current_json: string }, [string | null]>(
    'SELECT user_id, current_json FROM guided_sessions WHERE current_json IS NOT NULL AND (?1 IS NULL OR user_id = ?1)',
  ).all(user ?? null);
  for (const session of sessions) {
    if (!usesOldScheduler(db, session.user_id)) continue;
    const task = JSON.parse(session.current_json) as Task;
    if (task.passageId === noteId || task.navigation.passages[noteId]) {
      db.query('UPDATE guided_sessions SET current_json = NULL, revision = revision + 1 WHERE user_id = ?')
        .run(session.user_id);
    }
  }
}

function recordBoundary(db: DB, user: string, noteId: string, forget: boolean): void {
  const through = db.query<{ id: number }, [string]>(
    'SELECT COALESCE(MAX(id), 0) AS id FROM guided_events WHERE user_id = ?',
  ).get(user)!.id;
  const column = forget ? 'through_event_id' : 'content_through_event_id';
  db.query(
    `INSERT INTO guided_barriers (user_id, note_id, ${column}) VALUES (?, ?, ?)
     ON CONFLICT(user_id, note_id) DO UPDATE SET ${column} = excluded.${column}`,
  ).run(user, noteId, through);
}

function resetProgress(db: DB, user: string, noteId: string, text: string): void {
  const def = definePassage({ id: noteId, text });
  const progress = createPractice([def]).passages[noteId];
  db.query(
    `INSERT INTO guided_passages (user_id, note_id, word_sequence, progress_json) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, note_id) DO UPDATE SET word_sequence = excluded.word_sequence, progress_json = excluded.progress_json`,
  ).run(user, noteId, def.plan.wordSequence, JSON.stringify(progress));
}

/** Also applies while mode is off: turning it back on must not revive progress. */
export function forgetGuidedPassage(db: DB, user: string, noteId: string, text: string): void {
  if (!installed(db) || !usesOldScheduler(db, user)) return;
  const activated = db.query('SELECT 1 FROM scheduler_prefs WHERE user_id = ? AND guided_activated_at IS NOT NULL').get(user);
  if (!activated) return;
  recordBoundary(db, user, noteId, true);
  resetProgress(db, user, noteId, text);
  invalidateGuidedTask(db, noteId, user);
}

/** Called inside the note edit transaction; events and day budgets stay intact. */
export function editGuidedPassage(
  db: DB, noteId: string, before: string, after: string, previous: Map<string, PassageProgress>,
): void {
  if (!installed(db) || before === after) return;
  const plan = buildPassagePlan(after);
  const prior = buildPassagePlan(before);
  const changedWords = prior.wordSequence !== plan.wordSequence;
  const priorTargets = new Map(prior.targets.map(target => [target.key, target]));
  const changedTargets = plan.targets.length !== priorTargets.size || plan.targets.some(target => {
    const old = priorTargets.get(target.key);
    return !old || old.kind !== target.kind || old.start !== target.start || old.end !== target.end;
  });
  const words = unchangedWords(prior.words, plan.words);
  const retained = new Map(prior.targets.flatMap(target => {
    const start = words.get(target.start);
    if (start === undefined) return [];
    const length = target.end - target.start;
    if (!Array.from({ length }, (_, i) => words.get(target.start + i) === start + i).every(Boolean)) return [];
    const next = plan.targets.find(next => next.kind === target.kind && next.start === start && next.end === start + length);
    return next ? [[target.key, next.key] as const] : [];
  }));
  for (const [user, progress] of previous) {
    if (!usesOldScheduler(db, user)) continue;
    if (changedWords || changedTargets) recordBoundary(db, user, noteId, false);
    const session = db.query<{ last_attempt_json: string | null }, [string]>(
      'SELECT last_attempt_json FROM guided_sessions WHERE user_id = ?',
    ).get(user);
    const last = session?.last_attempt_json ? JSON.parse(session.last_attempt_json) as PracticeState['lastAttempt'] : null;
    if (last?.passageId === noteId && last.targetKey !== null) {
      const key = retained.get(last.targetKey);
      if (key !== last.targetKey) {
        db.query('UPDATE guided_sessions SET last_attempt_json = ? WHERE user_id = ?')
          .run(key ? JSON.stringify({ ...last, targetKey: key }) : null, user);
      }
    }
    // Occurrence numbers can shift. Transfer evidence by unchanged span, never
    // by a key now owned by a different repetition of the same words.
    progress.targets = Object.fromEntries(Object.entries(progress.targets).flatMap(([oldKey, evidence]) => {
      const newKey = retained.get(oldKey);
      return newKey ? [[newKey, evidence]] : [];
    }));
    progress.stage = passageStage(progress, plan);
    const current = loadGuided(db, user, new Date()).state.passages[noteId];
    if (JSON.stringify(current) === JSON.stringify(progress) && !changedWords) continue;
    db.query(
      `INSERT INTO guided_passages (user_id, note_id, word_sequence, progress_json) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, note_id) DO UPDATE SET word_sequence = excluded.word_sequence, progress_json = excluded.progress_json`,
    ).run(user, noteId, plan.wordSequence, JSON.stringify(progress));
  }
  if (changedWords || changedTargets) invalidateGuidedTask(db, noteId);
}
