import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import {
  api,
  formatStudiedToday,
  isRefusal,
  type ActivityLogPage,
  type ActivityOverview,
  type AdminBulkAction,
  type AdminIlluminator,
  type AdminOverview,
  type AdminPerson,
  type AdminPersonDraft,
  type HouseSettings,
  type Person,
  type AdminSession,
  type AgentToken,
  type AuditRow,
  type CopyworkAssignment,
  type CopyworkPassage,
  type CopyworkRep,
  type DayLoad,
  type Deck,
  type LadderPassage,
  type SchedulerPrefs,
  type ScopeOption,
  waitingLine,
} from '../api.ts';
import { afterSave, edited, editedField, readSince, saveLanded, shown, shownFields, type Edit, type FieldEdits } from '../draft.ts';
import { kept } from '../kept.ts';
import { Masthead, plural } from '../ui.tsx';
import { Icon } from '../icons.tsx';
import { GuidedSettings } from '../GuidedSettings.tsx';
import { KeeperMapArea } from './KeeperMap.tsx';
import { TasksKeeperArea } from './TasksKeeper.tsx';
import { MusicKeeperArea } from './Music.tsx';
import { PrinterKeeperArea } from './PrinterKeeper.tsx';
import { ConnectionsKeeperArea } from './ConnectionsKeeper.tsx';
import { PinChoice } from './HousePin.tsx';
import { inMemoryWords, memoryWords, byKids, words as houseWords } from '../words.ts';
import { MemorySetChoice } from './MemorySets.tsx';

type AdminView = 'people' | 'memory' | 'map' | 'tasks' | 'stats' | 'history' | 'keys' | 'music' | 'house' | 'printer' | 'connections';
type PersonForm = {
  name: string;
  username: string;
  glyph: string;
  role: AdminPerson['role'];
  birthday: string;
  blurb: string;
  sort: string;
  pronoun: 'her' | 'him';
  called: string;
  secret: string;
};
type SecretFlow = {
  step: 'type' | 'confirm' | 'revealed';
  id: string;
  name: string;
  secret: string;
};
type PendingBulk = { action: AdminBulkAction; deck?: string };
export type GuestModuleOption = { id: string; label: string };

const AREAS: { id: AdminView; label: string; note: string }[] = [
  { id: 'people', label: 'People & passwords', note: 'family and guests' },
  { id: 'memory', label: 'The Remembrall', note: 'study limits & decks' },
  { id: 'map', label: 'The Map', note: 'rooms & devices' },
  { id: 'music', label: 'Music', note: 'each person’s speaker' },
  { id: 'tasks', label: 'Tasks', note: 'everyone’s lists & habits' },
  { id: 'stats', label: 'Family activity', note: 'who did what lately' },
  { id: 'history', label: 'Sign-ins & history', note: 'devices & changes' },
  { id: 'keys', label: 'Access keys', note: 'for apps & AI agents' },
  { id: 'house', label: 'House', note: 'theme, children & memorizing' },
  { id: 'printer', label: 'Daily printout', note: 'slips each morning' },
  { id: 'connections', label: 'Connections', note: 'calendar, photos, house' },
];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * `/admin#bread` opens on the bread pane. Only an area that exists is honoured;
 * anything else lands where the desk has always opened.
 */
export function adminViewFromHash(hash: string): AdminView {
  const id = hash.replace(/^#/, '');
  return AREAS.some((area) => area.id === id) ? (id as AdminView) : 'people';
}

export function visibleScopeOptions(options: readonly ScopeOption[]): ScopeOption[] {
  return options.filter((option) => option.scope !== '*' && option.scope !== 'admin');
}

export function labelsForScopes(
  scopes: readonly string[],
  options: readonly ScopeOption[],
): string[] {
  const labels = new Map(options.map((option) => [option.scope, option.label]));
  return scopes.map((scope) => labels.get(scope) ?? 'permission no longer in use');
}

export function guestModuleOptions(options: readonly ScopeOption[]): GuestModuleOption[] {
  const scopes = new Set(options.map((option) => option.scope));
  return options.flatMap((option) => {
    const match = /^([^:]+):read$/.exec(option.scope);
    if (!match || match[1] === 'core' || option.family_only || !scopes.has(`${match[1]}:write`)) return [];
    return [{ id: match[1], label: option.label.replace(/\s+—\s+read$/, '') }];
  });
}

export function GuestAccessFields({
  person,
  modules,
  pending,
  onGrantChange,
  onStandingChange,
}: {
  person: AdminPerson;
  modules: readonly GuestModuleOption[];
  pending: boolean;
  onGrantChange: (moduleId: string, granted: boolean) => void;
  onStandingChange: (disabled: boolean) => void;
}) {
  const disabled = person.disabled_at !== null;
  return (
    <>
      <fieldset className="kd-scopes kd-guest-grants">
        <legend>What this guest can open</legend>
        {modules.map((module) => (
          <label key={module.id}>
            <input
              type="checkbox"
              value={module.id}
              checked={person.grants.includes(module.id)}
              disabled={pending}
              onChange={(event) => {
                const granted = event.currentTarget.checked;
                onGrantChange(module.id, granted);
              }}
            />
            <span>
              {module.label}
              <small>can view and make changes</small>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="kd-guest-standing">
        <div>
          <strong>{disabled ? 'This guest cannot sign in' : 'This guest can sign in'}</strong>
          <small>
            {disabled
              ? 'Their choices above are kept for when you turn sign-in back on.'
              : 'Turning this off signs them out everywhere right away.'}
          </small>
        </div>
        <button
          className="kd-button btn btn-quiet"
          type="button"
          disabled={pending}
          onClick={() => onStandingChange(!disabled)}
        >
          {disabled ? 'Let this guest sign in' : 'Turn off sign-in'}
        </button>
      </div>
    </>
  );
}

export function bulkConfirmation(
  action: AdminBulkAction,
  person: string,
  deckName?: string,
): string {
  switch (action) {
    case 'forget-deck':
      return `${person} starts the whole ${deckName ?? 'chosen'} deck over, as if every card were new. Their review history stays.`;
    case 'forget-all':
      return `${person} starts every Remembrall card over, as if it were new. Their review history stays.`;
    case 'unsuspend-all':
      return `Every card ${person} put away comes back into review. No other card changes.`;
    case 'clear-leeches':
      return `No card is marked tricky for ${person} any more. The cards keep their review dates.`;
    case 'unbury-all':
      return `Cards set aside for today can come up again now for ${person}, both the ones skipped with “Not today” and the ones held back automatically — every due date stays where it is.`;
  }
}

/**
 * How one rung of a verse's ladder reads on the Keeper's desk.
 *
 * Since Phase 28 there are no bars and no blockers: a verse is one row with
 * one level, so a rung is simply behind her, under her, or ahead of her. The
 * status is a pure function of the server's `status`, and nothing on this desk
 * can say "held back by" any more, because nothing holds anything back.
 */
export function ladderRungPresentation(
  rung: Pick<LadderPassage['rungs'][number], 'status'>,
): { className: string; status: string } {
  if (rung.status === 'done') {
    return { className: 'kd-ladder-rung-done', status: 'done' };
  }
  if (rung.status === 'current') {
    return { className: 'kd-ladder-rung-current', status: 'working on this' };
  }
  return { className: 'kd-ladder-rung-ahead', status: 'not yet' };
}

export function LadderRungRow({
  rung,
}: {
  rung: LadderPassage['rungs'][number];
}) {
  const presentation = ladderRungPresentation(rung);
  return (
    <li className={presentation.className}>
      <span>{rung.label}</span>
      <small>
        Level {rung.index} · {presentation.status}
      </small>
    </li>
  );
}

export function LadderPassageRow({ passage }: { passage: LadderPassage }) {
  return (
    <article className="kd-ladder-passage">
      <header>
        <div>
          <h3>{passage.reference}</h3>
          <p>{passage.deck.name}</p>
        </div>
        <strong>
          {passage.waiting_for ? waitingLine(passage.waiting_for) : (
            <>
              Level {passage.level} of {passage.max_level}
              {passage.level < passage.max_level ? ' · in progress' : ' · complete'}
            </>
          )}
        </strong>
      </header>
      <ol className="kd-ladder-rungs">
        {passage.rungs.map((rung) => (
          <LadderRungRow rung={rung} key={rung.index} />
        ))}
      </ol>
    </article>
  );
}

export function ageSince(value: string, at = Date.now()): string {
  const then = new Date(value).getTime();
  if (!Number.isFinite(then)) return 'unknown age';
  const seconds = Math.max(0, Math.floor((at - then) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return plural(hours, 'hour');
  return plural(Math.floor(hours / 24), 'day');
}

/** "5 minutes ago", but "just now" stays "just now" (never "just now ago"). */
const ageAgo = (value: string): string => { const age = ageSince(value); return age === 'just now' ? age : `${age} ago`; };

export function createDraftAfterNameChange<T extends { name: string; username: string }>(
  current: T,
  name: string,
): T {
  const previousSuggestion = suggestedUsername(current.name);
  const username =
    current.username === '' || current.username === previousSuggestion
      ? suggestedUsername(name)
      : current.username;
  return { ...current, name, username };
}

export function formatCopyworkDuration(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return '—';
  if (milliseconds < 1_000) return 'under a second';
  const seconds = Math.round(milliseconds / 1_000);
  if (seconds < 60) return `${seconds} sec`;
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest === 0 ? plural(hours, 'hour') : `${hours} hr ${rest} min`;
  }
  const remainder = seconds % 60;
  return remainder === 0 ? plural(minutes, 'minute') : `${minutes} min ${remainder} sec`;
}

export function copyworkWordsPerMinute(
  rep: Pick<CopyworkRep, 'chars' | 'duration_ms'>,
): number {
  if (rep.chars <= 0 || rep.duration_ms <= 0) return 0;
  return Math.round((rep.chars / 5) / (rep.duration_ms / 60_000));
}

function formatCopyworkMoment(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'unknown time';
  return date.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * After the Remembrall's switch (P10b; ISC-85, ISC-83) the old dials are gone from the
 * Desk: no guided-learning switch, no minutes, no verse ladders. A deck's options, its verse order
 * and a person's new cards a day live in the Remembrall itself, as they do in Anki.
 */
export function RemembrallMoved() {
  return (
    <section className="kd-section" aria-labelledby="kd-memory-heading">
      <div className="kd-section-head">
        <div>
          <p className="label">The Remembrall</p>
          <h1 id="kd-memory-heading">Decks live in the Remembrall now</h1>
        </div>
      </div>
      <div className="card kd-card">
        <p>
          Each deck's options, its verse order and one person's new cards a day are set from the
          Remembrall's deck list. Stats shows how everyone is doing.
        </p>
        <p>
          <a className="cta quiet" href="/remembrall">Open the deck list</a>{' '}
          <a className="cta quiet" href="/remembrall/stats">Open Stats</a>
        </p>
      </div>
    </section>
  );
}

export function Admin({ remembrall, go }: { remembrall?: Person['remembrall']; go?: (href: string) => void } = {}) {
  const [view, setView] = useState<AdminView>(() =>
    adminViewFromHash(typeof window === 'undefined' ? '' : window.location.hash),
  );
  const areasRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const strip = areasRef.current;
    const tile = strip?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!strip || !tile || strip.scrollWidth <= strip.clientWidth) return;
    const rail = strip.getBoundingClientRect();
    const selected = tile.getBoundingClientRect();
    const left = rail.left + strip.clientLeft;
    const right = left + strip.clientWidth;
    if (selected.left < left) strip.scrollLeft += selected.left - left;
    else if (selected.right > right) strip.scrollLeft += selected.right - right;
  }, [view]);

  return (
    <main className="touch wide kd-page">
      <Masthead title="The Keeper's Desk" sub="settings for the whole house" />
      <p style={{ margin: '0 0 var(--sp-3)' }}>
        <a className="cta quiet" href="/wall-settings">Kitchen wall settings</a>
      </p>
      <nav ref={areasRef} className="kd-areas" aria-label="Keeper's Desk areas">
        {AREAS.map((area) => (
          <button
            className="kd-area"
            type="button"
            key={area.id}
            data-area={area.id}
            aria-pressed={view === area.id}
            onClick={() => setView(area.id)}
          >
            <span>{area.label}</span>
            <small>{area.note}</small>
          </button>
        ))}
      </nav>

      <div className="kd-work">
        <div hidden={view !== 'people'}><PeopleArea /></div>
        <div hidden={view !== 'memory'}>{remembrall === 'decks' ? <RemembrallMoved /> : <RemembrallArea />}</div>
        <div hidden={view !== 'map'}><KeeperMapArea /></div>
        <div hidden={view !== 'music'}><MusicKeeperArea /></div>
        <div hidden={view !== 'tasks'}><TasksKeeperArea /></div>
        <div hidden={view !== 'stats'}><ActivityStatsArea /></div>
        <div hidden={view !== 'history'}><SessionsLogArea /></div>
        <div hidden={view !== 'keys'}><AgentKeysArea /></div>
        <div hidden={view !== 'house'}><HouseArea go={go} /></div>
        <div hidden={view !== 'printer'}><PrinterKeeperArea active={view === 'printer'} onConnections={() => setView('connections')} /></div>
        <div hidden={view !== 'connections'}><ConnectionsKeeperArea active={view === 'connections'} onOpenArea={setView} /></div>
      </div>
    </main>
  );
}

function activityWeekLabel(start: string): string {
  const date = new Date(`${start}T12:00:00.000Z`);
  return Number.isNaN(date.getTime())
    ? start
    : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function activityWeekFill(
  weeks: ActivityOverview['people'][number]['weeks'],
  selected: ActivityOverview['people'][number]['weeks'][number],
): number {
  const count = selected.reviews + selected.letters + selected.copywork + selected.map + selected.other;
  const busiest = Math.max(
    1,
    ...weeks.map((week) => week.reviews + week.letters + week.copywork + week.map + week.other),
  );
  return (count / busiest) * 100;
}

function ActivityStatsArea() {
  const [overview, setOverview] = useState<ActivityOverview | null>(() => kept(() => api.adminActivityOverview()) ?? null);
  const [page, setPage] = useState(1);
  // Each page is its own address, so the rows carry the page they were read for and show only under that page: from
  // the frame the number changes, another page's rows are never drawn under it, and a failed read leaves none up.
  const [pageLog, setPageLog] = useState<{ page: number; rows: ActivityLogPage } | null>(() => {
    const rows = kept(() => api.adminActivityLog(page, 25));
    return rows ? { page, rows } : null;
  });
  const log = pageLog?.page === page ? pageLog.rows : null;
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    api.adminActivityOverview()
      .then((result) => { if (current) setOverview(result); })
      .catch((error: unknown) => {
        if (!current) return;
        if (isRefusal(error)) setOverview(null);     // a refused page comes down; any other failure keeps it (ISC-94, ISC-36)
        setNotice(message(error));
      });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    let current = true;
    api.adminActivityLog(page, 25)
      .then((result) => { if (current) setPageLog({ page, rows: result }); })
      .catch((error: unknown) => {
        if (!current) return;
        if (isRefusal(error)) setPageLog(null);
        setNotice(message(error));
      });
    return () => { current = false; };
  }, [page]);

  return (
    <section className="kd-section kd-activity" aria-labelledby="kd-activity-heading">
      <div className="kd-section-head">
        <div>
          <p className="label">Family activity</p>
          <h1 id="kd-activity-heading">What everyone has been doing</h1>
        </div>
      </div>
      <p className="kd-activity-note">
        Activity for each of the last eight weeks. Each person’s bars compare with their own busiest week, not with each other.
      </p>
      {notice ? <p className="kd-notice" aria-live="polite">{notice}</p> : null}

      <div className="kd-activity-people">
        {overview === null ? <p className="meta">Loading activity…</p> : null}
        {overview?.people.map((person) => (
          <article className="card kd-card kd-activity-person" key={person.user_id}>
            <header>
              <span aria-hidden="true">{person.glyph}</span>
              <h2>{person.name}</h2>
            </header>
            <div
              className="kd-activity-weeks"
              aria-label={`${person.name}'s last eight weeks`}
              role="list"
            >
              {person.weeks.map((week) => {
                const count = week.reviews + week.letters + week.copywork + week.map + week.other;
                return (
                  <div
                    className="kd-activity-week"
                    key={week.start}
                    role="listitem"
                    aria-label={`Week of ${activityWeekLabel(week.start)}: ${count} ${count === 1 ? 'activity' : 'activities'}`}
                  >
                    <span>{activityWeekLabel(week.start)}</span>
                    <div className="kd-activity-track" aria-hidden="true">
                      <i
                        style={{ '--ad-activity-fill': `${activityWeekFill(person.weeks, week)}%` } as CSSProperties}
                      />
                    </div>
                    <strong>{count}</strong>
                  </div>
                );
              })}
            </div>
            <ul className="kd-activity-mix">
              <li><strong>{person.totals.reviews}</strong> cards studied</li>
              <li><strong>{Number(person.totals.minutes.toFixed(1))}</strong> study minutes</li>
              <li><strong>{person.totals.letters}</strong> letters</li>
              <li><strong>{person.totals.map}</strong> Map changes</li>
              <li><strong>{person.totals.other}</strong> other changes</li>
            </ul>
          </article>
        ))}
      </div>

      <section className="card kd-card kd-activity-log" aria-labelledby="kd-activity-log-heading">
        <div className="kd-card-title">
          <div>
            <p className="label">Recent activity</p>
            <h2 id="kd-activity-log-heading">Who did what</h2>
          </div>
        </div>
        {log === null ? <p className="meta">Loading recent activity…</p> : null}
        {log?.items.length === 0 ? <p className="meta">Nothing has been recorded yet.</p> : null}
        {log && log.items.length > 0 ? (
          <ol className="kd-activity-feed">
            {log.items.map((item) => (
              <li key={item.id}>
                <span aria-hidden="true">{item.glyph}</span>
                <p><strong>{item.name}</strong> {item.what}</p>
                <time dateTime={item.when}>{formatCopyworkMoment(item.when)}</time>
              </li>
            ))}
          </ol>
        ) : null}
        <div className="kd-actions">
          <button
            className="kd-button btn btn-quiet"
            type="button"
            disabled={page === 1}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
          >
            Newer
          </button>
          <span className="meta">Page {page}</span>
          <button
            className="kd-button btn btn-quiet"
            type="button"
            disabled={!log?.has_more}
            onClick={() => setPage((current) => current + 1)}
          >
            Older
          </button>
        </div>
      </section>
    </section>
  );
}

function PeopleRoster({
  people,
  pending,
  editingId,
  empty,
  onOpen,
}: {
  people: AdminPerson[] | null;
  pending: boolean;
  editingId: string | null;
  empty: string;
  onOpen: (person: AdminPerson) => void;
}) {
  if (people === null) return <p className="meta">Loading people…</p>;
  if (people.length === 0) return <p className="meta kd-roster-empty">{empty}</p>;
  return people.map((person) => {
    const disabled = person.disabled_at !== null;
    const state = disabled ? 'disabled' : person.locked ? 'locked' : 'ready';
    const detail = person.role === 'guest'
      ? `${person.grants.length} ${person.grants.length === 1 ? 'section' : 'sections'}`
      : person.role === 'admin' ? 'Keeper' : 'member';
    return (
      <button
        className="kd-person"
        type="button"
        key={person.id}
        disabled={pending}
        aria-pressed={editingId === person.id}
        onClick={() => onOpen(person)}
      >
        <span className="kd-person-glyph" aria-hidden="true">{person.glyph}</span>
        <span className="kd-person-copy">
          <strong>{person.name}</strong>
          <small>
            {detail}
          </small>
        </span>
        <span className={`kd-state ${state === 'ready' ? '' : 'kd-state-warn'}`}>
          {disabled ? 'sign-in off' : person.locked ? 'locked out' : person.has_secret ? 'can sign in' : 'no password'}
        </span>
      </button>
    );
  });
}

function PeopleArea() {
  const [people, setPeople] = useState<AdminPerson[] | null>(() => kept(() => api.adminPeople()) ?? null);
  const [scopeOptions, setScopeOptions] = useState<ScopeOption[]>(() => kept(() => api.adminScopes()) ?? []);
  const [editingId, setEditingId] = useState<string | null>(null);
  // Only the fields the grown-up changed are held, laid over the person's current row (draft.ts): a card opened on
  // the kept roster follows the fresh one in every field nobody touched, and no answer replaces a typed field.
  const [editFields, setEditFields] = useState<FieldEdits<PersonForm>>(null);
  const [adding, setAdding] = useState<PersonForm | null>(null);
  const [addConfirm, setAddConfirm] = useState(false);
  const [secretFlow, setSecretFlow] = useState<SecretFlow | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // An answer to a roster read sent before the last successful write here never lands: it is read again (draft.ts).
  const saves = useRef(0);
  const editGeneration = useRef(0);
  const pendingRef = useRef(false);

  function load() {
    readSince(saves, () => Promise.all([api.adminPeople(), api.adminScopes()]))
      .then(([rows, options]) => {
        setPeople(rows);
        setScopeOptions(options);
      })
      .catch((error: unknown) => {
        if (isRefusal(error)) {
          setPeople(null);
          setScopeOptions([]);
        }
        setNotice(message(error));
      });
  }

  useEffect(load, []);

  function openEdit(person: AdminPerson) {
    if (pendingRef.current) return;
    editGeneration.current += 1;
    setEditingId(person.id);
    setEditFields(null);
    setAdding(null);
    setAddConfirm(false);
    setSecretFlow(null);
    setNotice(null);
  }

  function changeEdit<K extends keyof PersonForm>(key: K, value: PersonForm[K]) {
    setEditFields((current) => editedField(current, key, value));
  }

  function changeAdd<K extends keyof PersonForm>(key: K, value: PersonForm[K]) {
    if (key === 'name') {
      setAdding((current) =>
        current ? createDraftAfterNameChange(current, value as PersonForm['name']) : current,
      );
      return;
    }
    setAdding((current) => current ? { ...current, [key]: value } : current);
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (!editingId || !edit || pendingRef.current) return;
    const requestGeneration = ++editGeneration.current;
    const sent = editFields;
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      const saved = await api.adminUpdatePerson(editingId, personDraft(edit));
      saveLanded(saves);
      setPeople((current) => current?.map((person) => person.id === saved.id ? saved : person) ?? null);
      if (editGeneration.current === requestGeneration) setEditFields((current) => afterSave(current, sent));
      setNotice(`${saved.name}'s details are saved.`);
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function unlock(person: AdminPerson) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      await api.adminUnlock(person.id);
      saveLanded(saves);
      setPeople((current) =>
        current?.map((row) => row.id === person.id ? { ...row, locked: false } : row) ?? null,
      );
      setNotice(`${person.name} can sign in again. Failed sign-in attempts from their devices were cleared too.`);
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function resetSecret() {
    if (!secretFlow || secretFlow.step !== 'confirm' || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      await api.adminResetSecret(secretFlow.id, secretFlow.secret);
      saveLanded(saves);
      setSecretFlow({ ...secretFlow, step: 'revealed' });
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function createPerson() {
    if (!adding || !addConfirm || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      const created = await api.adminCreatePerson({
        ...personDraft(adding),
        auth_kind: 'password',
        secret: adding.secret,
      });
      saveLanded(saves);
      setPeople((current) => current ? [...current, created].sort(personOrder) : [created]);
      setAdding(null);
      setAddConfirm(false);
      setSecretFlow({
        step: 'revealed',
        id: created.id,
        name: created.name,
        secret: adding.secret,
      });
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function changeGuestGrant(
    person: AdminPerson,
    moduleId: string,
    granted: boolean,
  ) {
    if (pendingRef.current) return;
    const selected = new Set(person.grants);
    if (granted) selected.add(moduleId);
    else selected.delete(moduleId);
    const grants = guestModuleOptions(scopeOptions)
      .filter((module) => selected.has(module.id))
      .map((module) => module.id);
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      const saved = await api.adminSetGrants(person.id, grants);
      saveLanded(saves);
      setPeople((current) =>
        current?.map((row) => row.id === saved.id ? saved : row) ?? null,
      );
      setNotice(`${saved.name} can now open Home and ${saved.grants.length || 'no'} other ${saved.grants.length === 1 ? 'section' : 'sections'}.`);
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function seeBurrowAs(person: AdminPerson) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      await api.impersonate(person.id);
      window.location.assign('/');
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function changeGuestStanding(person: AdminPerson, disabled: boolean) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      const saved = disabled
        ? await api.adminDisablePerson(person.id)
        : await api.adminEnablePerson(person.id);
      saveLanded(saves);
      setPeople((current) =>
        current?.map((row) => row.id === saved.id ? saved : row) ?? null,
      );
      setNotice(`${saved.name} ${disabled ? 'can no longer sign in' : 'can sign in again'}.`);
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  const editingPerson = people?.find((person) => person.id === editingId) ?? null;
  const edit = editingPerson ? shownFields(editFields, formFrom(editingPerson)) : null;
  const familyPeople = people?.filter((person) => person.role !== 'guest') ?? null;
  const guests = people?.filter((person) => person.role === 'guest') ?? null;
  const modules = guestModuleOptions(scopeOptions);

  if (secretFlow?.step === 'revealed') {
    return (
      <section className="kd-section" aria-labelledby="kd-people-heading">
        <div className="kd-section-head">
          <div>
            <p className="label">People & passwords</p>
            <h1 id="kd-people-heading">Everyone in the house</h1>
          </div>
        </div>
        {notice ? <p className="kd-notice" aria-live="polite">{notice}</p> : null}
        <SecretPanel
          flow={secretFlow}
          pending={pending}
          onChange={(secret) => setSecretFlow((current) => current ? { ...current, secret } : current)}
          onContinue={() => undefined}
          onConfirm={() => undefined}
          onBack={() => undefined}
          onDismiss={() => setSecretFlow(null)}
        />
      </section>
    );
  }

  return (
    <section className="kd-section" aria-labelledby="kd-people-heading">
      <div className="kd-section-head">
        <div>
          <p className="label">People & passwords</p>
          <h1 id="kd-people-heading">Everyone in the house</h1>
        </div>
        <button
          className="kd-button kd-button-primary btn"
          type="button"
          disabled={pending}
          onClick={() => {
            if (pendingRef.current) return;
            editGeneration.current += 1;
            const lastSort = Math.max(0, ...(people ?? []).map((person) => person.sort));
            setAdding(blankPerson(lastSort + 10));
            setEditingId(null);
            setEditFields(null);
            setSecretFlow(null);
            setAddConfirm(false);
          }}
        >
          Add a person
        </button>
      </div>

      {notice ? <p className="kd-notice" aria-live="polite">{notice}</p> : null}

      <div className="card kd-card kd-roster">
        <PeopleRoster
          people={familyPeople}
          pending={pending}
          editingId={editingId}
          empty="No people yet."
          onOpen={openEdit}
        />
      </div>

      <section className="card kd-card kd-guest-section" aria-labelledby="kd-guests-heading">
        <div className="kd-guest-head">
          <div>
            <p className="label">Visitors</p>
            <h2 id="kd-guests-heading">Guests</h2>
            <p>Guests see Home and only the sections you choose for them. Tap a guest to change what they can open.</p>
          </div>
          <button
            className="kd-button kd-button-primary btn"
            type="button"
            disabled={pending}
            onClick={() => {
              if (pendingRef.current) return;
              editGeneration.current += 1;
              const lastSort = Math.max(0, ...(people ?? []).map((person) => person.sort));
              setAdding(blankGuest(lastSort + 10));
              setEditingId(null);
              setEditFields(null);
              setSecretFlow(null);
              setAddConfirm(false);
            }}
          >
            Add a guest
          </button>
        </div>
        <div className="kd-roster">
          <PeopleRoster
            people={guests}
            pending={pending}
            editingId={editingId}
            empty="No guests yet."
            onOpen={openEdit}
          />
        </div>
      </section>

      {editingPerson && edit ? (
        <form className="card kd-card kd-form" onSubmit={saveEdit}>
          <div className="kd-card-title">
            <div>
              <p className="label">Edit a person</p>
              <h2>{editingPerson.name}</h2>
            </div>
            <button
              className="kd-close"
              type="button"
              aria-label="Close person editor"
              disabled={pending}
              onClick={() => {
                if (pendingRef.current) return;
                editGeneration.current += 1;
                setEditingId(null);
                setEditFields(null);
                setSecretFlow(null);
              }}
            >
              <Icon name="close" />
            </button>
          </div>
          <PersonFields
            value={edit}
            onChange={changeEdit}
            includeSecret={false}
            guest={editingPerson.role === 'guest'}
          />
          {editingPerson.role === 'guest' ? (
            <GuestAccessFields
              person={editingPerson}
              modules={modules}
              pending={pending}
              onGrantChange={(moduleId, granted) =>
                void changeGuestGrant(editingPerson, moduleId, granted)}
              onStandingChange={(disabled) =>
                void changeGuestStanding(editingPerson, disabled)}
            />
          ) : null}
          <div className="kd-actions">
            <button className="kd-button kd-button-primary btn" type="submit" disabled={pending}>
              {pending ? 'Saving…' : 'Save this person'}
            </button>
            <button
              className="kd-button btn btn-quiet"
              type="button"
              onClick={() =>
                setSecretFlow({
                  step: 'type',
                  id: editingPerson.id,
                  name: editingPerson.name,
                  secret: '',
                })
              }
            >
              Reset password
            </button>
            {editingPerson.role !== 'admin' && !editingPerson.disabled_at ? (
              <button
                className="kd-button btn btn-quiet"
                type="button"
                style={{ minHeight: 44 }}
                disabled={pending}
                onClick={() => void seeBurrowAs(editingPerson)}
              >
                See {houseWords().house.mid} as {editingPerson.name}
              </button>
            ) : null}
            {editingPerson.locked ? (
              <button className="kd-button btn btn-quiet" type="button" onClick={() => unlock(editingPerson)}>
                Unlock sign-in
              </button>
            ) : null}
          </div>
        </form>
      ) : null}

      {adding ? (
        <form
          className="card kd-card kd-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (adding.secret.length < 8) {
              setNotice('A password needs at least 8 characters.');
              return;
            }
            setAddConfirm(true);
          }}
        >
          <div className="kd-card-title">
            <div>
              <p className="label">{adding.role === 'guest' ? 'Add a guest' : 'Add a person'}</p>
              <h2>
                {addConfirm
                  ? `Add ${adding.name || 'this person'} to ${houseWords().house.name}?`
                  : adding.role === 'guest' ? 'A new guest' : 'A new person'}
              </h2>
            </div>
            <button
              className="kd-close"
              type="button"
              aria-label="Close new person form"
              onClick={() => { setAdding(null); setAddConfirm(false); }}
            >
              <Icon name="close" />
            </button>
          </div>
          {addConfirm ? (
            <>
              <p className="kd-confirm-copy">
                {adding.name} will be a {adding.role === 'admin' ? 'Keeper, who can change these settings' : adding.role} and will sign in with a password.
                The password is shown once more after they are added, and never again.
              </p>
              <div className="kd-actions">
                <button
                  className="kd-button kd-button-primary btn"
                  type="button"
                  disabled={pending}
                  onClick={createPerson}
                >
                  {pending ? 'Adding…' : `Yes, add ${adding.name}`}
                </button>
                <button className="kd-button btn btn-quiet" type="button" onClick={() => setAddConfirm(false)}>
                  Go back
                </button>
              </div>
            </>
          ) : (
            <>
              <PersonFields
                value={adding}
                onChange={changeAdd}
                includeSecret
                guest={adding.role === 'guest'}
              />
              <button className="kd-button kd-button-primary btn" type="submit">
                Continue
              </button>
            </>
          )}
        </form>
      ) : null}

      {secretFlow ? (
        <SecretPanel
          flow={secretFlow}
          pending={pending}
          onChange={(secret) => setSecretFlow((current) => current ? { ...current, secret } : current)}
          onContinue={() => {
            if (secretFlow.secret.length < 8) {
              setNotice('A password needs at least 8 characters.');
              return;
            }
            setSecretFlow({ ...secretFlow, step: 'confirm' });
          }}
          onConfirm={resetSecret}
          onBack={() => setSecretFlow({ ...secretFlow, step: 'type' })}
          onDismiss={() => setSecretFlow(null)}
        />
      ) : null}
    </section>
  );
}

export function PersonFields({
  value,
  onChange,
  includeSecret,
  guest,
}: {
  value: PersonForm;
  onChange: <K extends keyof PersonForm>(key: K, value: PersonForm[K]) => void;
  includeSecret: boolean;
  guest: boolean;
}) {
  return (
    <div className="kd-fields">
      <Field label="Name">
        <input value={value.name} required onChange={(event) => onChange('name', event.currentTarget.value)} />
      </Field>
      <Field label="Username">
        <input
          value={value.username}
          required
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => onChange('username', event.currentTarget.value)}
        />
      </Field>
      <Field label="Emoji or symbol shown by their name">
        <input value={value.glyph} required onChange={(event) => onChange('glyph', event.currentTarget.value)} />
      </Field>
      {guest ? null : (
        <>
          <Field label="Birthday">
            <input type="date" value={value.birthday} onChange={(event) => onChange('birthday', event.currentTarget.value)} />
          </Field>
          <Field label="Place in lists (lowest first)">
            <input type="number" value={value.sort} required onChange={(event) => onChange('sort', event.currentTarget.value)} />
          </Field>
          <Field label="Role">
            <select value={value.role} onChange={(event) => onChange('role', event.currentTarget.value as PersonForm['role'])}>
              <option value="member">Member</option>
              <option value="admin">Keeper (can change these settings)</option>
            </select>
          </Field>
          <Field label="Pronouns (used in the house prayer)">
            <select value={value.pronoun} onChange={(event) => onChange('pronoun', event.currentTarget.value as PersonForm['pronoun'])}>
              <option value="her">her (she)</option>
              <option value="him">him (he)</option>
            </select>
          </Field>
          <Field label={byKids('The kids call them', 'The kids call them (used when kids are on)')}>
            <input
              value={value.called}
              maxLength={24}
              placeholder="Daddy, Mommy"
              onChange={(event) => onChange('called', event.currentTarget.value)}
            />
          </Field>
          <Field label="A short description" wide>
            <textarea value={value.blurb} rows={3} onChange={(event) => onChange('blurb', event.currentTarget.value)} />
          </Field>
        </>
      )}
      {includeSecret ? (
        <Field label="First password · at least 8 characters" wide>
          <input
            type="password"
            minLength={8}
            required
            autoComplete="new-password"
            value={value.secret}
            onChange={(event) => onChange('secret', event.currentTarget.value)}
          />
        </Field>
      ) : null}
    </div>
  );
}

function SecretPanel({
  flow,
  pending,
  onChange,
  onContinue,
  onConfirm,
  onBack,
  onDismiss,
}: {
  flow: SecretFlow;
  pending: boolean;
  onChange: (secret: string) => void;
  onContinue: () => void;
  onConfirm: () => void;
  onBack: () => void;
  onDismiss: () => void;
}) {
  if (flow.step === 'revealed') {
    return (
      <aside className="card kd-card kd-reveal" role="status">
        <p className="label">Shown only once</p>
        <h2>{flow.name}'s new password</h2>
        <output className="kd-secret">{flow.secret}</output>
        <p className="meta">Write it down now. After you close this, {houseWords().house.name} cannot show it again.</p>
        <button className="kd-button kd-button-primary btn" type="button" onClick={onDismiss}>
          I saved it · close
        </button>
      </aside>
    );
  }
  return (
    <aside className="card kd-card kd-confirm">
      <p className="label">Reset password</p>
      <h2>{flow.step === 'type' ? `A new password for ${flow.name}` : `Change ${flow.name}'s password?`}</h2>
      {flow.step === 'type' ? (
        <>
          <label className="kd-field">
            <span>New password · at least 8 characters</span>
            <input
              type="password"
              minLength={8}
              required
              autoComplete="new-password"
              value={flow.secret}
              onChange={(event) => onChange(event.currentTarget.value)}
            />
          </label>
          <button className="kd-button kd-button-primary btn" type="button" onClick={onContinue}>
            Continue
          </button>
        </>
      ) : (
        <>
          <p className="kd-confirm-copy">
            The old password stops working immediately. The new one is shown once more on this screen.
          </p>
          <div className="kd-actions">
            <button className="kd-button kd-button-primary btn" type="button" disabled={pending} onClick={onConfirm}>
              {pending ? 'Changing…' : 'Yes, change the password'}
            </button>
            <button className="kd-button btn btn-quiet" type="button" onClick={onBack}>Go back</button>
          </div>
        </>
      )}
    </aside>
  );
}

function RemembrallArea() {
  const [overview, setOverview] = useState<AdminOverview[] | null>(() => kept(() => api.adminOverview()) ?? null);
  const [decks, setDecks] = useState<Deck[]>(() => kept(() => api.decks()) ?? []);
  // The person showing first is the one the effect below would pick from the same answer (its first row).
  const [selected, setSelected] = useState(() => overview?.[0]?.id ?? '');
  const [prefs, setPrefs] = useState<SchedulerPrefs | null>(() => {
    const user = selected;
    return user ? kept(() => api.prefs(user)) ?? null : null;
  });
  const [ladder, setLadder] = useState<LadderPassage[] | null>(() => (
    selected ? kept(() => api.ladder(selected))?.ladder ?? null : null
  ));
  // The scheduler set and the bulk deck hold only what the grown-up chose (draft.ts): the fields show this person's
  // server value, or the first deck, until then, so no read and no other dial's save replaces a choice.
  const [paramsEdit, setParamsEdit] = useState<Edit<string>>(null);
  const params = shown(paramsEdit, prefs?.params_id ?? '');
  const [pendingBulk, setPendingBulk] = useState<PendingBulk | null>(null);
  const [bulkDeckEdit, setBulkDeckEdit] = useState<Edit<string>>(null);
  // A chosen deck that is no longer on the shelf is not a choice any more.
  const bulkDeck = shown(
    bulkDeckEdit !== null && decks.some((deck) => deck.slug === bulkDeckEdit.value) ? bulkDeckEdit : null,
    decks[0]?.slug ?? '',
  );
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const selectedRef = useRef('');
  const savingRef = useRef(false);
  // An answer to a read sent before the last successful write here never lands: it is read again (draft.ts).
  const saves = useRef(0);

  function loadOverview() {
    readSince(saves, () => api.adminOverview())
      .then((rows) => {
        setOverview(rows);
        if (!selectedRef.current && rows[0]) {
          selectedRef.current = rows[0].id;
          setSelected(rows[0].id);
        }
      })
      .catch((error: unknown) => {
        if (isRefusal(error)) setOverview(null);     // a refused page comes down; any other failure keeps it (ISC-94, ISC-36)
        setNotice(message(error));
      });
  }

  useEffect(() => {
    loadOverview();
    api.decks()
      .then((rows) => {
        setDecks(rows);
      })
      .catch((error: unknown) => {
        if (isRefusal(error)) setDecks([]);
        setNotice(message(error));
      });
  }, []);

  useEffect(() => {
    if (!selected) {
      setPrefs(null);
      setLadder(null);
      return;
    }
    const user = selected;
    selectedRef.current = user;
    // No blanking here: the first visit's copy stays up until the answers replace it, and the picker (and the first
    // selection) have already put this person's copy, or nothing, in place before this runs (ISC-87, ISC-102).
    readSince(saves, () => api.prefs(user))
      .then((next) => {
        if (selectedRef.current !== user) return;
        setPrefs(next);
      })
      .catch((error: unknown) => {
        if (selectedRef.current !== user) return;
        if (isRefusal(error)) setPrefs(null);
        setNotice(message(error));
      });
    readSince(saves, () => api.ladder(selected))
      .then((result) => {
        if (selectedRef.current !== user) return;
        setLadder(result.ladder);
      })
      .catch((error: unknown) => {
        if (selectedRef.current !== user) return;
        if (isRefusal(error)) setLadder(null);
        setNotice(message(error));
      });
  }, [selected]);

  async function changePrefs(patch: Partial<Omit<SchedulerPrefs, 'user_id'>>, sent: Edit<string> = null) {
    if (!selected || savingRef.current) return;
    const user = selected;
    savingRef.current = true;
    setSaving(true);
    setNotice(null);
    try {
      const next = await api.setPrefs(patch, user);
      saveLanded(saves);
      if (selectedRef.current !== user) return;
      setPrefs(next);
      if (patch.params_id !== undefined) setParamsEdit((current) => afterSave(current, sent));
      setNotice(`${selectedPerson() ? `${selectedPerson()!.name}'s` : 'Those'} settings are saved.`);
      if (patch.gate_days === undefined) return;
      try {
        const ladderResult = await api.ladder(user);
        if (selectedRef.current !== user) return;
        setLadder(ladderResult.ladder);
      } catch {
        if (selectedRef.current !== user) return;
      }
    } catch (error) {
      if (selectedRef.current !== user) return;
      setNotice(message(error));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function runBulk() {
    if (!pendingBulk || !selected || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setNotice(null);
    try {
      const result = await api.adminBulk(selected, pendingBulk.action, pendingBulk.deck);
      saveLanded(saves);
      setNotice(`${plural(result.acted, 'card')} changed for ${selectedPerson()?.name ?? 'that person'}.`);
      setPendingBulk(null);
      loadOverview();
    } catch (error) {
      setNotice(message(error));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function selectedPerson() {
    return overview?.find((person) => person.id === selected);
  }

  const person = selectedPerson();
  const chosenDeck = decks.find((deck) => deck.slug === (pendingBulk?.deck ?? bulkDeck));

  return (
    <section className="kd-section" aria-labelledby="kd-memory-heading">
      <div className="kd-section-head">
        <div>
          <p className="label">The Remembrall</p>
          <h1 id="kd-memory-heading">Study settings, one person at a time</h1>
        </div>
      </div>
      {notice ? <p className="kd-notice" aria-live="polite">{notice}</p> : null}

      <div className="card kd-card kd-person-picker">
        <label className="kd-field">
          <span>Settings for</span>
          <select
            value={selected}
            disabled={saving}
            onChange={(event) => {
              if (savingRef.current) return;
              const user = event.currentTarget.value;
              selectedRef.current = user;
              // This person's copy if one is kept, otherwise nothing: never the last person's dials (ISC-87).
              const copy = kept(() => api.prefs(user));
              setPrefs(copy ?? null);
              setParamsEdit(null);
              setLadder(kept(() => api.ladder(user))?.ladder ?? null);
              setSelected(user);
            }}
          >
            {(overview ?? []).map((row) => <option value={row.id} key={row.id}>{row.name}</option>)}
          </select>
        </label>
      </div>

      {prefs && person ? (
        <div className="card kd-card kd-dials">
          <div className="kd-card-title">
            <div>
              <p className="label">{person.name}'s settings{saving ? ' · saving' : ''}</p>
              <h2>How many cards, and how often</h2>
            </div>
            <span className="kd-person-glyph" aria-hidden="true">{person.glyph}</span>
          </div>
          <GuidedSettings key={selected} keeper user={selected} />
          <AdminDial label="Share of cards to remember" help="Higher means cards come back sooner, so there are more reviews each day." value={`${Math.round(prefs.desired_retention * 100)}%`}>
            <input
              className="slider"
              type="range"
              min={70}
              max={98}
              step={1}
              value={Math.round(prefs.desired_retention * 100)}
              onChange={(event) => void changePrefs({ desired_retention: Number(event.currentTarget.value) / 100 })}
            />
          </AdminDial>
          <AdminDial label="New cards a day" value={String(prefs.new_per_day)}>
            <input
              className="slider"
              type="range"
              min={0}
              max={40}
              step={1}
              value={prefs.new_per_day}
              onChange={(event) => void changePrefs({ new_per_day: Number(event.currentTarget.value) })}
            />
          </AdminDial>
          <AdminDial label="Most reviews in a day" value={String(prefs.max_reviews_per_day)}>
            <input
              className="slider"
              type="range"
              min={5}
              max={200}
              step={5}
              value={prefs.max_reviews_per_day}
              onChange={(event) => void changePrefs({ max_reviews_per_day: Number(event.currentTarget.value) })}
            />
          </AdminDial>
          <div className="kd-dial-pair">
            <AdminDial label="Mark a card as tricky after" value={`${prefs.leech_threshold} misses`}>
              <input
                className="slider"
                type="range"
                min={2}
                max={24}
                step={1}
                value={prefs.leech_threshold}
                onChange={(event) => void changePrefs({ leech_threshold: Number(event.currentTarget.value) })}
              />
            </AdminDial>
            <AdminDial label="Show a card’s next level after" help="Once a card can wait this long between reviews, its next level appears." value={plural(prefs.gate_days, 'day')}>
              <input
                className="slider"
                type="range"
                min={1}
                max={21}
                step={1}
                value={prefs.gate_days}
                onChange={(event) => void changePrefs({ gate_days: Number(event.currentTarget.value) })}
              />
            </AdminDial>
          </div>

          {/*
            How many verses she may MEET for the first time today. It lives here,
            beside the gate, because it is the same kind of choice and a
            grown-up's for the same reason: it is not a comfort setting, it is
            how much scripture a child is handed. Zero is legitimate — a
            fortnight away, or a hard week. The server refuses it from anyone
            who is not a grown-up.
          */}
          <AdminDial label={inMemoryWords('New verses a day')} value={String(prefs.new_verses_per_day)}>
            <input
              className="slider"
              type="range"
              min={0}
              max={20}
              step={1}
              value={prefs.new_verses_per_day}
              onChange={(event) =>
                void changePrefs({ new_verses_per_day: Number(event.currentTarget.value) })
              }
            />
          </AdminDial>

          <div className="kd-dial">
            <p className="label">Lighter days</p>
            <p className="meta">Tap a day to give it fewer reviews.</p>
            <div className="days">
              {DAY_NAMES.map((day, index) => {
                const level = prefs.easy_days[index] ?? 0;
                return (
                  <button
                    className={`day l${level}`}
                    type="button"
                    key={day}
                    aria-pressed={level > 0}
                    onClick={() => {
                      const next = [...prefs.easy_days] as DayLoad[];
                      next[index] = ((level + 1) % 3) as DayLoad;
                      void changePrefs({ easy_days: next });
                    }}
                  >
                    <span className="dn">{day}</span>
                    <span className="dl">{['normal', 'lighter', 'least'][level]}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="kd-dial">
            <label className="kd-field">
              <span>Custom review timing (advanced)</span>
              <input
                value={params}
                placeholder="Standard timing"
                onChange={(event) => setParamsEdit(edited(event.currentTarget.value))}
              />
            </label>
            <p className="meta">Leave blank for the standard timing. Otherwise enter the ID of a timing set made for this person on the server.</p>
            <button
              className="kd-button kd-button-primary btn"
              type="button"
              disabled={saving}
              onClick={() => void changePrefs({ params_id: params.trim() || null }, paramsEdit)}
            >
              Save review timing
            </button>
          </div>
        </div>
      ) : null}

      {ladder && person ? (
        <section className="card kd-card kd-ladder" aria-labelledby="kd-ladder-heading">
          <div className="kd-card-title">
            <div>
              <p className="label">Progress</p>
              <h2 id="kd-ladder-heading">How far {person.name} has got with each {memoryWords().one}</h2>
            </div>
          </div>
          <div className="kd-ladder-list">
            {ladder.length === 0 ? (
              <p className="kd-ladder-empty">{memoryWords().set === 'verses' ? 'No verse passages to learn yet.' : `No ${memoryWords().many} to learn yet.`}</p>
            ) : null}
            {ladder.map((passage) => (
              <LadderPassageRow passage={passage} key={passage.passage_key} />
            ))}
          </div>
        </section>
      ) : null}

      {person ? (
        <div className="card kd-card kd-bulk">
          <p className="label">Change many cards at once</p>
          <h2>You will be asked to confirm first</h2>
          <div className="kd-bulk-grid">
            <div className="kd-bulk-deck">
              <label className="kd-field">
                <span>Deck</span>
                <select value={bulkDeck} onChange={(event) => setBulkDeckEdit(edited(event.currentTarget.value))}>
                  {decks.map((deck) => <option value={deck.slug} key={deck.id}>{deck.name}</option>)}
                </select>
              </label>
              <button
                className="kd-button btn btn-quiet"
                type="button"
                disabled={!bulkDeck}
                onClick={() => setPendingBulk({ action: 'forget-deck', deck: bulkDeck })}
              >
                Start this deck over
              </button>
            </div>
            <button className="kd-button btn btn-quiet" type="button" onClick={() => setPendingBulk({ action: 'forget-all' })}>
              Start every card over
            </button>
            <button className="kd-button btn btn-quiet" type="button" onClick={() => setPendingBulk({ action: 'unsuspend-all' })}>
              Bring back cards that were put away
            </button>
            <button className="kd-button btn btn-quiet" type="button" onClick={() => setPendingBulk({ action: 'clear-leeches' })}>
              Unmark all tricky cards
            </button>
            <button className="kd-button btn btn-quiet" type="button" onClick={() => setPendingBulk({ action: 'unbury-all' })}>
              Bring back cards set aside for today
            </button>
          </div>
        </div>
      ) : null}

      {pendingBulk && person ? (
        <aside className="card kd-card kd-confirm">
          <p className="label">Please confirm</p>
          <h2>Change {person.name}'s cards?</h2>
          <p className="kd-confirm-copy">
            {bulkConfirmation(pendingBulk.action, person.name, chosenDeck?.name)}
          </p>
          <div className="kd-actions">
            <button className="kd-button kd-button-primary btn" type="button" disabled={saving} onClick={runBulk}>
              {saving ? 'Working…' : 'Yes, do this'}
            </button>
            <button className="kd-button btn btn-quiet" type="button" onClick={() => setPendingBulk(null)}>Cancel</button>
          </div>
        </aside>
      ) : null}

      <OverviewTable rows={overview} />
    </section>
  );
}

function AdminDial({ label, value, help, children }: { label: string; value: string; help?: string; children: React.ReactNode }) {
  return (
    <label className="kd-dial">
      <span className="kd-dial-head">
        <span>{label}</span>
        <strong>{value}</strong>
      </span>
      {help ? <small className="meta">{help}</small> : null}
      {children}
    </label>
  );
}

function OverviewTable({ rows }: { rows: AdminOverview[] | null }) {
  return (
    <div className="card kd-card">
      <p className="label">How everyone is doing</p>
      <div className="kd-table-wrap">
        <table className="kd-table">
          <thead>
            <tr>
              <th>Person</th>
              <th>Due now</th>
              <th>Known</th>
              <th>Studied today</th>
              <th>Tricky</th>
              <th>Remembered</th>
              <th>Last review</th>
            </tr>
          </thead>
          <tbody>
            {rows?.map((row) => (
              <tr key={row.id}>
                <th><span aria-hidden="true">{row.glyph}</span> {row.name}</th>
                <td>{row.due}</td>
                <td>{row.mastered}</td>
                <td>{formatStudiedToday(row.studied_today)}</td>
                <td>{row.leeches}</td>
                <td>{row.retention.all.retention === null ? '—' : `${Math.round(row.retention.all.retention * 100)}%`}</td>
                <td>{row.last_review ? ageAgo(row.last_review) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows === null ? <p className="meta">Loading everyone’s progress…</p> : null}
    </div>
  );
}

function SessionsLogArea() {
  const [sessions, setSessions] = useState<AdminSession[] | null>(() => kept(() => api.adminSessions()) ?? null);
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [limit, setLimit] = useState('100');
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pendingRef = useRef(false);

  function loadSessions() {
    api.adminSessions().then(setSessions).catch((error: unknown) => {
      if (isRefusal(error)) setSessions(null);     // a refused page comes down; any other failure keeps it (ISC-94, ISC-36)
      setNotice(message(error));
    });
  }

  function loadAudit(event?: FormEvent) {
    event?.preventDefault();
    const parsed = Number(limit);
    api.adminAudit({ limit: Number.isFinite(parsed) ? parsed : 100, action, actor })
      .then(setRows)
      .catch((error: unknown) => setNotice(message(error)));
  }

  useEffect(() => {
    loadSessions();
    loadAudit();
  }, []);

  async function endSession(row: AdminSession) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(row.id);
    setNotice(null);
    try {
      await api.adminEndSession(row.id);
      setSessions((current) => current?.filter((session) => session.id !== row.id) ?? null);
      setNotice(`${row.name}'s device is signed out.`);
      loadAudit();
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(null);
    }
  }

  return (
    <section className="kd-section" aria-labelledby="kd-history-heading">
      <div className="kd-section-head">
        <div>
          <p className="label">Sign-ins & history</p>
          <h1 id="kd-history-heading">Who is signed in, and what has changed</h1>
        </div>
      </div>
      {notice ? <p className="kd-notice" aria-live="polite">{notice}</p> : null}

      <IlluminatorAdminBlock />

      <div className="card kd-card">
        <p className="label">Signed-in devices</p>
        <div className="kd-session-list">
          {sessions?.map((session) => (
            <article className="kd-session" key={session.id}>
              <div className="kd-session-copy">
                <h2>{session.name}</h2>
                <p>{deviceName(session.user_agent)}</p>
                <small>signed in {ageAgo(session.created_at)} · stays signed in until {formatDate(session.expires_at)}</small>
              </div>
              <button
                className="kd-button btn btn-quiet btn-danger"
                type="button"
                disabled={pending === session.id}
                onClick={() => endSession(session)}
              >
                {pending === session.id ? 'Signing out…' : 'Sign this device out'}
              </button>
            </article>
          ))}
          {sessions?.length === 0 ? <p className="meta kd-empty">No devices are signed in.</p> : null}
          {sessions === null ? <p className="meta">Loading devices…</p> : null}
        </div>
      </div>

      <div className="card kd-card">
        <p className="label">Change history</p>
        <p className="meta">Every change made in the app, newest first. The names are technical; use the boxes to narrow the list.</p>
        <form className="kd-filters" onSubmit={loadAudit}>
          <Field label="Kind of change starts with">
            <input value={action} placeholder="tasks." onChange={(event) => setAction(event.currentTarget.value)} />
          </Field>
          <Field label="Made by">
            <input value={actor} placeholder="user:…" onChange={(event) => setActor(event.currentTarget.value)} />
          </Field>
          <Field label="Show up to">
            <input type="number" min={1} max={500} value={limit} onChange={(event) => setLimit(event.currentTarget.value)} />
          </Field>
          <button className="kd-button btn btn-quiet" type="submit">Show history</button>
        </form>
        <div className="kd-log">
          {rows?.map((row) => (
            <article className="kd-log-row" key={row.id}>
              <div>
                <strong>{row.action}</strong>
                <small>{row.actor} · {formatDate(row.at)}</small>
              </div>
              <p>{row.target ?? '—'}</p>
              {row.meta ? <code>{row.meta}</code> : null}
            </article>
          ))}
          {rows?.length === 0 ? <p className="meta">Nothing matches those filters.</p> : null}
          {rows === null ? <p className="meta">Loading history…</p> : null}
        </div>
      </div>
    </section>
  );
}

function IlluminatorAdminBlock() {
  const [settings, setSettings] = useState<AdminIlluminator | null>(() => kept(() => api.adminIlluminator()) ?? null);
  // Only the limit the grown-up dialled is held; the dial shows the server's limit until then (draft.ts).
  const [capEdit, setCapEdit] = useState<Edit<number>>(null);
  const cap = shown(capEdit, settings?.image_daily_cap ?? 20);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const savingRef = useRef(false);
  // An answer to a read sent before the last successful save of the limit never lands: it is read again (draft.ts).
  const saves = useRef(0);

  useEffect(() => {
    let live = true;
    readSince(saves, () => api.adminIlluminator())
      .then((next) => {
        if (!live) return;
        setSettings(next);
      })
      .catch((error: unknown) => {
        if (!live) return;
        if (isRefusal(error)) setSettings(null);
        setNotice(message(error));
      });
    return () => {
      live = false;
    };
  }, []);

  async function saveCap() {
    if (savingRef.current || cap === settings?.image_daily_cap) return;
    const sent = capEdit;
    savingRef.current = true;
    setSaving(true);
    setNotice(null);
    try {
      const next = await api.adminSetIlluminatorCap(cap);
      saveLanded(saves);
      setSettings(next);
      setCapEdit((current) => afterSave(current, sent));
      setNotice('The new daily limit is saved.');
    } catch (error) {
      setCapEdit(null);                       // a limit that did not save goes back to the server's, as it always did
      setNotice(message(error));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="card kd-card kd-dials kd-illuminator">
      <div className="kd-card-title">
        <div>
          <p className="label">The Illuminator</p>
          <h2>Daily limit for AI pictures</h2>
        </div>
      </div>
      {notice ? <p className="kd-notice" aria-live="polite">{notice}</p> : null}
      <AdminDial label="Pictures per person each day" value={String(cap)}>
        <input
          className="slider"
          type="range"
          min={0}
          max={100}
          step={1}
          value={cap}
          disabled={!settings || saving}
          onChange={(event) => setCapEdit(edited(Number(event.currentTarget.value)))}
        />
      </AdminDial>
      <div className="kd-actions">
        <button
          className="kd-button kd-button-primary btn"
          type="button"
          disabled={!settings || saving || cap === settings.image_daily_cap}
          onClick={() => void saveCap()}
        >
          {saving ? 'Saving…' : 'Save limit'}
        </button>
      </div>
      <div className="kd-table-wrap">
        <table className="kd-table kd-illuminator-table">
          <thead>
            <tr>
              <th>Person</th>
              <th>Pictures made today</th>
            </tr>
          </thead>
          <tbody>
            {settings?.usage.map((row) => (
              <tr key={row.user_id}>
                <th><span aria-hidden="true">{row.glyph}</span> {row.name}</th>
                <td>{row.generated}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {settings === null ? <p className="meta">Loading today’s pictures…</p> : null}
      <p className="meta">
        To see each picture and the words used to ask for it, type <code>ai.</code> in “Kind of change starts with” below.
      </p>
    </div>
  );
}

type AgentTokenPerson = Pick<
  AdminPerson,
  'id' | 'name' | 'role' | 'disabled_at'
>;

export function AgentTokenPersonPicker({
  people,
  value,
  disabled,
  onChange,
}: {
  people: readonly AgentTokenPerson[];
  value: string;
  disabled: boolean;
  onChange: (userId: string) => void;
}) {
  const available = people.filter(
    ({ role, disabled_at }) => role !== 'guest' && disabled_at === null,
  );
  return (
    <label className="kd-field kd-field-wide">
      Who this key acts for
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        <option value="">Nobody in particular (the house)</option>
        {available.map((person) => (
          <option value={person.id} key={person.id}>{person.name}</option>
        ))}
      </select>
      <small>Changes made with the key count as that person’s.</small>
    </label>
  );
}

export function AgentTokenBindingDisplay({ token }: { token: AgentToken }) {
  return (
    <p className="kd-token-binding">
      {token.user_id && token.user_name
        ? `Acts for ${token.user_name}`
        : 'Acts for the house, not one person'}
    </p>
  );
}

const KIDS_CHOICES: { id: HouseSettings['kids']; label: string; note: string }[] = [
  { id: 'on', label: 'Kids on', note: 'Lists, coins and Zone Mode belong to the children.' },
  { id: 'off', label: 'Kids off', note: 'Everyone in the house gets a wall list, and the wording is for adults. Nothing is deleted.' },
];

/** The kids switch: who the children's features are for (server/lib/kids.ts). */
export function KidsChoice({ kids, disabled, onChoose }: { kids: HouseSettings['kids']; disabled: boolean; onChoose: (kids: HouseSettings['kids']) => void }) {
  return (
    <fieldset disabled={disabled} style={{ marginTop: 20 }}>
      <legend>Children in the house</legend>
      {KIDS_CHOICES.map((choice) => (
        <label key={choice.id} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, padding: '6px 0' }}>
          <input type="radio" name="house-kids" value={choice.id} checked={kids === choice.id} onChange={() => onChoose(choice.id)} />
          <span>{choice.label}<br /><small>{choice.note}</small></span>
        </label>
      ))}
    </fieldset>
  );
}

/** House-wide settings (core migrations 013 and 017): the site-wide theme, the kids switch, and the wall's switch in HousePin.tsx. */
const THEME_CHOICES: { id: HouseSettings['theme']; label: string }[] = [
  { id: 'wizarding', label: 'Wizarding (the original)' },
  { id: 'middle-earth', label: 'Middle-earth (the Shire, changing with the seasons)' },
];

function HouseArea({ go }: { go?: (href: string) => void }) {
  const [house, setHouse] = useState<HouseSettings | null>(() => kept(() => api.adminHouse()) ?? null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  function loadHouse() {
    api.adminHouse()
      .then(setHouse)
      .catch((error: unknown) => {
        if (isRefusal(error)) setHouse(null);
        setNotice(message(error));
      });
  }

  useEffect(() => { loadHouse(); }, []);

  async function choose(patch: Partial<HouseSettings>) {
    if (pending || !house || Object.entries(patch).every(([key, value]) => house[key as keyof HouseSettings] === value)) return;
    setPending(true);
    setNotice(null);
    try {
      await api.adminSetHouse(patch);
      // Every surface reads the house's settings as it loads; reload so this one does too.
      window.location.reload();
    } catch (error) {
      setNotice(message(error));
      setPending(false);
    }
  }

  return (
    <section>
      <h2>House · theme, children and memorizing</h2>
      <p>
        The theme sets the look of every screen, and the house&apos;s default name, front page title and
        coin name. Names you chose yourself when setting up stay as they are. The kitchen wall follows within a minute.
      </p>
      {notice ? <p role="status">{notice}</p> : null}
      {house ? (
        <fieldset disabled={pending}>
          <legend>Theme</legend>
          {THEME_CHOICES.map((choice) => (
            <label key={choice.id} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44 }}>
              <input
                type="radio"
                name="house-theme"
                value={choice.id}
                checked={house.theme === choice.id}
                onChange={() => void choose({ theme: choice.id })}
              />
              {choice.label}
            </label>
          ))}
        </fieldset>
      ) : null}
      <MemorySetChoice go={go} />
      {house ? <KidsChoice kids={house.kids} disabled={pending} onChoose={(kids) => void choose({ kids })} /> : null}
      {house?.kids === 'off' ? <PinChoice pin={house.pin} disabled={pending} onChoose={(pin) => void choose({ pin })} /> : null}
    </section>
  );
}

function AgentKeysArea() {
  const [tokens, setTokens] = useState<AgentToken[] | null>(() => kept(() => api.adminTokens()) ?? null);
  const [scopes, setScopes] = useState<ScopeOption[]>(() => visibleScopeOptions(kept(() => api.adminScopes()) ?? []));
  const [people, setPeople] = useState<AdminPerson[]>(() => kept(() => api.adminPeople()) ?? []);
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [boundUserId, setBoundUserId] = useState('');
  const [revealed, setRevealed] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<AgentToken | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const pendingRef = useRef(false);

  // Named apart from PeopleArea's `load`: the sweep resolves a called name file-wide, so two `load`s in one file
  // pool their reads under whichever component's effect names them first.
  function loadKeys() {
    Promise.all([api.adminTokens(), api.adminScopes(), api.adminPeople()])
      .then(([tokenRows, scopeRows, personRows]) => {
        setTokens(tokenRows);
        setScopes(visibleScopeOptions(scopeRows));
        setPeople(personRows);
      })
      .catch((error: unknown) => {
        if (isRefusal(error)) {
          setTokens(null);
          setScopes([]);
          setPeople([]);
        }
        setNotice(message(error));
      });
  }

  useEffect(loadKeys, []);

  function toggleScope(scope: string, checked: boolean) {
    setChosen((current) =>
      checked ? [...new Set([...current, scope])] : current.filter((item) => item !== scope),
    );
  }

  async function mint(event: FormEvent) {
    event.preventDefault();
    if (pendingRef.current) return;
    if (!chosen.length) {
      setNotice('Choose at least one thing this key can do.');
      return;
    }
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      const result = await api.adminMintToken(name, chosen, boundUserId || undefined);
      setRevealed(result.token);
      setName('');
      setChosen([]);
      setBoundUserId('');
      setTokens(await api.adminTokens());
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function revokeToken() {
    if (!revoke || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setNotice(null);
    try {
      await api.adminRevokeToken(revoke.id);
      setRevoke(null);
      setTokens(await api.adminTokens());
      setNotice(`That key no longer works.`);
    } catch (error) {
      setNotice(message(error));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  async function copyToken() {
    if (!revealed) return;
    try {
      await navigator.clipboard.writeText(revealed);
      setNotice('Copied. Keep it somewhere safe, like a password manager.');
    } catch {
      setNotice('Copy did not work here. The key is still visible above.');
    }
  }

  if (revealed) {
    return (
      <section className="kd-section" aria-labelledby="kd-keys-heading">
        <div className="kd-section-head">
          <div>
            <p className="label">Access keys</p>
            <h1 id="kd-keys-heading">Let other apps and AI agents in</h1>
          </div>
        </div>
        {notice ? <p className="kd-notice" aria-live="polite">{notice}</p> : null}
        <aside className="card kd-card kd-reveal" role="status">
          <p className="label">Shown only once</p>
          <h2>Copy this key now. {houseWords().house.name} cannot show it again.</h2>
          <output className="kd-secret kd-token">{revealed}</output>
          <div className="kd-actions">
            <button className="kd-button kd-button-primary btn" type="button" onClick={copyToken}>Copy the key</button>
            <button className="kd-button btn btn-quiet" type="button" onClick={() => setRevealed(null)}>I saved it · close</button>
          </div>
        </aside>
      </section>
    );
  }

  return (
    <section className="kd-section" aria-labelledby="kd-keys-heading">
      <div className="kd-section-head">
        <div>
          <p className="label">Access keys</p>
          <h1 id="kd-keys-heading">Let other apps and AI agents in</h1>
        </div>
      </div>
      {notice ? <p className="kd-notice" aria-live="polite">{notice}</p> : null}

      <form className="card kd-card kd-form" onSubmit={mint}>
        <p className="label">New key</p>
        <Field label="Key name" wide>
          <input value={name} required placeholder="Kitchen display" onChange={(event) => setName(event.currentTarget.value)} />
        </Field>
        <AgentTokenPersonPicker
          people={people}
          value={boundUserId}
          disabled={pending}
          onChange={setBoundUserId}
        />
        <fieldset className="kd-scopes">
          <legend>What this key can do</legend>
          <p className="meta" style={{ gridColumn: '1 / -1', margin: 0 }}>Read means it can look. Write means it can make changes.</p>
          {scopes.map((option) => (
            <label key={option.scope}>
              <input
                type="checkbox"
                checked={chosen.includes(option.scope)}
                onChange={(event) => toggleScope(option.scope, event.currentTarget.checked)}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </fieldset>
        <button className="kd-button kd-button-primary btn" type="submit" disabled={pending}>
          {pending ? 'Creating…' : 'Create key'}
        </button>
      </form>

      <div className="card kd-card">
        <p className="label">Existing keys</p>
        <div className="kd-token-list">
          {tokens?.map((token) => (
            <article className="kd-token-row" key={token.id}>
              <div>
                <h2>{token.name}</h2>
                <ul>
                  {labelsForScopes(token.scopes, scopes).map((label) => <li key={label}>{label}</li>)}
                </ul>
                <AgentTokenBindingDisplay token={token} />
                <p>
                  created {formatDate(token.created_at)}
                  {' · '}
                  {token.last_used_at ? `last used ${ageAgo(token.last_used_at)}` : 'never used'}
                </p>
              </div>
              {token.revoked_at ? (
                <span className="kd-state">turned off</span>
              ) : (
                <button className="kd-button btn btn-quiet btn-danger" type="button" onClick={() => setRevoke(token)}>Turn off</button>
              )}
            </article>
          ))}
          {tokens?.length === 0 ? <p className="meta kd-empty">No access keys yet.</p> : null}
          {tokens === null ? <p className="meta">Loading keys…</p> : null}
        </div>
      </div>

      {revoke ? (
        <aside className="card kd-card kd-confirm">
          <p className="label">Please confirm</p>
          <h2>Turn off the key “{revoke.name}”?</h2>
          <p className="kd-confirm-copy">Anything using this key stops working right away. A key cannot be turned back on.</p>
          <div className="kd-actions">
            <button className="kd-button btn btn-quiet btn-danger" type="button" disabled={pending} onClick={revokeToken}>
              {pending ? 'Turning off…' : 'Yes, turn it off'}
            </button>
            <button className="kd-button btn btn-quiet" type="button" onClick={() => setRevoke(null)}>Keep it</button>
          </div>
        </aside>
      ) : null}
    </section>
  );
}

function Field({
  label,
  wide,
  children,
}: {
  label: string;
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className={`kd-field ${wide ? 'kd-field-wide' : ''}`}>
      <span>{label}</span>
      {children}
    </label>
  );
}

export function formFrom(person: AdminPerson): PersonForm {
  return {
    name: person.name,
    username: person.username,
    glyph: person.glyph,
    role: person.role,
    birthday: person.birthday ?? '',
    blurb: person.blurb ?? '',
    sort: String(person.sort),
    pronoun: person.pronoun ?? 'her',
    called: person.called ?? '',
    secret: '',
  };
}

function blankPerson(sort: number): PersonForm {
  return {
    name: '',
    username: '',
    glyph: '✦',
    role: 'member',
    birthday: '',
    blurb: '',
    sort: String(sort),
    pronoun: 'her',
    called: '',
    secret: '',
  };
}

function blankGuest(sort: number): PersonForm {
  return {
    name: '',
    username: '',
    glyph: '🕯',
    role: 'guest',
    birthday: '',
    blurb: '',
    sort: String(sort),
    pronoun: 'her',
    called: '',
    secret: '',
  };
}

export function personDraft(form: PersonForm): AdminPersonDraft {
  return {
    name: form.name,
    username: form.username,
    glyph: form.glyph,
    role: form.role,
    birthday: form.birthday || null,
    blurb: form.blurb || null,
    sort: Number(form.sort),
    pronoun: form.pronoun,
    called: form.called.trim() || null,
  };
}

function personOrder(a: AdminPerson, b: AdminPerson): number {
  return a.sort - b.sort || a.name.localeCompare(b.name);
}

function suggestedUsername(name: string): string {
  const firstWord = name.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  return firstWord;
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'unknown date';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function deviceName(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device';
  const device =
    /iPad/i.test(userAgent) ? 'iPad' :
      /iPhone/i.test(userAgent) ? 'iPhone' :
        /Macintosh/i.test(userAgent) ? 'Mac' :
          /Android/i.test(userAgent) ? 'Android device' : 'device';
  const browser =
    /Edg\//i.test(userAgent) ? 'Edge' :
      /Chrome\//i.test(userAgent) ? 'Chrome' :
        /Safari\//i.test(userAgent) ? 'Safari' :
          /Firefox\//i.test(userAgent) ? 'Firefox' : 'browser';
  return `${browser} on ${device}`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'The Keeper\'s Desk did not answer.';
}
