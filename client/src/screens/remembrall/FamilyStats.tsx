import { useEffect, useRef, useState } from 'react';
import { api, call, type Person, type StudyFamily, type StudyFamilyDay } from '../../api.ts';
import { kept } from '../../kept.ts';
import { goTo, REMEMBRALL_PATHS } from './paths.ts';
import { byKids, words as houseWords } from '../../words.ts';

/**
 * The parents' page, Stats → Family (P8b; ISA F9). For each girl, the last fourteen
 * family days from her own answers only (the server counts them, ISC-79 to 81 and 116): cards
 * answered, minutes, and the share that were Again, with Anki's own line for the day picked. From
 * her row a parent opens the control that sets her new-cards number on each deck (ISC-82); Save
 * sends each changed deck's PUT to the path the page carried for it.
 *
 * Parents only (ISC-95): a girl gets one line and nothing is fetched. Nothing carries meaning by
 * colour: a picked day has a heavier rule and its date underlined, a hard day a ▲ and the key says so.
 */

/** A day with Again at 30% or more is marked ▲ (the approved parents' page). */
export const HARD_SHARE = 0.3;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parts(day: string) {
  const d = new Date(`${day}T12:00:00Z`);
  return { weekday: WEEKDAYS[d.getUTCDay()]!, date: d.getUTCDate(), month: MONTHS[d.getUTCMonth()]! };
}
export const dayName = (day: string) => {
  const p = parts(day);
  return `${p.weekday} ${p.date} ${p.month}`;
};
const percent = (d: StudyFamilyDay) => Math.round((d.again_share ?? 0) * 100);
const hard = (d: StudyFamilyDay) => d.cards > 0 && (d.again_share ?? 0) >= HARD_SHARE;

/** Anki's Today line for one day (its Statistics window's words). */
export function AnkiDayLine({ day, today }: { day: StudyFamilyDay; today: boolean }) {
  const when = today ? 'today' : `on ${dayName(day.day)}`;
  if (day.cards === 0) return <>{today ? 'No cards have been studied today.' : `No cards were studied ${when}.`}</>;
  return (
    <>
      Studied <b>{day.cards}</b> cards in <b>{day.minutes.toFixed(1)}</b> minutes {when} ({(day.ms / 1000 / day.cards).toFixed(1)}s/card).
      <br />
      Again count: <b>{day.again}</b> ({((day.again_share ?? 0) * 100).toFixed(2)}%).
    </>
  );
}

type Girl = StudyFamily['girls'][number];
export type Changing = { girl: string; values: Record<string, string>; sending: boolean; error: string | null };

/** A box is blank (the deck's number) or a whole number from 0 to 9999. */
export function boxValue(raw: string): number | null | undefined {
  const t = raw.trim();
  if (t === '') return null;
  return /^\d{1,4}$/.test(t) ? Number(t) : undefined;
}

export type FamilyViewProps = {
  family: StudyFamily;
  go: (to: string) => void;
  picked: Record<string, number>;
  changing: Changing | null;
  onPick: (girl: string, index: number) => void;
  onChange: (girl: Girl) => void;
  onValue: (slug: string, value: string) => void;
  onSave: () => void;
  onCancel: () => void;
};

function Week({ girl, days, from, to, title, picked, onPick }: { girl: Girl; days: string[]; from: number; to: number; title: string; picked: number; onPick: FamilyViewProps['onPick'] }) {
  const span = girl.days.slice(from, to + 1);
  const studied = span.filter((d) => d.cards > 0);
  const cards = studied.reduce((n, d) => n + d.cards, 0);
  const again = studied.reduce((n, d) => n + d.again, 0);
  const minutes = Math.round(studied.reduce((n, d) => n + d.ms, 0) / 60_000);
  const last = days.length - 1;
  return (
    <div>
      <p className="fam-week-sum">
        <b>{title}</b>: <span className="nw">{studied.length} of {span.length} days</span> · <span className="nw">{cards} cards</span> ·{' '}
        <span className="nw">{minutes} min</span> · <span className="nw">Again {cards ? Math.round((100 * again) / cards) : 0}%</span>
      </p>
      <ol className="fam-strip" aria-label={`${dayName(days[from]!)} to ${dayName(days[to]!)}`}>
        {span.map((d, k) => {
          const i = from + k;
          const p = parts(d.day);
          const word = i === last ? 'Today' : p.weekday;
          const off = d.cards === 0;
          const label = off
            ? `${dayName(d.day)}: ${i === last ? 'not studied yet' : 'no study'}`
            : `${dayName(d.day)}: ${d.cards} cards, ${Math.round(d.minutes)} minutes, Again ${percent(d)}%${hard(d) ? ', a hard day' : ''}`;
          return (
            <li key={d.day}>
              <button className={`fam-day${off ? ' is-off' : ''}`} type="button" aria-pressed={picked === i} aria-label={label} onClick={() => onPick(girl.id, i)}>
                <span className="dw">{word}</span>
                <span className="dd">{p.date}</span>
                {off ? (
                  <>
                    <span className="dc" aria-hidden="true">—</span>
                    <span className="dn">{i === last ? 'not yet' : 'none'}</span>
                  </>
                ) : (
                  <>
                    <span className="dc">{d.cards}</span>
                    <span className="dm">{Math.round(d.minutes)}m</span>
                    <span className={`da${hard(d) ? ' hard' : ''}`}>{hard(d) ? '▲' : ''}{percent(d)}%</span>
                  </>
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function ChangeForm({ girl, changing, onValue, onSave, onCancel }: { girl: Girl; changing: Changing } & Pick<FamilyViewProps, 'onValue' | 'onSave' | 'onCancel'>) {
  const bad = girl.decks.some((d) => boxValue(changing.values[d.slug] ?? '') === undefined);
  return (
    <form
      className="fam-change"
      aria-label={`${girl.name}: new cards/day`}
      onSubmit={(e) => {
        e.preventDefault();
        if (!bad) onSave();
      }}
    >
      <h3 className="fam-change-title">{girl.name} · New cards/day</h3>
      <p className="fam-change-intro">Only {girl.name}'s day changes. Leave a box blank for the deck's number.</p>
      {girl.decks.map((d) => {
        const id = `fam-n-${girl.id}-${d.slug}`;
        const raw = changing.values[d.slug] ?? '';
        const wrong = boxValue(raw) === undefined;
        return (
          <div key={d.slug} className={`ak-field${wrong ? ' is-bad' : ''}`}>
            <label htmlFor={id}>{d.name}</label>
            <input
              className="ak-input"
              id={id}
              type="number"
              inputMode="numeric"
              min={0}
              max={9999}
              step={1}
              value={raw}
              disabled={changing.sending}
              onChange={(e) => onValue(d.slug, e.target.value)}
            />
            <p className="meta ak-field-note">
              {wrong ? 'Needs a whole number, 0 or more' : d.own_new_per_day === null ? `Now the deck's number: ${d.new_per_day} a day` : `Now theirs: ${d.own_new_per_day} a day`}
            </p>
          </div>
        );
      })}
      {changing.error && <p className="ak-create-error" role="alert">{changing.error}</p>}
      <div className="ak-form-foot">
        <button className="ak-btn" type="button" onClick={onCancel} disabled={changing.sending}>Cancel</button>
        <button className="ak-btn primary" type="submit" disabled={changing.sending || bad}>Save</button>
      </div>
    </form>
  );
}

/** What the parents' page shows; pure, so the tests render it from a real server payload. */
export function FamilyView(p: FamilyViewProps) {
  const { family, go } = p;
  const last = family.days.length - 1;
  const decks = REMEMBRALL_PATHS.decks();
  return (
    <section className="ak-page fam" aria-label="Stats">
      <div className="ak-page-head">
        <a className="ak-link ak-back" href={decks} onClick={goTo(go, decks)}>Decks</a>
        <h1 className="ak-page-title">Stats</h1>
        <p className="ak-ground-meta">Family: the last {family.days.length} days, {dayName(family.days[0]!)} to today. {byKids('Each kid', 'Each person')}, all their decks, only the answers they gave themselves.</p>
        <ul className="fam-key">
          <li>Each day shows <b>cards</b> answered (the big number), <b>m</b> minutes and <b>%</b> of answers that were Again.</li>
          <li><b>▲</b> a day with Again at 30% or more. <b>none</b>: no study that day. Tap a day for Anki's line.</li>
        </ul>
      </div>
      {family.girls.length === 0 && <p className="ak-ground-meta">{byKids('No kid', 'Nobody')} studies a deck yet.</p>}
      <div className="fam-girls">
        {family.girls.map((girl) => {
          const picked = p.picked[girl.id] ?? last;
          const day = girl.days[picked]!;
          return (
            <section key={girl.id} className="card fam-girl" aria-label={girl.name}>
              <div className="fam-girl-head">
                <h2 className="fam-girl-name">{girl.name}</h2>
                <span className="fam-girl-decks">{girl.decks.map((d) => d.name).join(', ')}</span>
              </div>
              <div className="fam-weeks">
                <Week girl={girl} days={family.days} from={Math.max(0, last - 6)} to={last} title="This week" picked={picked} onPick={p.onPick} />
                {last >= 7 && <Week girl={girl} days={family.days} from={0} to={last - 7} title="Last week" picked={picked} onPick={p.onPick} />}
              </div>
              <p className="fam-detail" aria-live="polite">
                <b>{picked === last ? 'Today' : dayName(day.day)}</b>
                <br />
                <AnkiDayLine day={day} today={picked === last} />
              </p>
              {girl.decks.length > 0 && (
                <div className="fam-pace">
                  <p>
                    New cards/day:{' '}
                    {girl.decks.map((d, i) => (
                      <span key={d.slug}>
                        {i > 0 && ' · '}
                        {d.name} <b>{d.new_per_day}</b>
                        {d.own_new_per_day !== null && ' (theirs)'}
                      </span>
                    ))}
                  </p>
                  {p.changing?.girl !== girl.id && (
                    <button className="ak-link" type="button" aria-label={`Change ${girl.name}'s new cards a day`} onClick={() => p.onChange(girl)}>
                      Change their new cards a day
                    </button>
                  )}
                </div>
              )}
              {p.changing?.girl === girl.id && <ChangeForm girl={girl} changing={p.changing} onValue={p.onValue} onSave={p.onSave} onCancel={p.onCancel} />}
            </section>
          );
        })}
      </div>
      <p className="ak-ground-meta fam-foot">{byKids("Answers a parent or an agent gave on a child's cards are never counted here. Only parents can open this page.", "Answers someone else or an agent gave on a person's cards are never counted here. Only Keepers can open this page.")}</p>
    </section>
  );
}

function Refusal({ go }: { go: (to: string) => void }) {
  const decks = REMEMBRALL_PATHS.decks();
  return (
    <section className="ak-page" aria-label="Stats">
      <section className="card ak-refuse">
        <p className="ak-refuse-line">{byKids('This page is for Daddy and Mommy.', 'This page is for Keepers.')}</p>
        <p className="meta">Your own decks are on the deck list.</p>
        <a className="ak-btn" href={decks} onClick={goTo(go, decks)}>Back to my decks</a>
      </section>
    </section>
  );
}

export function FamilyStats({ me, go }: { me: Person; go: (to: string) => void }) {
  const parent = me.role === 'admin';
  // A girl's page reads nothing (ISC-95), so it seeds nothing: a seed with no read behind it is reported.
  const [family, setFamily] = useState<StudyFamily | null>(() => (parent ? kept(() => api.studyFamily()) ?? null : null));
  const [loadFailed, setLoadFailed] = useState(false);
  const [picked, setPicked] = useState<Record<string, number>>({});
  const [changing, setChanging] = useState<Changing | null>(null);
  const live = useRef(true);

  function load() {
    setLoadFailed(false);
    return api.studyFamily().then(
      (next) => {
        if (live.current) setFamily(next);
      },
      () => {
        if (live.current) setLoadFailed(true);
      },
    );
  }

  useEffect(() => {
    live.current = true;
    // A girl's page fetches nothing (ISC-95).
    if (parent) void load();
    return () => {
      live.current = false;
    };
  }, [parent]);

  async function save() {
    if (!changing || changing.sending || !family) return;
    const girl = family.girls.find((g) => g.id === changing.girl);
    if (!girl) return;
    setChanging({ ...changing, sending: true, error: null });
    try {
      for (const d of girl.decks) {
        const value = boxValue(changing.values[d.slug] ?? '');
        if (value === undefined || value === d.own_new_per_day) continue;
        // The control the page carried for her on this deck (ISC-82).
        await call(d.limit.path, { method: d.limit.method, body: JSON.stringify({ new_per_day: value }) });
      }
      await load();
      if (live.current) setChanging(null);
    } catch {
      if (live.current) setChanging({ ...changing, sending: false, error: `Not saved: that did not reach ${houseWords().house.mid}. Try again.` });
    }
  }

  if (!parent) return <Refusal go={go} />;
  if (!family) {
    return (
      <section className="ak-page" aria-label="Stats">
        {loadFailed ? (
          <p className="ak-failed" role="alert">
            The parents' page did not load.{' '}
            <button className="ak-link" type="button" onClick={() => void load()}>Try again</button>
          </p>
        ) : (
          <p className="ak-loading" role="status">Opening the parents' page</p>
        )}
      </section>
    );
  }
  return (
    <FamilyView
      family={family}
      go={go}
      picked={picked}
      changing={changing}
      onPick={(girl, index) => setPicked({ ...picked, [girl]: index })}
      onChange={(girl) =>
        setChanging({ girl: girl.id, values: Object.fromEntries(girl.decks.map((d) => [d.slug, d.own_new_per_day === null ? '' : String(d.own_new_per_day)])), sending: false, error: null })
      }
      onValue={(slug, value) => changing && setChanging({ ...changing, values: { ...changing.values, [slug]: value }, error: null })}
      onSave={() => void save()}
      onCancel={() => setChanging(null)}
    />
  );
}
