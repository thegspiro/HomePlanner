import { api, GuidedConflictError, type GuidedAnswer, type GuidedTask, type GuidedView, type ReviewQueue } from './api.ts';
import { buildPassagePlan } from './guided-passage.ts';

export type GuidedAction = GuidedAnswer | 'reveal' | 'continue' | 'finish' | 'resume';
export type GuidedCommand = { action: GuidedAction; revision: number | null; key?: string };
export type GuidedResult = { view: GuidedView | null; changedElsewhere: boolean };

/** A fresh key per answer, retained verbatim if the caller retries that answer. */
export function guidedCommand(view: GuidedView, action: GuidedAction): GuidedCommand {
  return { action, revision: view.revision,
    // getRandomValues also works on the family's plain-HTTP LAN origin;
    // randomUUID is restricted to secure contexts (including localhost).
    ...(['ready', 'success', 'miss', 'help'].includes(action)
      ? { key: Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('') } : {}) };
}

export async function saveGuided(command: GuidedCommand, deckId?: string): Promise<GuidedResult> {
  try {
    const { action, revision } = command;
    const view = action === 'reveal' ? await api.guidedReveal(revision, deckId)
      : action === 'continue' ? await api.guidedContinue(revision, deckId)
      : action === 'finish' ? await api.guidedFinish()
      : action === 'resume' ? await api.guidedStart(deckId)
      : await api.guidedAnswer(revision, command.key!, action, deckId);
    return { view, changedElsewhere: false };
  } catch (error) {
    if (!(error instanceof GuidedConflictError)) throw error;
    // Resume an existing task exactly. If it was invalidated, explicitly serve
    // the preview so the learner can move on without retrying the stale answer.
    const current = error.current ?? (await api.queue(40, deckId)).guided ?? null;
    return { view: current?.preview ? await api.guidedStart(deckId) : current, changedElsewhere: true };
  }
}

export function opensGuided(queue: ReviewQueue, deckId?: string, cardsOnly = false, hasVerses = true): boolean {
  return !!queue.guided && !cardsOnly && hasVerses && (!deckId || queue.guided.workCount > 0 || queue.cards.length === 0);
}

export function guidedCardsHref(deckId?: string): string {
  return `/review?cards=1${deckId ? `&deck=${encodeURIComponent(deckId)}` : ''}`;
}

export function guidedTarget(task: GuidedTask) {
  if (!task.targetKey) return undefined;
  return buildPassagePlan(task.tokens.map(token => token.text).join('')).targets.find(target => target.key === task.targetKey);
}

export function guidedInstruction(task: GuidedTask): string {
  if (task.kind === 'read') return 'Read this passage aloud.';
  if (task.phase !== 'question') return task.outcome === 'help' || task.outcome === 'miss'
    ? 'Read along with support.' : task.kind === 'recall' ? 'Check the words you recalled.' : 'Check the words you said.';
  if (task.kind === 'recall') return 'Try the passage from memory.';
  if (task.kind === 'supported') return 'Use the first letters to say the passage.';
  return guidedTarget(task)?.kind === 'phrase' ? 'Say the missing phrase aloud.' : 'Say the missing word aloud.';
}

/** The server supplies the answered target's result, including after reload.
 * This device's answer count cannot establish a rest or later-day learning. */
export function guidedFeedback(task: GuidedTask): string {
  if (task.phase !== 'feedback') return '';
  if (task.kind === 'read') return 'Now try a small part, with the surrounding words here to help.';
  if (task.kind === 'recall') return task.outcome === 'success'
    ? 'You recalled the passage without help. This informs its next review.'
    : 'Read the passage with support. This brings back guided practice and does not count as unaided recall.';
  if (task.kind === 'supported') return task.outcome === 'success'
    ? 'The first letters helped you practise the whole passage. This is supported practice, not an unaided memory check.'
    : 'Read along with the full passage. Keep this support while the words become familiar.';
  if (task.targetResult === 'learned') return 'You remembered these words on a new day. Next time a little more of the passage will be hidden.';
  if (task.targetResult === 'placed') return 'You remembered these words. Next time a little more of the passage will be hidden.';
  if (task.targetResult === 'rested_successes') return 'You recalled these same words twice, with other practice in between. Leave them here for today; check them another day before making the task harder.';
  if (task.targetResult === 'rested_misses') return "Let's leave these words for today. We'll return with support another day.";
  return task.outcome === 'success'
    ? "Keep this same small target. We'll try it again after other words; no extra blanks yet."
    : "Say the highlighted words while they're visible. We'll try this same target after other practice, with its first letter to help.";
}

export function guidedMinutes(value: string): number | null {
  if (!value.trim()) return null;
  const minutes = Number(value);
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 60 ? minutes : null;
}
