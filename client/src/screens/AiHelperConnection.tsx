/**
 * THE KEEPER'S DESK — Connections, the AI helper's card (approved mockup 2026-12-24).
 *
 * One AI for the house at a time: Ollama or LM Studio on the house's own network, or Claude. The server checks that it
 * answers before saving, and never sends a key back; what was typed leaves this page as soon as it is saved. Nothing is
 * written by it until a parent ticks what it helps with.
 */
import { useRef, useState, type ReactNode } from 'react';
import {
  api, type AdminAiAnswer, type AdminAiChoice, type AdminAiHelper, type AdminAiProvider, type AdminConnection, type AdminImmichSetup,
} from '../api.ts';
import { words as houseWords } from '../words.ts';

export type AiHelperParts = { body: ReactNode; pill?: string; facts?: AdminConnection['facts'] };

const GUIDE = 'https://github.com/thegspiro/HomePlanner/blob/main/docs/AI-HELPER.md';
const PROVIDERS: { id: AdminAiProvider; name: string; label: string; port: string | null }[] = [
  { id: 'ollama', name: 'Ollama', label: 'Ollama (on my network)', port: '11434' },
  { id: 'lm-studio', name: 'LM Studio', label: 'LM Studio (on my network)', port: '1234' },
  { id: 'claude', name: 'Claude', label: 'Claude (Anthropic)', port: null },
];
const about = (id: AdminAiProvider) => PROVIDERS.find((one) => one.id === id)!;

const USES: { id: keyof NonNullable<AdminAiHelper['uses']>; name: string; sends: string }[] = [
  { id: 'questions', name: 'Study questions', sends: 'Sends the card you are adding.' },
  { id: 'summary', name: 'Morning summary', sends: 'Sends that person\u2019s calendar, tasks and the weather for the day.' },
];

const failure = (error: unknown): string => (error instanceof Error ? error.message : 'The Keeper\u2019s Desk did not answer.');
const Problem = ({ title = 'What\u2019s wrong', problem }: { title?: string; problem: string }) => (
  <p className="cn-problem" role="alert"><b>{title}</b><br />{problem}</p>
);
const Guide = () => <a className="btn btn-quiet" href={GUIDE} target="_blank" rel="noreferrer">Setup guide</a>;

/** Why a Claude key cannot be saved here yet, or null. An AI at home needs no key. */
export function claudeBlocked(setup: Pick<AdminImmichSetup, 'secretsReady' | 'secretKeySet'>): string | null {
  if (setup.secretsReady) return null;
  return setup.secretKeySet
    ? 'BURROW_SECRET_KEY is set but not valid: it must be at least 32 bytes, base64 or hex.'
    : 'Set BURROW_SECRET_KEY in .env to save a Claude key here.';
}

export function AiAnswerView({ answer }: { answer: AdminAiAnswer | string }) {
  if (typeof answer === 'string') return <Problem problem={answer} />;
  return answer.ok
    ? <p className="cn-sent" role="status"><b>Test passed.</b> The model answered in the right form.</p>
    : <Problem title="That didn&rsquo;t work." problem={answer.problem} />;
}

// ── the card at rest ────────────────────────────────────────────────────────

export type AiHomeProps = {
  helper: AdminAiHelper;
  problem: string | null;
  answer: AdminAiAnswer | string | null;
  busy: boolean;
  /** Test is on its way. */
  testing: boolean;
  removing: boolean;
  onSetUp: () => void;
  onUse: (use: keyof NonNullable<AdminAiHelper['uses']>, on: boolean) => void;
  onTest: () => void;
  onRemove: () => void;
  onConfirmRemove: () => void;
  onKeep: () => void;
};

export function AiHomeView(p: AiHomeProps) {
  const { helper } = p;
  if (helper.source !== 'page') {
    return (
      <>
        {p.problem ? <Problem problem={p.problem} /> : null}
        <p className="cn-how">
          {helper.source === 'env'
            ? 'The key in the server\u2019s .env writes the study questions. Set the helper up here to use an AI on your own network, or to manage the key on this page.'
            : 'Use Ollama or LM Studio on your own computer, or Claude. Everything else works without one.'}
        </p>
        <div className="cn-links">
          <button className="btn" type="button" disabled={p.busy} onClick={() => p.onSetUp()}>Set up the AI helper</button>
          <Guide />
        </div>
      </>
    );
  }
  const name = about(helper.provider!).name;
  return (
    <>
      {p.problem ? <Problem problem={p.problem} /> : null}
      {p.answer ? <AiAnswerView answer={p.answer} /> : null}
      <fieldset className="cn-uses" disabled={p.busy}>
        <legend className="cn-how">What it helps with</legend>
        <ul className="cn-picks">
          {USES.map((use) => (
            <li key={use.id}>
              <label className="cn-pick-head">
                <input type="checkbox" checked={helper.uses?.[use.id] === true} onChange={(event) => { const { checked } = event.target; p.onUse(use.id, checked); }} />
                <span><b>{use.name}</b><small>{use.sends}</small></span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      {helper.uses?.summary ? <p className="cn-aside">Choose whose slip it goes on under Daily printout, More.</p> : null}
      {p.testing ? <p className="cn-aside" role="status">Asking {name}. A model that is not loaded yet can take a minute or two.</p> : null}
      {p.removing ? (
        <div className="cn-confirm" role="alertdialog" aria-label="Remove the AI helper?">
          <span><b>Remove the AI helper?</b><br />Its settings and any saved Claude key are forgotten. What it already wrote stays.</span>
          <div className="cn-actions">
            <button className="btn btn-danger" type="button" disabled={p.busy} onClick={() => p.onConfirmRemove()}>Remove it</button>
            <button className="btn btn-quiet" type="button" disabled={p.busy} onClick={() => p.onKeep()}>Keep it</button>
          </div>
        </div>
      ) : (
        <div className="cn-links">
          <button className={helper.needs_key ? 'btn' : 'btn btn-quiet'} type="button" disabled={p.busy} onClick={() => p.onSetUp()}>{helper.needs_key ? 'Enter the key again' : 'Edit'}</button>
          {helper.needs_key ? null : <button className="btn btn-quiet" type="button" disabled={p.busy} onClick={() => p.onTest()}>Test</button>}
          <button className="btn btn-quiet btn-danger" type="button" disabled={p.busy} onClick={() => p.onRemove()}>Remove</button>
        </div>
      )}
    </>
  );
}

// ── the form ────────────────────────────────────────────────────────────────

export type AiDraft = { provider: AdminAiProvider; url: string; model: string; key: string };

export type AiFormProps = {
  draft: AiDraft;
  /** The models read from the address, or null until they are. */
  models: string[] | null;
  /** The key field is open: a first key, or Replace. */
  replacing: boolean;
  /** Why a Claude key cannot be saved here, or null. */
  blocked: string | null;
  /** A Claude key in `.env` is in use now, and stops being read. */
  replacesEnv: boolean;
  answer: AdminAiAnswer | string | null;
  /** What is on its way, or null. */
  busy: 'models' | 'test' | 'save' | null;
  onProvider: (provider: AdminAiProvider) => void;
  onField: (field: 'url' | 'model' | 'key', value: string) => void;
  onReplace: () => void;
  onModels: () => void;
  onTest: () => void;
  onSave: () => void;
  onCancel: () => void;
};

/** What Test and Save send, or null while something is missing. */
export function aiChoice(draft: AiDraft, replacing: boolean): AdminAiChoice | null {
  if (draft.provider === 'claude') {
    if (!replacing) return { provider: 'claude' };
    return draft.key.trim() ? { provider: 'claude', key: draft.key.trim() } : null;
  }
  return draft.url.trim() && draft.model ? { provider: draft.provider, url: draft.url.trim(), model: draft.model } : null;
}

export function AiFormView(p: AiFormProps) {
  const { draft } = p;
  const { name, port } = about(draft.provider);
  const claude = draft.provider === 'claude';
  const busy = p.busy !== null;
  const ready = aiChoice(draft, p.replacing) !== null && !(claude && p.blocked);
  // A saved model the server no longer lists still shows, so what is chosen is never hidden.
  const models = p.models && draft.model && !p.models.includes(draft.model) ? [draft.model, ...p.models] : p.models;
  return (
    <form className="cn-form" onSubmit={(event) => { event.preventDefault(); if (ready) p.onSave(); else if (!claude && p.models === null) p.onModels(); }}>
      <div className="cn-field">
        <label htmlFor="cn-ai-provider">Which AI</label>
        <select id="cn-ai-provider" className="cn-in" value={draft.provider} disabled={busy}
          onChange={(event) => { const value = event.target.value as AdminAiProvider; p.onProvider(value); }}>
          {PROVIDERS.map((one) => <option key={one.id} value={one.id}>{one.label}</option>)}
        </select>
        <span className="cn-help">{claude ? 'Whatever you turn on is sent to Anthropic, which charges for each use.' : 'Ollama and LM Studio run on your own computer.'}</span>
      </div>
      {claude ? (
        <div className="cn-field">
          <label htmlFor="cn-ai-key">API key</label>
          {p.replacing ? (
            <>
              <input id="cn-ai-key" className="cn-in cn-dots" type="password" autoComplete="new-password" spellCheck={false} value={draft.key} disabled={busy}
                onChange={(event) => { const { value } = event.target; p.onField('key', value); }} />
              <span className="cn-help">Never shown again after you save.</span>
            </>
          ) : (
            <div className="cn-in" id="cn-ai-key">
              <span className="cn-keyset">Key is set</span>
              <button className="cn-replace" type="button" onClick={() => p.onReplace()}>Replace</button>
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="cn-field">
            <label htmlFor="cn-ai-url">Address</label>
            <input id="cn-ai-url" className="cn-in" type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder={`http://192.168.1.20:${port}`} value={draft.url} disabled={busy}
              onChange={(event) => { const { value } = event.target; p.onField('url', value); }} />
            <span className="cn-help">The computer running {name}, as this server reaches it.</span>
          </div>
          <div className="cn-field">
            <label htmlFor="cn-ai-model">Model</label>
            {models ? (
              <>
                <select id="cn-ai-model" className="cn-in" value={draft.model} disabled={busy}
                  onChange={(event) => { const { value } = event.target; p.onField('model', value); }}>
                  {draft.model ? null : <option value="">Choose a model</option>}
                  {models.map((one) => <option key={one} value={one}>{one}</option>)}
                </select>
                <span className="cn-help">The models installed in your {name}.</span>
              </>
            ) : (
              <button id="cn-ai-model" className="btn btn-secondary" type="button" disabled={busy || !draft.url.trim()} onClick={() => p.onModels()}>
                {p.busy === 'models' ? 'Looking\u2026' : 'Find the models'}
              </button>
            )}
          </div>
        </>
      )}
      {claude && p.blocked ? <Problem title="Still needed" problem={`${p.blocked} Restart ${houseWords().house.name} after you change it.`} /> : null}
      {p.replacesEnv ? <p className="cn-aside">Once this is saved, the Claude key in .env is no longer used for study questions.</p> : null}
      {p.answer ? <AiAnswerView answer={p.answer} /> : null}
      {p.busy === 'test' ? <p className="cn-aside" role="status">Asking {name}. A model that is not loaded yet can take a minute or two.</p> : null}
      <div className="cn-actions">
        <button className="btn" type="submit" disabled={busy || !ready}>{p.busy === 'save' ? 'Saving\u2026' : 'Save'}</button>
        <button className="btn btn-secondary" type="button" disabled={busy || !ready} onClick={() => p.onTest()}>{p.busy === 'test' ? 'Testing\u2026' : 'Test'}</button>
        <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => p.onCancel()}>Cancel</button>
      </div>
    </form>
  );
}

// ── the card ────────────────────────────────────────────────────────────────

export function AiHelperConnection({ connection, secrets, onChanged, children }: {
  connection: AdminConnection & { ai: AdminAiHelper };
  secrets: AdminImmichSetup;
  onChanged: () => void;
  children: (parts: AiHelperParts) => ReactNode;
}) {
  const helper = connection.ai;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<AiDraft>({ provider: 'ollama', url: '', model: '', key: '' });
  const [models, setModels] = useState<string[] | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [answer, setAnswer] = useState<AdminAiAnswer | string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState<'models' | 'test' | 'save' | null>(null);
  // Set at the tap, so a second tap before the next draw sends nothing.
  const sending = useRef(false);

  async function run(what: 'models' | 'test' | 'save', work: () => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(what);
    setAnswer(null);
    try {
      await work();
    } catch (error) {
      setAnswer(failure(error));
    } finally {
      sending.current = false;
      setBusy(null);
    }
  }
  /** The first model is chosen when none is yet. */
  async function readModels(provider: AdminAiProvider, url: string) {
    if (provider === 'claude') return;
    const read = await api.adminAiModels({ provider, url: url.trim() });
    if (!read.ok) { setAnswer(read); return; }
    setModels(read.models);
    setDraft((prev) => ({ ...prev, model: prev.model || read.models[0]! }));
  }
  function setUp() {
    const provider = helper.source === 'page' ? helper.provider! : 'ollama';
    const url = connection.address ?? '';
    setDraft({ provider, url, model: helper.model ?? '', key: '' });
    setModels(null);
    setReplacing(!helper.key_saved || helper.needs_key);
    setAnswer(null);
    setRemoving(false);
    setOpen(true);
    if (provider !== 'claude' && url) void run('models', () => readModels(provider, url));
  }
  function close() {
    setDraft((prev) => ({ ...prev, key: '' }));
    setAnswer(null);
    setOpen(false);
  }
  const saved = (): AdminAiChoice =>
    helper.provider === 'claude' ? { provider: 'claude' } : { provider: helper.provider!, url: connection.address!, model: helper.model! };

  if (open) {
    const choice = aiChoice(draft, replacing);
    return children({
      facts: [],
      pill: helper.source ? undefined : 'Not set up',
      body: (
        <AiFormView draft={draft} models={models} replacing={replacing} blocked={claudeBlocked(secrets)} replacesEnv={helper.source === 'env'} answer={answer} busy={busy}
          onProvider={(provider) => {
            // Another AI is another server: its address and models are its own.
            const back = provider === helper.provider;
            setDraft((prev) => ({ ...prev, provider, url: back ? connection.address ?? '' : '', model: back ? helper.model ?? '' : '' }));
            setModels(null);
            setAnswer(null);
          }}
          onField={(field, value) => {
            setDraft((prev) => (field === 'url' ? { ...prev, url: value, model: '' } : { ...prev, [field]: value }));
            if (field === 'url') setModels(null);
            setAnswer(null);
          }}
          onReplace={() => setReplacing(true)}
          onModels={() => void run('models', () => readModels(draft.provider, draft.url))}
          onTest={() => void run('test', async () => { if (choice) setAnswer(await api.adminAiTest(choice)); })}
          onSave={() => void run('save', async () => {
            if (!choice) return;
            const result = await api.adminAiSave(choice);
            if (!result.ok) { setAnswer(result); return; }
            close();
            onChanged();
          })}
          onCancel={close} />
      ),
    });
  }
  return children({
    pill: helper.needs_key ? 'Needs a key' : undefined,
    body: (
      <AiHomeView helper={helper} problem={connection.problem} answer={answer} busy={busy !== null} testing={busy === 'test'} removing={removing}
        onSetUp={setUp}
        onUse={(use, on) => void run('save', async () => { await api.adminAiUses({ [use]: on }); onChanged(); })}
        onTest={() => void run('test', async () => setAnswer(await api.adminAiTest(saved())))}
        onRemove={() => { setAnswer(null); setRemoving(true); }}
        onKeep={() => setRemoving(false)}
        onConfirmRemove={() => void run('save', async () => { await api.adminAiRemove(); setRemoving(false); onChanged(); })} />
    ),
  });
}
