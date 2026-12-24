/**
 * SETTING UP THE AI HELPER on the Connections page: reading a server's models, testing, saving, switching and removing.
 *
 * Writes here are plain functions: the routes that call them audit (`server/admin.ts`). No answer carries the key, and
 * no failure repeats what a server sent back.
 */
import { askClaude, askLocal, claudeAnswers, localModels, Q_SCHEMA, AiDoorError, validQuestions } from './ai.ts';
import {
  AI_SECRET_KIND, aiHelper, claudeKeyProblem, CLAUDE_SECRET, cleanHelperUrl, HELPER_NAME, HELPER_USES, helperWriter, isLocal, modelId, putHelper,
  type HelperProvider, type HelperUse, type LocalProvider, type Writer,
} from './ai-helper.ts';
import type { DB } from './db.ts';
import { badRequest, notFound } from './lib/http.ts';
import { exactKeys } from './lib/restore.ts';
import { dropSecret, encryptSecret, readSealed, sameSealed, secretsReady, writeSealed } from './secrets.ts';

/** How long a server has to say what it has, or Anthropic to say the key works. */
const LOOK_MS = 8_000;
/** How long Test waits for an answer: a model at home may have to be loaded first. */
export const TEST_MS = 120_000;

export const HELPER_CHANGED = 'The AI helper changed while it was being saved. Try again.';
const KEY_NEEDED = 'Enter the API key from your Anthropic account.';
const KEY_UNUSABLE = 'The saved key can\u2019t be used. Enter it again.';

export type HelperChoice = { provider: LocalProvider; url: string; model: string } | { provider: 'claude'; key?: string };
export type HelperAnswer = { ok: true } | { ok: false; problem: string };
export type HelperModels = { ok: true; models: string[] } | { ok: false; problem: string };

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function cleanKey(value: unknown): string {
  const key = typeof value === 'string' ? value.trim() : '';
  if (!/^[\x21-\x7e]{16,500}$/.test(key)) throw badRequest(KEY_NEEDED);
  return key;
}

/** What the form sends: an address and a model for an AI at home, a key (when it is new) for Claude. */
export function helperChoice(sent: unknown): HelperChoice {
  const refuse = () => badRequest('send provider with url and model, or provider claude and a key when it is new');
  if (!record(sent)) throw refuse();
  if (sent.provider === 'claude') {
    if (exactKeys(sent, ['provider'])) return { provider: 'claude' };
    if (!exactKeys(sent, ['provider', 'key'])) throw refuse();
    return { provider: 'claude', key: cleanKey(sent.key) };
  }
  if (!isLocal(sent.provider) || !exactKeys(sent, ['provider', 'url', 'model'])) throw refuse();
  const model = modelId(sent.model);
  if (!model) throw badRequest('Choose a model.');
  return { provider: sent.provider, url: cleanHelperUrl(sent.url), model };
}

/** A failure to reach the helper, in the house's words. */
export function helperProblem(provider: HelperProvider, error: unknown): string {
  const status = error instanceof AiDoorError ? error.status : null;
  if (provider === 'claude') {
    return status === null ? 'Anthropic could not be reached. Check this server\u2019s internet connection.'
      : status === 401 || status === 403 ? 'Anthropic refused the key. It may have been deleted, or copied incompletely.'
      : status === 404 ? 'The key works, but it cannot use the Claude model the planner asks for.'
      : `Anthropic answered ${status}.`;
  }
  const name = HELPER_NAME[provider];
  return status === null ? `${name} could not be reached. Check the address, that ${name} is running, and that it accepts connections from other computers.`
    : status === 401 || status === 403 ? `${name} asks for a password or key, which this card does not send. Turn that off in ${name}.`
    : status === 404 || (status >= 200 && status < 300) ? `That address answered, but not as ${name}. Check the address and the port.`
    : `${name} answered ${status}.`;
}

export const needsKey = (error: unknown): boolean => error instanceof AiDoorError && (error.status === 401 || error.status === 403);

const missing = (provider: LocalProvider, model: string) => `${HELPER_NAME[provider]} answers, but it no longer has ${model}. Choose another model.`;

/** Resolves when the helper answers and has what was chosen; throws an AiDoorError, or says what is missing. */
export async function reachHelper(writer: Writer, signal = AbortSignal.timeout(LOOK_MS)): Promise<string | null> {
  if (writer.kind === 'claude') {
    await claudeAnswers(writer.key, signal);
    return null;
  }
  return (await localModels(writer.base, signal)).includes(writer.model) ? null : missing(writer.provider, writer.model);
}

/** The models an AI at home has now. */
export async function helperModels(sent: unknown): Promise<HelperModels> {
  if (!record(sent) || !exactKeys(sent, ['provider', 'url']) || !isLocal(sent.provider)) throw badRequest('send provider and url');
  const { provider } = sent;
  const base = cleanHelperUrl(sent.url);
  try {
    const models = await localModels(base, AbortSignal.timeout(LOOK_MS));
    return models.length ? { ok: true, models } : { ok: false, problem: `${HELPER_NAME[provider]} answers, but it has no models yet. Download one there first.` };
  } catch (error) {
    return { ok: false, problem: helperProblem(provider, error) };
  }
}

/** With no key entered, the saved one: it only ever goes to Anthropic. */
async function writerOf(db: DB, choice: HelperChoice): Promise<Writer | { problem: string }> {
  if (choice.provider !== 'claude') return { kind: 'local', provider: choice.provider, base: choice.url, model: choice.model };
  if (choice.key) return { kind: 'claude', key: choice.key };
  if (claudeKeyProblem(db) === 'no_key') throw badRequest(KEY_NEEDED);
  const saved = await helperWriter(db, { provider: 'claude', url: null, model: null, uses: { questions: false, summary: false }, set_at: '' });
  return saved.kind === 'none' ? { problem: KEY_UNUSABLE } : saved;
}

async function reach(db: DB, choice: HelperChoice): Promise<{ writer: Writer } | { problem: string }> {
  const writer = await writerOf(db, choice);
  if ('problem' in writer) return writer;
  try {
    const problem = await reachHelper(writer);
    return problem ? { problem } : { writer };
  } catch (error) {
    return { problem: helperProblem(choice.provider, error) };
  }
}

/** Asks the model for one small question in the form the planner reads. Saves nothing. */
export async function testHelper(db: DB, choice: HelperChoice, waitMs = TEST_MS): Promise<HelperAnswer> {
  const reached = await reach(db, choice);
  if ('problem' in reached) return { ok: false, problem: reached.problem };
  const ask = { prompt: 'Write one short question about how many days are in a week, with its answer.', schema: Q_SCHEMA, signal: AbortSignal.timeout(waitMs) };
  const { writer } = reached;
  const answer = writer.kind === 'claude' ? await askClaude(writer.key, ask) : await askLocal(writer, ask);
  const right = answer.kind === 'ok' && validQuestions(answer.value) && answer.value.questions.some((q) => q.prompt.trim() && q.answer.trim());
  if (right) return { ok: true };
  const name = HELPER_NAME[choice.provider];
  if (answer.kind !== 'ok' && answer.reason === 'timeout') return { ok: false, problem: `${name} is there, but the model did not answer in ${Math.round(waitMs / 1000)} seconds. A smaller model may be faster.` };
  if (answer.kind !== 'ok' && answer.reason === 'provider') return { ok: false, problem: `${name} is there, but it could not answer (${answer.detail}).` };
  return { ok: false, problem: 'The model answered, but not in the form the planner needs. Try another model.' };
}

/**
 * Saves the helper once it has answered. A move from an AI at home to Claude turns everything off again: what was agreed
 * to stay in the house is not sent out until a parent turns it on.
 */
export async function saveHelper(db: DB, choice: HelperChoice, setBy: string): Promise<HelperAnswer> {
  const claude = choice.provider === 'claude';
  if (claude && !secretsReady()) throw badRequest('Set BURROW_SECRET_KEY in .env to save a Claude key here.');
  const before = aiHelper(db);
  const held = readSealed(db, CLAUDE_SECRET);
  const reached = await reach(db, choice);
  if ('problem' in reached) return { ok: false, problem: reached.problem };
  const sealed = choice.provider === 'claude' && choice.key ? await encryptSecret(CLAUDE_SECRET, choice.key) : null;
  const at = new Date().toISOString();
  db.transaction(() => {
    const now = aiHelper(db);
    // Someone else saved, or removed it, while the AI was answering: their change stands.
    if (now?.set_at !== before?.set_at || now?.provider !== before?.provider || !sameSealed(held, readSealed(db, CLAUDE_SECRET))) throw badRequest(HELPER_CHANGED);
    const leavesHome = claude && now?.provider !== 'claude';
    putHelper(db, {
      provider: choice.provider,
      url: choice.provider === 'claude' ? null : choice.url,
      model: choice.provider === 'claude' ? null : choice.model,
      uses: now && !leavesHome ? now.uses : { questions: false, summary: false },
      set_at: at,
    });
    if (sealed) writeSealed(db, sealed, AI_SECRET_KIND, setBy, at);
  }).immediate();
  return { ok: true };
}

/** Turns what the helper writes on or off. */
export function setHelperUses(db: DB, sent: unknown): Partial<Record<HelperUse, boolean>> {
  const entries = record(sent) ? Object.entries(sent) : [];
  if (!entries.length || !entries.every(([use, on]) => (HELPER_USES as readonly string[]).includes(use) && typeof on === 'boolean')) {
    throw badRequest(`send ${HELPER_USES.join(' and/or ')}, true or false`);
  }
  const patch = Object.fromEntries(entries) as Partial<Record<HelperUse, boolean>>;
  const helper = aiHelper(db);
  if (!helper) throw notFound('no AI helper');
  putHelper(db, { ...helper, uses: { ...helper.uses, ...patch } });
  return patch;
}

/** Forgets the helper and its key. */
export function removeHelper(db: DB): HelperProvider {
  const helper = aiHelper(db);
  if (!helper) throw notFound('no AI helper');
  db.transaction(() => {
    dropSecret(db, CLAUDE_SECRET);
    db.query('DELETE FROM ai_helper').run();
  }).immediate();
  return helper.provider;
}
