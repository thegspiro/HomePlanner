import { useEffect, useRef, useState } from 'react';
import { api, call, type StudyOptions, type StudyOptionsChange, type StudyOptionsReply } from '../../api.ts';
import { kept } from '../../kept.ts';
import { goTo, REMEMBRALL_PATHS } from './paths.ts';
import { byKids, words as houseWords } from '../../words.ts';

/**
 * Deck options (P8b): Anki's deck-options page with Anki's section and field names
 * (Daily Limits, New Cards, Lapses, FSRS, Burying, Advanced; ISC-40), plus the Burrow's one
 * addition inside Daily Limits, each person's own new-cards number on this deck (ISC-44, AB-52).
 *
 * Parents only (ISC-93): anyone else is told so and sees no control. A box that cannot be saved
 * gets a dashed rule and a line saying what it needs, and Save is off; nothing is told by colour.
 * Save sends the deck's changed options in one PATCH and each changed person's number to the path
 * the server gave for her.
 */

const NUMBERS = ['new_per_day', 'reviews_per_day', 'leech_threshold', 'desired_retention', 'max_interval_days'] as const;
const STEPS = ['learning_steps', 'relearning_steps'] as const;
const FLAGS = ['bury_new', 'bury_reviews', 'bury_interday'] as const;
type NumberKey = (typeof NUMBERS)[number];
type StepsKey = (typeof STEPS)[number];
type FlagKey = (typeof FLAGS)[number];

export type OptionsDraft = Record<NumberKey | StepsKey, string> &
  Record<FlagKey, boolean> & { leech_action: StudyOptions['leech_action']; people: Record<string, string> };

/** Steps in Anki's words: minutes as 1m, 10m, 1h, 1d; under a minute as seconds. */
export function stepsText(minutes: number[]): string {
  return minutes
    .map((m) => (m < 1 ? `${Math.round(m * 60)}s` : m % 1440 === 0 ? `${m / 1440}d` : m % 60 === 0 ? `${m / 60}h` : `${m}m`))
    .join(' ');
}

const UNIT: Record<string, number> = { s: 1 / 60, m: 1, h: 60, d: 1440 };
/** "1m 10m" back to minutes; undefined when it does not read as steps. */
export function readSteps(raw: string): number[] | undefined {
  const words = raw.trim().split(/\s+/).filter(Boolean);
  const out: number[] = [];
  for (const w of words) {
    const m = /^(\d+(?:\.\d+)?)([smhd])$/.exec(w);
    if (!m) return undefined;
    const minutes = Number(m[1]) * UNIT[m[2]!]!;
    if (!(minutes > 0 && minutes <= 525_600)) return undefined;
    out.push(minutes);
  }
  return out.length <= 20 ? out : undefined;
}

const whole = (lo: number, hi: number) => (raw: string) => (/^\d+$/.test(raw.trim()) && Number(raw) >= lo && Number(raw) <= hi ? Number(raw) : undefined);

/** Each box, Anki's bounds (the server's `checkOptions`), and what it says when it cannot be saved. */
export const CHECKS: Record<NumberKey | StepsKey, { read: (raw: string) => number | number[] | undefined; say: string }> = {
  new_per_day: { read: whole(0, 9999), say: 'Needs a whole number, 0 or more' },
  reviews_per_day: { read: whole(0, 9999), say: 'Needs a whole number, 0 or more' },
  leech_threshold: { read: whole(1, 99), say: 'Needs a whole number from 1 to 99' },
  desired_retention: {
    read: (raw) => (/^\d*\.?\d+$/.test(raw.trim()) && Number(raw) >= 0.7 && Number(raw) <= 0.99 ? Number(raw) : undefined),
    say: 'Needs a number from 0.70 to 0.99',
  },
  max_interval_days: { read: whole(1, 36500), say: 'Needs a whole number of days from 1 to 36500' },
  learning_steps: { read: readSteps, say: 'Needs steps like 1m 10m' },
  relearning_steps: { read: readSteps, say: 'Needs steps like 10m' },
};

/** A person's box: blank is the deck's number, else a whole number from 0 to 9999. */
const personValue = (raw: string): number | null | undefined => (raw.trim() === '' ? null : whole(0, 9999)(raw) as number | undefined);

export function draftOf(r: StudyOptionsReply): OptionsDraft {
  const o = r.options;
  return {
    new_per_day: String(o.new_per_day),
    reviews_per_day: String(o.reviews_per_day),
    leech_threshold: String(o.leech_threshold),
    desired_retention: o.desired_retention.toFixed(2),
    max_interval_days: String(o.max_interval_days),
    learning_steps: stepsText(o.learning_steps),
    relearning_steps: stepsText(o.relearning_steps),
    bury_new: o.bury_new,
    bury_reviews: o.bury_reviews,
    bury_interday: o.bury_interday,
    leech_action: o.leech_action,
    people: Object.fromEntries(r.people.map((p) => [p.id, p.own_new_per_day === null ? '' : String(p.own_new_per_day)])),
  };
}

export type OptionsSave = {
  change: StudyOptionsChange;
  limits: Array<{ person: string; method: 'PUT'; path: string; value: number | null }>;
};

/** What Save would send, or the boxes that stop it. */
export function optionsSave(r: StudyOptionsReply, d: OptionsDraft): OptionsSave | { bad: string[] } {
  const bad: string[] = [];
  const change: Record<string, unknown> = {};
  for (const key of [...NUMBERS, ...STEPS]) {
    const value = CHECKS[key].read(d[key]);
    if (value === undefined) bad.push(key);
    else if (JSON.stringify(value) !== JSON.stringify(r.options[key])) change[key] = value;
  }
  for (const key of FLAGS) if (d[key] !== r.options[key]) change[key] = d[key];
  if (d.leech_action !== r.options.leech_action) change.leech_action = d.leech_action;
  const limits: OptionsSave['limits'] = [];
  for (const p of r.people) {
    const value = personValue(d.people[p.id] ?? '');
    if (value === undefined) bad.push(`person:${p.id}`);
    else if (value !== p.own_new_per_day) limits.push({ person: p.id, method: p.limit.method, path: p.limit.path, value });
  }
  return bad.length ? { bad } : { change: change as StudyOptionsChange, limits };
}

export type SaveState = 'clean' | 'dirty' | 'sending' | 'saved' | 'failed';

export type DeckOptionsViewProps = {
  reply: StudyOptionsReply;
  draft: OptionsDraft;
  state: SaveState;
  go: (to: string) => void;
  onField: (key: keyof OptionsDraft, value: string | boolean) => void;
  onPerson: (id: string, value: string) => void;
  onSave: () => void;
};

const STATUS: Record<SaveState, string> = { clean: '', dirty: 'Not saved', sending: 'Saving', saved: 'Saved.', get failed() { return `Not saved: that did not reach ${houseWords().house.mid}. Try again.`; } };

function Back({ go }: { go: (to: string) => void }) {
  const decks = REMEMBRALL_PATHS.decks();
  return (
    <a className="ak-link ak-back" href={decks} onClick={goTo(go, decks)}>Decks</a>
  );
}

/** What deck options shows; pure, so the tests render it from a real server payload. */
export function DeckOptionsView(p: DeckOptionsViewProps) {
  const { reply, draft } = p;
  const deck = reply.deck.name;
  if (!reply.may_change) {
    return (
      <section className="ak-page" aria-label={`Options for ${deck}`}>
        <div className="ak-page-head">
          <Back go={p.go} />
          <h1 className="ak-page-title">Options for {deck}</h1>
        </div>
        <section className="card ak-refuse">
          <p className="ak-tag">Parents only</p>
          <p className="ak-refuse-line">{byKids("Only Daddy or Mommy can change a deck's options.", "Only a Keeper can change a deck's options.")}</p>
          <p className="meta">Your pace on {deck} is set by a parent.</p>
        </section>
      </section>
    );
  }
  const verdict = optionsSave(reply, draft);
  const bad = new Set('bad' in verdict ? verdict.bad : []);
  const deckNew = CHECKS.new_per_day.read(draft.new_per_day) ?? reply.options.new_per_day;
  const field = (key: NumberKey | StepsKey, label: string, extra: { steps?: boolean; decimal?: boolean } = {}) => (
    <div className={`ak-field${bad.has(key) ? ' is-bad' : ''}`}>
      <label htmlFor={`do-${key}`}>{label}</label>
      <input
        className={`ak-input${extra.steps ? ' steps' : ''}`}
        id={`do-${key}`}
        type={extra.steps ? 'text' : 'number'}
        inputMode={extra.steps ? undefined : extra.decimal ? 'decimal' : 'numeric'}
        step={extra.decimal ? 0.01 : extra.steps ? undefined : 1}
        autoComplete="off"
        value={draft[key]}
        aria-describedby={bad.has(key) ? `do-${key}-err` : undefined}
        onChange={(e) => p.onField(key, e.target.value)}
      />
      {bad.has(key) && <p className="meta ak-field-note do-err" id={`do-${key}-err`}>{CHECKS[key].say}</p>}
    </div>
  );
  const flag = (key: FlagKey, label: string) => (
    <div className="ak-field">
      <label htmlFor={`do-${key}`}>{label}</label>
      <span className="do-onoff">
        <span className="do-word">{draft[key] ? 'On' : 'Off'}</span>
        <input className="ak-check" id={`do-${key}`} type="checkbox" checked={draft[key]} onChange={(e) => p.onField(key, e.target.checked)} />
      </span>
    </div>
  );
  const status = bad.size > 0 ? 'Fix the marked box' : STATUS[p.state];
  return (
    <section className="ak-page" aria-label={`Options for ${deck}`}>
      <div className="ak-page-head">
        <Back go={p.go} />
        <h1 className="ak-page-title">Options for {deck}</h1>
      </div>
      <form
        className="ak-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          p.onSave();
        }}
      >
        {/* Locked while a Save is on its way: the reload after it would overwrite a change made then. */}
        <fieldset className="ak-fieldset" disabled={p.state === 'sending'}>
        <section className="card do-top" aria-label="Preset">
          <div className="do-preset">
            <label className="pvisually-hidden" htmlFor="do-preset">Preset</label>
            <select className="ak-select" id="do-preset" value={reply.options.preset_name} onChange={() => {}}>
              <option>{reply.options.preset_name}</option>
            </select>
            <span className="meta">used by 1 deck</span>
          </div>
          <div className="do-savebar">
            <p className="do-who"><span className="ak-tag">Parents only</span><span>Only parents can change these.</span></p>
            <span className="do-save">
              <span className="do-status" role="status">{status && <b>{status}</b>}</span>
              <button className="ak-btn primary" type="submit" disabled={bad.size > 0 || p.state === 'sending' || p.state === 'clean' || p.state === 'saved'}>Save</button>
            </span>
          </div>
        </section>

        <section className="card ak-section" aria-labelledby="do-s-daily">
          <h2 id="do-s-daily">Daily Limits</h2>
          {field('new_per_day', 'New cards/day')}
          {field('reviews_per_day', 'Maximum reviews/day')}
          <div className="do-people-head">
            <p className="do-people-title">This person's new cards/day <span className="ak-tag">{houseWords().house.bare}</span></p>
            <p className="meta">A number here is for that person on {deck} only. Left blank, they get the deck's <b>{deckNew}</b>.</p>
          </div>
          {reply.people.map((person) => {
            const raw = draft.people[person.id] ?? '';
            const value = personValue(raw);
            const id = `do-person-${person.id}`;
            return (
              <div key={person.id} className={`ak-field do-person${value === undefined ? ' is-bad' : value !== null ? ' is-own' : ''}`}>
                <label htmlFor={id} className="do-name">
                  {person.name}
                  {person.parent && <small>parent</small>}
                </label>
                <input className="ak-input" id={id} type="number" inputMode="numeric" min={0} max={9999} step={1} value={raw} onChange={(e) => p.onPerson(person.id, e.target.value)} />
                <p className="meta ak-field-note">
                  <span className="do-state">
                    {value === undefined ? 'Needs a whole number, 0 or more' : value === null ? `Deck default: ${deckNew} a day` : `Own number: ${value} a day (deck: ${deckNew})`}
                  </span>
                  {raw !== '' && (
                    <button className="ak-link" type="button" aria-label={`Use deck default for ${person.name}`} onClick={() => p.onPerson(person.id, '')}>
                      Use deck default
                    </button>
                  )}
                </p>
              </div>
            );
          })}
          {reply.people.length === 0 && <p className="meta do-foot">Nobody studies {deck} yet.</p>}
        </section>

        <section className="card ak-section" aria-labelledby="do-s-new">
          <h2 id="do-s-new">New Cards</h2>
          {field('learning_steps', 'Learning steps', { steps: true })}
        </section>

        <section className="card ak-section" aria-labelledby="do-s-lapses">
          <h2 id="do-s-lapses">Lapses</h2>
          {field('relearning_steps', 'Relearning steps', { steps: true })}
          {field('leech_threshold', 'Leech threshold')}
          <div className="ak-field">
            <label htmlFor="do-leech_action">Leech action</label>
            <select className="ak-select" id="do-leech_action" value={draft.leech_action} onChange={(e) => p.onField('leech_action', e.target.value)}>
              <option value="tag">Tag Only</option>
              <option value="suspend">Suspend Card</option>
            </select>
          </div>
        </section>

        <section className="card ak-section" aria-labelledby="do-s-fsrs">
          <h2 id="do-s-fsrs">FSRS</h2>
          <div className="ak-field">
            <span className="ak-field-label">FSRS</span>
            <span className="do-value">On</span>
          </div>
          {field('desired_retention', 'Desired retention', { decimal: true })}
        </section>

        <section className="card ak-section" aria-labelledby="do-s-bury">
          <h2 id="do-s-bury">Burying</h2>
          {flag('bury_new', 'Bury new siblings')}
          {flag('bury_reviews', 'Bury review siblings')}
          {flag('bury_interday', 'Bury interday learning siblings')}
        </section>

        <section className="card ak-section" aria-labelledby="do-s-adv">
          <h2 id="do-s-adv">Advanced</h2>
          {field('max_interval_days', 'Maximum interval')}
        </section>
        </fieldset>
      </form>
    </section>
  );
}

export function DeckOptions({ slug, go }: { slug: string; go: (to: string) => void }) {
  // One seed for both: the draft starts as the remembered reply's, and the fresh load replaces the two together.
  const [seeded] = useState<StudyOptionsReply | null>(() => kept(() => api.studyOptions(slug)) ?? null);
  const [reply, setReply] = useState<StudyOptionsReply | null>(seeded);
  const [draft, setDraft] = useState<OptionsDraft | null>(() => (seeded ? draftOf(seeded) : null));
  const [state, setState] = useState<SaveState>('clean');
  const [loadFailed, setLoadFailed] = useState(false);
  const live = useRef(true);

  function load() {
    setLoadFailed(false);
    return api.studyOptions(slug).then(
      (next) => {
        if (!live.current) return;
        setReply(next);
        setDraft(draftOf(next));
      },
      (error: unknown) => {
        if (live.current) setLoadFailed(true);
        throw error;
      },
    );
  }

  useEffect(() => {
    live.current = true;
    load().catch(() => {});
    return () => {
      live.current = false;
    };
  }, [slug]);

  async function save() {
    if (!reply || !draft || state === 'sending') return;
    const plan = optionsSave(reply, draft);
    if ('bad' in plan) return;
    setState('sending');
    try {
      if (Object.keys(plan.change).length) await api.studySetOptions(slug, plan.change);
      for (const l of plan.limits) await call(l.path, { method: l.method, body: JSON.stringify({ new_per_day: l.value }) });
      await load();
      if (live.current) setState('saved');
    } catch {
      if (live.current) setState('failed');
    }
  }

  if (!reply || !draft) {
    return (
      <section className="ak-page" aria-label="Deck options">
        {loadFailed ? (
          <p className="ak-failed" role="alert">
            The deck's options did not load.{' '}
            <button className="ak-link" type="button" onClick={() => void load().catch(() => {})}>Try again</button>
          </p>
        ) : (
          <p className="ak-loading" role="status">Opening the deck's options</p>
        )}
      </section>
    );
  }
  return (
    <DeckOptionsView
      reply={reply}
      draft={draft}
      state={state}
      go={go}
      onField={(key, value) => {
        setDraft({ ...draft, [key]: value });
        setState('dirty');
      }}
      onPerson={(id, value) => {
        setDraft({ ...draft, people: { ...draft.people, [id]: value } });
        setState('dirty');
      }}
      onSave={() => void save()}
    />
  );
}
