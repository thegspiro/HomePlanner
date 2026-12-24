/**
 * THE AI HELPER: which AI writes for the house, and what it may write (core migration 019).
 *
 * One at a time: Ollama or LM Studio on the house's own network, or Claude. It is set up on the Connections page
 * (server/ai-check.ts). Until it is, a BURROW_ANTHROPIC_KEY in `.env` still writes the study questions, as it did before
 * the card existed. Once it is, that key is not read: nothing meant for an AI at home is ever sent to Anthropic instead.
 *
 * Claude's key leaves this file only inside a `Writer`, for the request that needs it.
 */
import type { DB } from './db.ts';
import { exactKeys, validIso } from './lib/restore.ts';
import { cleanUrl } from './lib/server-url.ts';
import { openSecret, secretState } from './secrets.ts';

export const LOCAL_PROVIDERS = ['ollama', 'lm-studio'] as const;
export type LocalProvider = (typeof LOCAL_PROVIDERS)[number];
export type HelperProvider = LocalProvider | 'claude';
export const HELPER_NAME: Record<HelperProvider, string> = { ollama: 'Ollama', 'lm-studio': 'LM Studio', claude: 'Claude' };
/** What the helper may be asked for; each is a switch on its card. */
export const HELPER_USES = ['questions', 'summary'] as const;
export type HelperUse = (typeof HELPER_USES)[number];

export const CLAUDE_SECRET = 'ai:claude';
export const AI_SECRET_KIND = 'ai';
const MAX_MODEL = 200;

export type LocalWriter = { kind: 'local'; provider: LocalProvider; base: string; model: string };
export type ClaudeWriter = { kind: 'claude'; key: string };
export type Writer = LocalWriter | ClaudeWriter;
export type NoWriter = { kind: 'none'; reason: 'off' | 'key'; detail: string };

type Row = { provider: HelperProvider; url: string | null; model: string | null; questions: number; summary: number; set_at: string };
export type AiHelper = {
  provider: HelperProvider; url: string | null; model: string | null; uses: Record<HelperUse, boolean>; set_at: string;
};

export const isLocal = (value: unknown): value is LocalProvider => (LOCAL_PROVIDERS as readonly unknown[]).includes(value);

/** The helper a parent set up, or null. */
export function aiHelper(db: DB): AiHelper | null {
  const row = db.query<Row, []>('SELECT provider, url, model, questions, summary, set_at FROM ai_helper WHERE id = 1').get();
  return row ? { provider: row.provider, url: row.url, model: row.model, uses: { questions: row.questions === 1, summary: row.summary === 1 }, set_at: row.set_at } : null;
}

export function putHelper(db: DB, next: AiHelper): void {
  db.query(
    `INSERT INTO ai_helper (id, provider, url, model, questions, summary, set_at) VALUES (1, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET provider = excluded.provider, url = excluded.url, model = excluded.model,
       questions = excluded.questions, summary = excluded.summary, set_at = excluded.set_at`,
  ).run(next.provider, next.url, next.model, next.uses.questions ? 1 : 0, next.uses.summary ? 1 : 0, next.set_at);
}

/** The key in `.env`, which counts only while no helper is set up on the page. */
export const envClaudeKey = (): string => process.env.BURROW_ANTHROPIC_KEY?.trim() ?? '';

/** Why the saved Claude key cannot be used, or null. */
export function claudeKeyProblem(db: DB): 'no_key' | 'unreadable' | null {
  const state = secretState(db, CLAUDE_SECRET);
  return state === null ? 'no_key' : state === 'unreadable' ? 'unreadable' : null;
}

/** Who answers for the helper as it is set up, whatever is switched on. */
export async function helperWriter(db: DB, helper: AiHelper): Promise<Writer | NoWriter> {
  if (helper.provider !== 'claude') return { kind: 'local', provider: helper.provider, base: helper.url!, model: helper.model! };
  const key = await openSecret(db, CLAUDE_SECRET);
  if (key === null) return { kind: 'none', reason: 'key', detail: 'no Claude key is saved' };
  if (key === 'unreadable') return { kind: 'none', reason: 'key', detail: 'the saved Claude key cannot be read' };
  return { kind: 'claude', key };
}

/** Who writes one kind of thing now, or why nobody does. */
export async function writerFor(db: DB, use: HelperUse): Promise<Writer | NoWriter> {
  const helper = aiHelper(db);
  if (helper) return helper.uses[use] ? helperWriter(db, helper) : { kind: 'none', reason: 'off', detail: `${use} is off for the AI helper` };
  if (use !== 'questions') return { kind: 'none', reason: 'off', detail: 'no AI helper is set up' };
  const key = envClaudeKey();
  return key ? { kind: 'claude', key } : { kind: 'none', reason: 'key', detail: 'BURROW_ANTHROPIC_KEY is missing' };
}

// ── the shape rules ─────────────────────────────────────────────────────────

/** The address of the AI's own server: the `/v1` or `/api` its documentation shows is taken off. */
export const cleanHelperUrl = (url: unknown): string => cleanUrl(cleanUrl(url).replace(/\/(?:v1|api)$/i, ''));

/** A model's id as its server lists it, or null. */
export function modelId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_MODEL && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value) ? value : null;
}

// ── the export ──────────────────────────────────────────────────────────────

export const AI_HELPER_EXPORT_PATH = 'ai-helper.json';
const KEYS = ['provider', 'url', 'model', 'uses', 'set_at'];

/** ai-helper.json, never the key; null while no helper is set up. */
export function aiHelperExport(db: DB): string | null {
  const helper = aiHelper(db);
  return helper && `${JSON.stringify(helper, null, 2)}\n`;
}

/** Restore ai-helper.json as `aiHelperExport` writes it. Claude comes back without its key, which a parent enters again. */
export function restoreAiHelper(db: DB, content: string): void {
  const fail = (): never => { throw new Error(`${AI_HELPER_EXPORT_PATH}: malformed`); };
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return fail();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !exactKeys(parsed as Record<string, unknown>, KEYS)) return fail();
  const one = parsed as Record<string, unknown>;
  // A backup from before the morning summary has no `summary`: it was off.
  const uses = one.uses && typeof one.uses === 'object' ? { summary: false, ...one.uses } as Record<string, unknown> : null;
  if (!uses || !exactKeys(uses, [...HELPER_USES]) || !HELPER_USES.every((use) => typeof uses[use] === 'boolean') || !validIso(one.set_at)) return fail();
  const common = { uses: uses as Record<HelperUse, boolean>, set_at: one.set_at as string };
  if (one.provider === 'claude') {
    if (one.url !== null || one.model !== null) return fail();
    putHelper(db, { provider: 'claude', url: null, model: null, ...common });
    return;
  }
  const model = modelId(one.model);
  if (!isLocal(one.provider) || !model) return fail();
  let url: string;
  try {
    url = cleanHelperUrl(one.url);
  } catch {
    return fail();
  }
  putHelper(db, { provider: one.provider, url, model, ...common });
}
