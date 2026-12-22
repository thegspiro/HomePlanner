/**
 * THE KEEPER'S DESK — Connections, one adult's Vikunja card (design
 * docs/superpowers/specs/2026-12-22-vikunja-two-way-design.md; approved mockup 2026-12-22).
 *
 * Two steps: the address and an API token made in that person's own Vikunja, then the projects to show and the one new
 * tasks go to. The server checks the token against Vikunja before saving it and never sends it back; what was typed
 * leaves this page as soon as it is saved.
 */
import { useRef, useState, type ReactNode } from 'react';
import {
  api, type AdminConnection, type AdminImmichSetup, type AdminVikunja, type AdminVikunjaProject, type AdminVikunjaTest,
} from '../api.ts';
import { words as houseWords } from '../words.ts';

const GUIDE = 'https://github.com/thegspiro/HomePlanner/blob/main/docs/VIKUNJA-SETUP.md';

/** What the card holds under its heading and facts. `pill` stands in for the state's own word. */
export type VikunjaParts = { body: ReactNode; pill?: string; state?: AdminConnection['state']; facts?: AdminConnection['facts'] };

const failure = (error: unknown): string => (error instanceof Error ? error.message : 'The Keeper\u2019s Desk did not answer.');
const Problem = ({ title = 'What\u2019s wrong', problem }: { title?: string; problem: string }) => (
  <p className="cn-problem" role="alert"><b>{title}</b><br />{problem}</p>
);
const Guide = () => <a className="btn btn-quiet" href={GUIDE} target="_blank" rel="noreferrer">Setup guide</a>;
const count = (n: number) => `${n} ${n === 1 ? 'project' : 'projects'}`;

/** Why a token cannot be saved here yet, or null. */
export function tokenBlocked(setup: Pick<AdminImmichSetup, 'secretsReady' | 'secretKeySet'>): string | null {
  if (setup.secretsReady) return null;
  return setup.secretKeySet
    ? 'BURROW_SECRET_KEY is set but not valid: it must be at least 32 bytes, base64 or hex.'
    : 'Set BURROW_SECRET_KEY in .env to connect Vikunja here.';
}

const SCOPES = ['tasks:read_all', 'tasks:read_one', 'tasks:create', 'tasks:update', 'tasks:delete', 'projects:read_all', 'projects:read_one', 'tasks_assignees:create', 'other:user'];

/** Vikunja's own API Tokens page with the needed permissions already ticked, once an address is typed; null before. */
export function tokenPage(address: string): string | null {
  try {
    const url = new URL(address.trim());
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null;
    const base = `${url.origin}${url.pathname}`.replace(/\/+$/, '').replace(/\/api(?:\/v\d+)?$/i, '');
    return `${base}/user/settings/api-tokens?${new URLSearchParams({ title: 'Family planner', scopes: SCOPES.join(',') })}`;
  } catch {
    return null;
  }
}

// ── the card at rest ────────────────────────────────────────────────────────

export type VikunjaHomeProps = {
  whose: AdminVikunja;
  state: AdminConnection['state'];
  problem: string | null;
  blocked: string | null;
  busy: boolean;
  trouble: string | null;
  removing: boolean;
  onConnect: () => void;
  onChoose: () => void;
  onRemove: () => void;
  onConfirmRemove: () => void;
  onKeep: () => void;
};

export function VikunjaHomeView(p: VikunjaHomeProps) {
  const { whose } = p;
  if (!whose.connected) {
    return (
      <>
        <p className="cn-how">Connect {whose.name}&rsquo;s own Vikunja with an API token. Each person connects their own.</p>
        {p.blocked ? <Problem title="Still needed" problem={`${p.blocked} Restart ${houseWords().house.name} after you change it.`} /> : null}
        <div className="cn-links">
          <button className="btn" type="button" disabled={p.busy || p.blocked !== null} onClick={() => p.onConnect()}>Connect {whose.name}&rsquo;s Vikunja</button>
          <Guide />
        </div>
      </>
    );
  }
  return (
    <>
      {p.problem ? <Problem problem={p.problem} /> : null}
      {p.trouble ? <Problem problem={p.trouble} /> : null}
      {p.blocked && whose.needs_token ? <Problem title="Still needed" problem={`${p.blocked} Restart ${houseWords().house.name} after you change it.`} /> : null}
      {p.state === 'live' ? <p className="cn-how">Connected. Tasks start moving between the two in the next update of {houseWords().house.name}.</p> : null}
      {p.removing ? (
        <div className="cn-confirm" role="alertdialog" aria-label={`Remove ${whose.name}'s Vikunja?`}>
          <span><b>Remove {whose.name}&rsquo;s Vikunja?</b><br />The token and the project choices are forgotten. No task is deleted, here or in Vikunja.</span>
          <div className="cn-actions">
            <button className="btn btn-danger" type="button" disabled={p.busy} onClick={() => p.onConfirmRemove()}>Remove it</button>
            <button className="btn btn-quiet" type="button" disabled={p.busy} onClick={() => p.onKeep()}>Keep it</button>
          </div>
        </div>
      ) : (
        <div className="cn-links">
          {whose.needs_token ? <button className="btn" type="button" disabled={p.busy || p.blocked !== null} onClick={() => p.onConnect()}>Enter the token again</button> : (
            <>
              <button className={p.state === 'waiting' ? 'btn' : 'btn btn-quiet'} type="button" disabled={p.busy} onClick={() => p.onChoose()}>{p.busy ? 'Reading projects…' : 'Choose projects'}</button>
              <button className="btn btn-quiet" type="button" disabled={p.busy} onClick={() => p.onConnect()}>Edit</button>
            </>
          )}
          <button className="btn btn-quiet btn-danger" type="button" disabled={p.busy} onClick={() => p.onRemove()}>Remove</button>
        </div>
      )}
    </>
  );
}

// ── step 1: the address and the token ───────────────────────────────────────

export type VikunjaFormProps = {
  whose: AdminVikunja;
  url: string;
  token: string;
  /** The token field is open: a first token, or Replace. */
  replacing: boolean;
  /** The address was filled in from another adult's. */
  from: string | null;
  result: AdminVikunjaTest | string | null;
  busy: boolean;
  onField: (field: 'url' | 'token', value: string) => void;
  onReplace: () => void;
  onTest: () => void;
  onNext: () => void;
  onCancel: () => void;
};

export function VikunjaFormView(p: VikunjaFormProps) {
  const prefix = `cn-vk-${p.whose.user_id}`;
  const page = tokenPage(p.url);
  const ready = p.url.trim() !== '' && (!p.replacing || p.token.trim() !== '');
  return (
    <form className="cn-form" onSubmit={(event) => { event.preventDefault(); p.onNext(); }}>
      <div className="cn-field">
        <label htmlFor={`${prefix}-url`}>Address</label>
        <input id={`${prefix}-url`} className="cn-in" type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="http://host:port" value={p.url}
          onChange={(event) => { const { value } = event.target; p.onField('url', value); }} />
        {p.from ? <span className="cn-help">Filled in from {p.from}&rsquo;s. Change it if {p.whose.name} uses another server.</span> : null}
      </div>
      <div className="cn-field">
        <label htmlFor={`${prefix}-token`}>API token</label>
        {p.replacing ? (
          <>
            <input id={`${prefix}-token`} className="cn-in cn-dots" type="password" autoComplete="new-password" spellCheck={false} value={p.token}
              onChange={(event) => { const { value } = event.target; p.onField('token', value); }} />
            <span className="cn-help">
              From {p.whose.name}&rsquo;s own Vikunja, under Settings, API Tokens. Give it these permissions: Tasks (read all, read one, create, update, delete),
              Projects (read all, read one), Tasks assignees (create) and Other (user). Never shown again after you save.
            </span>
            {page ? <p className="cn-aside"><a href={page} target="_blank" rel="noreferrer">Open that page with these permissions ticked</a>, signed in to Vikunja as {p.whose.name}.</p> : null}
          </>
        ) : (
          <div className="cn-in" id={`${prefix}-token`}>
            <span className="cn-keyset">Token is set</span>
            <button className="cn-replace" type="button" onClick={() => p.onReplace()}>Replace</button>
          </div>
        )}
      </div>
      {p.result === null ? null : typeof p.result === 'string' ? <Problem problem={p.result} />
        : p.result.ok ? <p className="cn-sent" role="status"><b>Test passed.</b> Signed in as {p.result.account}, with {count(p.result.projects)}.</p>
          : <Problem title="Test failed." problem={p.result.problem} />}
      <div className="cn-actions">
        <button className="btn" type="submit" disabled={p.busy || !ready}>{p.busy ? 'Asking Vikunja…' : 'Next: choose projects'}</button>
        <button className="btn btn-secondary" type="button" disabled={p.busy || !ready} onClick={() => p.onTest()}>Test</button>
        <button className="btn btn-quiet" type="button" disabled={p.busy} onClick={() => p.onCancel()}>Cancel</button>
      </div>
    </form>
  );
}

// ── step 2: the projects ────────────────────────────────────────────────────

/** Which projects are ticked, and where new tasks go. */
export type ProjectDraft = { on: number[]; target: number | null };

/** The target stays a ticked project that can be changed; without one, the first in the list. */
function settled(projects: readonly AdminVikunjaProject[], on: number[], target: number | null): ProjectDraft {
  const usable = projects.filter((one) => one.writable && on.includes(one.id));
  return { on, target: usable.some((one) => one.id === target) ? target : usable[0]?.id ?? null };
}
export const projectDraft = (projects: readonly AdminVikunjaProject[], target: number | null): ProjectDraft =>
  settled(projects, projects.filter((one) => one.on).map((one) => one.id), target);
export const projectToggled = (projects: readonly AdminVikunjaProject[], draft: ProjectDraft, id: number): ProjectDraft =>
  settled(projects, draft.on.includes(id) ? draft.on.filter((one) => one !== id) : [...draft.on, id], draft.target);

export function projectNote(project: AdminVikunjaProject, name: string): string {
  const who = project.shared_with.length ? `Shared with ${project.shared_with.join(' and ')}. A task shows for the person it is assigned to, or for you both.` : `Only ${name}`;
  return project.writable ? who : `${who.replace(/\.$/, '')}. Read only, so changes made here stay here.`;
}

export type VikunjaProjectsProps = {
  whose: AdminVikunja;
  projects: readonly AdminVikunjaProject[];
  draft: ProjectDraft;
  busy: boolean;
  trouble: string | null;
  onToggle: (id: number) => void;
  onTarget: (id: number) => void;
  onSave: () => void;
  onBack: () => void;
};

export function VikunjaProjectsView(p: VikunjaProjectsProps) {
  const targets = p.projects.filter((one) => one.writable && p.draft.on.includes(one.id));
  const selectId = `cn-vk-${p.whose.user_id}-target`;
  return (
    <form className="cn-choose" onSubmit={(event) => { event.preventDefault(); p.onSave(); }}>
      <p className="cn-how">Tick the projects whose tasks should show in the planner. Anything left out stays private to Vikunja.</p>
      {p.projects.length === 0 ? <p className="cn-how">This account has no projects yet. Make one in Vikunja first.</p> : null}
      <ul className="cn-picks">
        {p.projects.map((project) => (
          <li key={project.id}>
            <label className="cn-pick-head">
              <input type="checkbox" checked={p.draft.on.includes(project.id)} disabled={p.busy} onChange={() => p.onToggle(project.id)} />
              <span><b>{project.title}</b><small>{projectNote(project, p.whose.name)}</small></span>
            </label>
          </li>
        ))}
      </ul>
      {targets.length ? (
        <div className="cn-field">
          <label htmlFor={selectId}>Tasks {p.whose.name} adds in the planner go to</label>
          <select id={selectId} className="cn-in" value={p.draft.target ?? ''} disabled={p.busy}
            onChange={(event) => { const id = Number(event.target.value); p.onTarget(id); }}>
            {targets.map((one) => <option key={one.id} value={one.id}>{one.title}</option>)}
          </select>
        </div>
      ) : null}
      {p.trouble ? <Problem problem={p.trouble} /> : null}
      <div className="cn-actions">
        <button className="btn" type="submit" disabled={p.busy || p.draft.on.length === 0}>{p.busy ? 'Saving…' : 'Save projects'}</button>
        <button className="btn btn-quiet" type="button" disabled={p.busy} onClick={() => p.onBack()}>Back</button>
      </div>
    </form>
  );
}

// ── the card ────────────────────────────────────────────────────────────────

type Step = { at: 'home' } | { at: 'form' } | { at: 'projects'; projects: AdminVikunjaProject[] };

export function VikunjaConnection({ connection, secrets, onChanged, children }: {
  connection: AdminConnection & { vikunja: AdminVikunja };
  secrets: AdminImmichSetup;
  onChanged: () => void;
  children: (parts: VikunjaParts) => ReactNode;
}) {
  const whose = connection.vikunja;
  const [step, setStep] = useState<Step>({ at: 'home' });
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [result, setResult] = useState<AdminVikunjaTest | string | null>(null);
  const [draft, setDraft] = useState<ProjectDraft>({ on: [], target: null });
  const [trouble, setTrouble] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  // Set at the tap, so a second tap before the next draw sends nothing.
  const sending = useRef(false);

  async function run(work: () => Promise<void>, onError: (words: string) => void) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      onError(failure(error));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function openForm() {
    setUrl(connection.address ?? whose.suggested?.url ?? '');
    setToken('');
    setReplacing(!whose.connected || whose.needs_token);
    setResult(null);
    setTrouble(null);
    setRemoving(false);
    setStep({ at: 'form' });
  }
  function home() {
    setToken('');
    setTrouble(null);
    setStep({ at: 'home' });
  }
  /** Reads the projects and opens step 2, or says why not on the card. */
  async function openProjects() {
    const read = await api.adminVikunjaProjects(whose.user_id);
    if (!read.ok) { setTrouble(read.problem); setStep({ at: 'home' }); return; }
    setTrouble(null);
    setDraft(projectDraft(read.projects, read.new_project));
    setStep({ at: 'projects', projects: read.projects });
  }
  const entered = () => (replacing ? { url: url.trim(), token: token.trim() } : { url: url.trim() });

  if (step.at === 'form') {
    return children({
      state: connection.state,
      facts: [],
      body: (
        <VikunjaFormView whose={whose} url={url} token={token} replacing={replacing} result={result} busy={busy}
          from={!whose.connected && whose.suggested && url === whose.suggested.url ? whose.suggested.from : null}
          onField={(field, value) => { if (field === 'url') setUrl(value); else setToken(value); setResult(null); }}
          onReplace={() => setReplacing(true)}
          onTest={() => void run(async () => setResult(await api.adminVikunjaTest(whose.user_id, entered())), setResult)}
          onNext={() => void run(async () => {
            const saved = await api.adminVikunjaSave(whose.user_id, entered());
            if (!saved.ok) { setResult(saved); return; }
            setToken('');
            onChanged();
            await openProjects();
          }, setResult)}
          onCancel={home} />
      ),
    });
  }
  if (step.at === 'projects') {
    const { projects } = step;
    return children({
      state: 'waiting',
      pill: 'Choose projects',
      facts: [],
      body: (
        <VikunjaProjectsView whose={whose} projects={projects} draft={draft} busy={busy} trouble={trouble}
          onToggle={(id) => setDraft((prev) => projectToggled(projects, prev, id))}
          onTarget={(id) => setDraft((prev) => ({ ...prev, target: id }))}
          onSave={() => void run(async () => {
            const saved = await api.adminVikunjaChoose(whose.user_id, { projects: draft.on, new_project: draft.target });
            if (!saved.ok) {
              const again = await api.adminVikunjaProjects(whose.user_id);
              if (again.ok) {
                const still = draft.on.filter((id) => again.projects.some((one) => one.id === id));
                setDraft(projectDraft(again.projects.map((one) => ({ ...one, on: still.includes(one.id) })), draft.target));
                setStep({ at: 'projects', projects: again.projects });
              }
              setTrouble(saved.problem);
              return;
            }
            home();
            onChanged();
          }, setTrouble)}
          onBack={() => { home(); onChanged(); }} />
      ),
    });
  }
  return children({
    pill: connection.state === 'waiting' ? 'Almost there' : whose.needs_token ? 'Needs a token' : whose.trouble === 'offline' ? 'Offline' : undefined,
    body: (
      <VikunjaHomeView whose={whose} state={connection.state} problem={connection.problem} blocked={tokenBlocked(secrets)} busy={busy} trouble={trouble}
        removing={removing} onConnect={openForm}
        onChoose={() => void run(openProjects, setTrouble)}
        onRemove={() => { setTrouble(null); setRemoving(true); }}
        onKeep={() => setRemoving(false)}
        onConfirmRemove={() => void run(async () => {
          await api.adminVikunjaRemove(whose.user_id);
          setRemoving(false);
          onChanged();
        }, setTrouble)} />
    ),
  });
}
