import type { Actor } from './auth.ts';
import { actorRef } from './actor.ts';
import { audit } from './audit.ts';
import type { DB } from './db.ts';
import { classifyMedia } from './media.ts';
import { dayKey } from './modules/scriptorium/day.ts';

export const HOUSE_STYLE =
  'A warm illuminated-storybook illustration, like a plate from a hand-painted family Bible: soft golden light, parchment warmth, gentle jewel tones, painterly texture. No text, letters, or writing anywhere in the image. Subject: ';

export const Q_SCHEMA = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          prompt: { type: 'string' },
          answer: { type: 'string' },
        },
        required: ['prompt', 'answer'],
        additionalProperties: false,
      },
    },
  },
  required: ['questions'],
  additionalProperties: false,
} as const;

export type ImageModel = 'nano-banana-2' | 'gpt-image-2.6-sunburst';

/**
 * OpenAI retires GPT Image 2 on 2027-02-10 (notice 2026-11-10). Requests and
 * drafts saved before the switch still name it, so it is read as its successor.
 */
export const LEGACY_OPENAI_IMAGE_MODEL = 'gpt-image-2';
export function normalizeImageModel(value: unknown): unknown {
  return value === LEGACY_OPENAI_IMAGE_MODEL ? 'gpt-image-2.6-sunburst' : value;
}
export type Question = { prompt: string; answer: string };

type NonOkOutcome =
  | { kind: 'unavailable'; reason: string }
  | { kind: 'declined' }
  | { kind: 'failed'; reason: string };

export type ImageOutcome =
  | { kind: 'ok'; bytes: Uint8Array; mimeType: string }
  | NonOkOutcome;

export type QuestionsOutcome =
  | { kind: 'ok'; questions: Question[] }
  | NonOkOutcome;

type ProviderOutcome =
  | { kind: 'image'; bytes: Uint8Array; mimeType: string }
  | { kind: 'questions'; questions: Question[] }
  | { kind: 'unavailable'; reason: string; detail?: string }
  | { kind: 'declined'; detail?: string }
  | { kind: 'failed'; reason: string; detail?: string };

export type AiFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type AiProvider = {
  kind: 'image' | 'questions';
  keyEnv: 'BURROW_GEMINI_KEY' | 'BURROW_OPENAI_KEY' | 'BURROW_ANTHROPIC_KEY';
  url: string;
  request: (prompt: string, key: string) => RequestInit;
  decode: (response: Response) => Promise<ProviderOutcome>;
};

export type AiProviderRegistry = Record<string, AiProvider>;

const jsonHeaders = (headers: Record<string, string>): Headers => {
  const out = new Headers(headers);
  out.set('content-type', 'application/json');
  return out;
};

const bytesFromBase64 = (data: unknown): Uint8Array | null => {
  if (typeof data !== 'string' || data.length === 0) return null;
  try {
    const encoded = data.replace(/\s+/g, '');
    if (
      encoded.length === 0 ||
      encoded.length % 4 === 1 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)
    ) {
      return null;
    }
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length === 0) return null;
    const canonical = bytes.toString('base64').replace(/=+$/, '');
    if (canonical !== encoded.replace(/=+$/, '')) return null;
    return new Uint8Array(bytes);
  } catch {
    return null;
  }
};

/**
 * Google shut down `gemini-3.1-flash-image-preview` on 2026-06-25 and names Nano Banana 2.1 as its
 * replacement (https://ai.google.dev/gemini-api/docs/deprecations). The Burrow's own id for the painter
 * stays `nano-banana-2`: saved drafts and requests name it.
 */
const google: AiProvider = {
  kind: 'image',
  keyEnv: 'BURROW_GEMINI_KEY',
  url:
    'https://generativelanguage.googleapis.com/v1beta/models/' +
    'gemini-nano-banana-2.1:generateContent',
  request: (prompt, key) => ({
    method: 'POST',
    headers: jsonHeaders({ 'x-goog-api-key': key }),
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseModalities: ['IMAGE'] },
    }),
  }),
  decode: async (response) => {
    const payload = (await response.json()) as {
      candidates?: {
        content?: {
          parts?: {
            text?: unknown;
            thought?: unknown;
            inlineData?: { mimeType?: unknown; data?: unknown };
          }[];
        };
      }[];
      promptFeedback?: { blockReason?: unknown };
    };
    const parts = payload.candidates?.[0]?.content?.parts ?? [];
    // The model may send interim pictures from its thinking; only the finished one is the answer.
    const image = parts.find((part) => part.inlineData && part.thought !== true)?.inlineData;
    const bytes = bytesFromBase64(image?.data);
    if (bytes) {
      return {
        kind: 'image',
        bytes,
        mimeType:
          typeof image?.mimeType === 'string' ? image.mimeType : 'application/octet-stream',
      };
    }
    const detail = parts
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join('\n');
    const blockReason =
      typeof payload.promptFeedback?.blockReason === 'string'
        ? payload.promptFeedback.blockReason
        : '';
    return {
      kind: 'failed',
      reason: 'response',
      detail:
        detail ||
        (blockReason
          ? `Google returned no inline image data (${blockReason})`
          : 'Google returned no inline image data'),
    };
  },
};

const openai: AiProvider = {
  kind: 'image',
  keyEnv: 'BURROW_OPENAI_KEY',
  url: 'https://api.openai.com/v1/images/generations',
  request: (prompt, key) => ({
    method: 'POST',
    headers: jsonHeaders({ authorization: `Bearer ${key}` }),
    body: JSON.stringify({
      model: 'gpt-image-2.6-sunburst',
      prompt,
      size: '1024x1024',
    }),
  }),
  decode: async (response) => {
    const payload = (await response.json()) as { data?: { b64_json?: unknown }[] };
    const bytes = bytesFromBase64(payload.data?.[0]?.b64_json);
    if (!bytes) {
      return {
        kind: 'failed',
        reason: 'response',
        detail: 'OpenAI returned no base64 image data',
      };
    }
    return { kind: 'image', bytes, mimeType: 'image/png' };
  },
};

function validQuestions(value: unknown): value is { questions: Question[] } {
  if (!value || typeof value !== 'object') return false;
  const object = value as Record<string, unknown>;
  if (Object.keys(object).length !== 1 || !Array.isArray(object.questions)) return false;
  return object.questions.every((question) => {
    if (!question || typeof question !== 'object') return false;
    const row = question as Record<string, unknown>;
    const keys = Object.keys(row).sort();
    return (
      keys.length === 2 &&
      keys[0] === 'answer' &&
      keys[1] === 'prompt' &&
      typeof row.prompt === 'string' &&
      typeof row.answer === 'string'
    );
  });
}

/**
 * What every ask of Claude shares. The model always thinks before it answers, and `max_tokens` covers the
 * thinking and the answer together, so a limit sized to the answer alone cuts it off.
 */
const CLAUDE_MODEL = 'claude-opus-5-6';
const CLAUDE_EFFORT = 'medium';
const CLAUDE_MAX_TOKENS = 16_000;

/** Why Claude stopped with an answer that cannot be used, or null when it finished. */
function unfinished(stopReason: unknown): string | null {
  if (stopReason === 'max_tokens') return 'Anthropic answer was cut off at the token limit';
  if (stopReason === 'schema_enforcement_failed') return 'Anthropic answer did not match the schema';
  return null;
}

const anthropic: AiProvider = {
  kind: 'questions',
  keyEnv: 'BURROW_ANTHROPIC_KEY',
  url: 'https://api.anthropic.com/v1/messages',
  request: (prompt, key) => ({
    method: 'POST',
    headers: jsonHeaders({
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
    }),
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: CLAUDE_MAX_TOKENS,
      output_config: {
        effort: CLAUDE_EFFORT,
        format: {
          type: 'json_schema',
          schema: Q_SCHEMA,
        },
      },
      messages: [{ role: 'user', content: prompt }],
    }),
  }),
  decode: async (response) => {
    const payload = (await response.json()) as {
      stop_reason?: unknown;
      content?: { type?: unknown; text?: unknown }[];
    };
    if (payload.stop_reason === 'refusal') {
      return { kind: 'unavailable', reason: 'refusal', detail: 'Anthropic refusal' };
    }
    const cutShort = unfinished(payload.stop_reason);
    if (cutShort) return { kind: 'failed', reason: 'response', detail: cutShort };
    const textBlocks = (payload.content ?? []).filter(
      (block) => block.type === 'text' && typeof block.text === 'string',
    );
    if (textBlocks.length !== 1) {
      return {
        kind: 'failed',
        reason: 'response',
        detail: `Anthropic returned ${textBlocks.length} text blocks`,
      };
    }
    try {
      const value: unknown = JSON.parse(textBlocks[0]!.text as string);
      if (!validQuestions(value)) throw new Error('question schema mismatch');
      return { kind: 'questions', questions: value.questions };
    } catch (error) {
      return {
        kind: 'failed',
        reason: 'response',
        detail: error instanceof Error ? error.message : 'invalid question JSON',
      };
    }
  },
};

export const AI_PROVIDERS: AiProviderRegistry = Object.freeze({
  'nano-banana-2': google,
  'gpt-image-2.6-sunburst': openai,
  claude: anthropic,
});

let aiFetch: AiFetch = (input, init) => fetch(input, init);
let providers: AiProviderRegistry = AI_PROVIDERS;
const imageActorTails = new Map<string, Promise<void>>();

/** Test seam: one fake sees every outbound request without contacting a provider. */
export function setAiFetch(next: AiFetch): void {
  aiFetch = next;
}

export function resetAiFetch(): void {
  aiFetch = (input, init) => fetch(input, init);
}

/** Registry injection keeps provider selection data-driven, including in tests. */
export function setAiProviders(next: AiProviderRegistry): void {
  providers = next;
}

export function resetAiProviders(): void {
  providers = AI_PROVIDERS;
}

async function withImageActorLock<T>(actor: Actor, work: () => Promise<T>): Promise<T> {
  const key = actorRef(actor);
  const prior = imageActorTails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prior.then(() => current);
  imageActorTails.set(key, tail);

  await prior;
  try {
    return await work();
  } finally {
    release();
    if (imageActorTails.get(key) === tail) imageActorTails.delete(key);
  }
}

export function imageModelAvailability(): Record<ImageModel, boolean> {
  const available = (id: ImageModel): boolean => {
    const provider = providers[id];
    return !!provider && provider.kind === 'image' && !!process.env[provider.keyEnv];
  };
  return {
    'nano-banana-2': available('nano-banana-2'),
    'gpt-image-2.6-sunburst': available('gpt-image-2.6-sunburst'),
  };
}

function imageCap(db: DB): number {
  const raw = db
    .query<{ value: string }, [string]>('SELECT value FROM ai_settings WHERE key = ?')
    .get('image_daily_cap')?.value;
  const cap = Number(raw ?? 20);
  return Number.isFinite(cap) && cap >= 0 ? Math.floor(cap) : 20;
}

export function aiImageUsage(
  db: DB,
  actor: Actor,
  at = new Date(),
): { spent: number; cap: number; remaining: number } {
  const today = dayKey(at);
  const spent = db
    .query<{ at: string }, [string]>(
      "SELECT at FROM audit_log WHERE actor = ? AND action = 'ai.image.ok'",
    )
    .all(actorRef(actor))
    .filter((row) => dayKey(row.at) === today).length;
  const cap = imageCap(db);
  return { spent, cap, remaining: Math.max(0, cap - spent) };
}

async function callProvider(
  provider: AiProvider,
  prompt: string,
  suppliedKey?: string,
): Promise<ProviderOutcome> {
  const key = suppliedKey ?? process.env[provider.keyEnv];
  if (!key) return { kind: 'unavailable', reason: 'key', detail: `${provider.keyEnv} is missing` };

  try {
    // A submitted generation may bill. This call is deliberately singular: no retry loop.
    const response = await aiFetch(provider.url, provider.request(prompt, key));
    if (!response.ok) {
      return {
        kind: 'failed',
        reason: 'provider',
        detail: `provider returned HTTP ${response.status}`,
      };
    }
    const decoded = await provider.decode(response);
    if (decoded.kind !== 'image') return decoded;

    const media = classifyMedia(decoded.bytes);
    if (!media || media.kind !== 'image') {
      return {
        kind: 'failed',
        reason: 'response',
        detail: 'provider returned bytes that are not an image',
      };
    }
    return { ...decoded, mimeType: media.mime };
  } catch {
    return {
      kind: 'failed',
      reason: 'provider',
      // Fetch exceptions are deliberately not echoed: some runtimes include a
      // request dump, and request headers hold the provider key.
      detail: 'provider request failed',
    };
  }
}

function auditMeta(
  model: string,
  prompt: string,
  raw: boolean,
  outcome: ProviderOutcome | NonOkOutcome,
): Record<string, unknown> {
  const reason =
    outcome.kind === 'image' || outcome.kind === 'questions'
      ? undefined
      : 'detail' in outcome && outcome.detail
        ? outcome.detail
        : 'reason' in outcome
          ? outcome.reason
          : 'declined';
  return { model, prompt, raw, ...(reason ? { reason } : {}) };
}

export async function requestImage(
  db: DB,
  actor: Actor,
  input: { model: ImageModel; prompt: string; raw?: boolean },
): Promise<ImageOutcome> {
  const raw = input.raw === true;
  const provider = providers[input.model];
  if (!provider || provider.kind !== 'image') {
    const outcome: ImageOutcome = { kind: 'unavailable', reason: 'model' };
    audit(db, actor, 'ai.image.fail', null, auditMeta(input.model, input.prompt, raw, outcome));
    return outcome;
  }

  const key = process.env[provider.keyEnv];
  if (!key) {
    const result: ProviderOutcome = {
      kind: 'unavailable',
      reason: 'key',
      detail: `${provider.keyEnv} is missing`,
    };
    const outcome: ImageOutcome = { kind: 'unavailable', reason: 'key' };
    audit(db, actor, 'ai.image.fail', null, auditMeta(input.model, input.prompt, raw, result));
    return outcome;
  }

  return withImageActorLock(actor, async () => {
    if (aiImageUsage(db, actor).remaining <= 0) {
      const outcome: ImageOutcome = { kind: 'failed', reason: 'cap' };
      audit(db, actor, 'ai.image.fail', null, auditMeta(input.model, input.prompt, raw, outcome));
      return outcome;
    }

    const prompt = raw ? input.prompt : `${HOUSE_STYLE}${input.prompt}`;
    const result = await callProvider(provider, prompt, key);
    const outcome: ImageOutcome =
      result.kind === 'image'
        ? { kind: 'ok', bytes: result.bytes, mimeType: result.mimeType }
        : result.kind === 'questions'
          ? { kind: 'failed', reason: 'response' }
          : result.kind === 'declined'
            ? { kind: 'declined' }
            : { kind: result.kind, reason: result.reason };
    audit(
      db,
      actor,
      outcome.kind === 'ok' ? 'ai.image.ok' : 'ai.image.fail',
      null,
      auditMeta(input.model, input.prompt, raw, result),
    );
    return outcome;
  });
}

export type StructuredOutcome = { kind: 'ok'; value: unknown } | NonOkOutcome;

/**
 * One structured-JSON ask of the questions model, for callers whose shape is
 * not the Remembrall's prompt/answer pairs (The Daily Bread's questions and
 * plans, #54). Additive beside requestQuestions on purpose: the existing
 * callers and their tests are untouched, while this rides the same test seam
 * (`setAiFetch`), the same key, and the same no-retry, audit-everything rules.
 * The CALLER validates the decoded value — only it knows its schema.
 */
export async function requestStructured(
  db: DB,
  actor: Actor,
  input: { prompt: string; schema: object; action: string; maxTokens?: number },
): Promise<StructuredOutcome> {
  const key = process.env.BURROW_ANTHROPIC_KEY;
  const finish = (result: StructuredOutcome, detail?: string): StructuredOutcome => {
    audit(db, actor, result.kind === 'ok' ? `${input.action}.ok` : `${input.action}.fail`, null, {
      model: 'claude',
      prompt: input.prompt,
      ...(result.kind === 'ok'
        ? {}
        : { reason: detail ?? ('reason' in result ? result.reason : result.kind) }),
    });
    return result;
  };
  if (!key) {
    return finish(
      { kind: 'unavailable', reason: 'key' },
      'BURROW_ANTHROPIC_KEY is missing',
    );
  }

  try {
    // A submitted generation may bill. Deliberately singular: no retry loop.
    const response = await aiFetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: jsonHeaders({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
      body: JSON.stringify({
        model: CLAUDE_MODEL,
        max_tokens: input.maxTokens ?? CLAUDE_MAX_TOKENS,
        output_config: { effort: CLAUDE_EFFORT, format: { type: 'json_schema', schema: input.schema } },
        messages: [{ role: 'user', content: input.prompt }],
      }),
    });
    if (!response.ok) {
      return finish(
        { kind: 'failed', reason: 'provider' },
        `provider returned HTTP ${response.status}`,
      );
    }
    const payload = (await response.json()) as {
      stop_reason?: unknown;
      content?: { type?: unknown; text?: unknown }[];
    };
    if (payload.stop_reason === 'refusal') {
      return finish({ kind: 'unavailable', reason: 'refusal' }, 'Anthropic refusal');
    }
    const cutShort = unfinished(payload.stop_reason);
    if (cutShort) return finish({ kind: 'failed', reason: 'response' }, cutShort);
    const textBlocks = (payload.content ?? []).filter(
      (block) => block.type === 'text' && typeof block.text === 'string',
    );
    if (textBlocks.length !== 1) {
      return finish(
        { kind: 'failed', reason: 'response' },
        `Anthropic returned ${textBlocks.length} text blocks`,
      );
    }
    try {
      return finish({ kind: 'ok', value: JSON.parse(textBlocks[0]!.text as string) });
    } catch {
      return finish({ kind: 'failed', reason: 'response' }, 'invalid structured JSON');
    }
  } catch {
    // Fetch exceptions are deliberately not echoed: request headers hold the key.
    return finish({ kind: 'failed', reason: 'provider' }, 'provider request failed');
  }
}

export async function requestQuestions(
  db: DB,
  actor: Actor,
  input: { prompt: string },
): Promise<QuestionsOutcome> {
  const provider = providers.claude;
  if (!provider || provider.kind !== 'questions') {
    const outcome: QuestionsOutcome = { kind: 'unavailable', reason: 'model' };
    audit(db, actor, 'ai.questions.fail', null, auditMeta('claude', input.prompt, false, outcome));
    return outcome;
  }

  const result = await callProvider(provider, input.prompt);
  const outcome: QuestionsOutcome =
    result.kind === 'questions'
      ? { kind: 'ok', questions: result.questions }
      : result.kind === 'image'
        ? { kind: 'failed', reason: 'response' }
        : result.kind === 'declined'
          ? { kind: 'declined' }
          : { kind: result.kind, reason: result.reason };
  audit(
    db,
    actor,
    outcome.kind === 'ok' ? 'ai.questions.ok' : 'ai.questions.fail',
    null,
    auditMeta('claude', input.prompt, false, result),
  );
  return outcome;
}
