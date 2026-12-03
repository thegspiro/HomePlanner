import type { DB } from '../../db.ts';
import { notFound } from '../../lib/http.ts';
import { taskById, occurrenceDefinition, todayKey } from './model.ts';
declare const taskBrand: unique symbol;
export type TaskNarration = Readonly<{
  text: string;
  [taskBrand]: true;
}>;
/** Only the saved task text enters the narration lane. Request prose never does. */
export function taskNarration(db: DB, id: string, user?: string): TaskNarration {
  const current = taskById(db, id),
    task = user ? occurrenceDefinition(db, current, user, todayKey()) ?? current : current;
  return Object.freeze({ text: [task.name, ...task.steps.map((s) => s.name)].join('. ') }) as TaskNarration;
}
export async function narrateTask(db: DB, id: string, user?: string) {
  taskNarration(db, id, user);
  return { payload: { state: 'dormant' as const, tts_live: false, audio: undefined as string | undefined } };
}
export function taskAudio(db: DB, id: string, user?: string): Response {
  taskNarration(db, id, user);
  throw notFound('make this narration first');
}
