import { useEffect, useRef, useState } from 'react';
import { api, isRefusal, type DayLoad, type Person, type SchedulerPrefs, type Stats as StatsData, type StuckCard } from '../api.ts';
import { readSince, saveLanded } from '../draft.ts';
import { kept } from '../kept.ts';
import { inMemoryWords, memoryWords } from '../words.ts';
import { Masthead, plural } from '../ui.tsx';
import { GuidedSettings } from '../GuidedSettings.tsx';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Is this working, and what would you like changed?
 *
 * Two things on one page on purpose. A dial with no measurement beside it is a
 * guess, and a measurement with no dial beside it is a complaint.
 */
export function Stats({ me }: { me: Person }) {
  const [data, setData] = useState<StatsData | null>(() => kept(() => api.stats()) ?? null);
  const [prefs, setPrefs] = useState<SchedulerPrefs | null>(() => kept(() => api.prefs()) ?? null);
  const [stuck, setStuck] = useState<StuckCard[]>(() => kept(() => api.stuck())?.stuck ?? []);
  const [saving, setSaving] = useState(false);
  // An answer to a read sent before the last successful dial change never lands: it is read again (draft.ts). The
  // lighter days are built from the dials on screen, so an older answer there would be written back on the next tap.
  const saves = useRef(0);

  useEffect(() => {
    // A failed re-read keeps what the copy showed; a refused one takes it down (ISC-36, ISC-94).
    readSince(saves, () => api.stats()).then(setData).catch((error) => { if (isRefusal(error)) setData(null); });
    readSince(saves, () => api.prefs()).then(setPrefs).catch((error) => { if (isRefusal(error)) setPrefs(null); });
    api.stuck().then((s) => setStuck(s.stuck)).catch((error) => { if (isRefusal(error)) setStuck([]); });
  }, []);

  async function change(patch: Partial<Omit<SchedulerPrefs, 'user_id'>>) {
    setSaving(true);
    try {
      const next = await api.setPrefs(patch);
      saveLanded(saves);
      setPrefs(next);
      setData(await api.stats());
    } catch {
      /* The dial simply does not move. Nothing is lost. */
    } finally {
      setSaving(false);
    }
  }

  if (!data || !prefs) {
    return (
      <div className="touch scripture-page stats-page">
        <Masthead title="How it is going" sub="counting" />
      </div>
    );
  }

  const { retention: r, forecast, effort, shelf } = data;
  const peak = Math.max(1, ...forecast.map((f) => f.household));
  const worked = effort.filter((e) => e.reviews > 0);
  const minutes = effort.reduce((a, e) => a + e.minutes, 0);

  return (
    <div className="wide scripture-page stats-page">
      <Masthead title="How it is going" sub={me.name.toLowerCase()} />

      <div className="pad stack">
        {/* ── the number that says whether any of it works ── */}
        <div className="card">
          <p className="label">True retention</p>
          {r.all.retention === null ? (
            <p className="meta">
              Nothing has come back round yet. This fills in once {memoryWords().many} start returning after a
              real gap — a card answered ten minutes after you first met it says nothing about
              whether you will have it in a month, so those are deliberately not counted.
            </p>
          ) : (
            <>
              <div className="row">
                <div className="num">
                  {pct(r.all.retention)}
                  <small>remembered</small>
                </div>
                <div className="num">
                  {pct(data.target)}
                  <small>you asked for</small>
                </div>
                <span className="grow" />
                <span className={`pill ${verdict(r.all.retention, data.target)}`}>
                  {verdictWord(r.all.retention, data.target)}
                </span>
              </div>
              <div className="divider" />
              <div className="row">
                <Bucket label="Known a while" b={r.mature} />
                <Bucket label="Still new" b={r.young} />
              </div>
              <p className="meta">
                Of {plural(r.all.reviewed, memoryWords().one, memoryWords().many)} that came back, {r.all.passed} were
                remembered. Only <i>Again</i> counts as forgetting — <i>Hard</i> is a pass that hurt,
                which is what <i>Hard</i> is for.
              </p>
            </>
          )}
        </div>

        {/* ── what is coming ── */}
        <div className="card">
          <p className="label">The next three weeks</p>
          <div className="bars">
            {forecast.map((f) => (
              <div className="bar" key={f.day} title={`${f.day}: ${f.due} for you, ${f.household} in the house`}>
                <span className="house" style={{ height: `${(f.household / peak) * 100}%` }} />
                <span className="mine" style={{ height: `${(f.due / peak) * 100}%` }} />
              </div>
            ))}
          </div>
          <div className="stats-axis" aria-label="Forecast dates">
            {[forecast[0], forecast[Math.floor(forecast.length / 2)], forecast.at(-1)].filter((f) => f !== undefined).map((f, i) => (
              <time key={`${f.day}-${i}`} dateTime={f.day}>{new Date(`${f.day}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</time>
            ))}
          </div>
          <div className="row stats-legend">
            <span className="pill due">yours</span>
            <span className="pill">the whole house</span>
            <span className="grow" />
            <span className="meta">busiest day: {peak}</span>
          </div>
          <p className="meta">
            Anything already overdue sits on today, because that is where it actually is. The house
            line is why your due dates get nudged — nobody wants the evening where all six of you
            have forty cards, and that is exactly the evening devotions happens.
          </p>
        </div>

        {/* ── what it has cost ── */}
        <div className="card">
          <p className="label">The last four weeks</p>
          <div className="row">
            <div className="num">{worked.length}<small>days studied</small></div>
            <div className="num">{Math.round(minutes)}<small>minutes</small></div>
            <div className="num">{shelf.mastered}<small>known by heart</small></div>
            <span className="grow" />
          </div>
          <div className="divider" />
          <div className="row">
            <span className="pill">{shelf.new} not met yet</span>
            <span className="pill">{shelf.review} in circulation</span>
            {shelf.suspended ? <span className="pill">{shelf.suspended} put away</span> : null}
            {shelf.leech ? <span className="pill due">{shelf.leech} tricky</span> : null}
          </div>
        </div>

        {/* ── who is stuck, for the grown-ups ── */}
        {stuck.length ? (
          <div className="card">
            <p className="label">Worth sitting down together</p>
            {stuck.map((s) => (
              <div className="row" key={`${s.user_id}${s.card_id}`}>
                <div className="grow">
                  <div className="name">{s.person}</div>
                  <div className="meta">{s.reference}</div>
                </div>
                <span className="pill due">{s.lapses} misses</span>
                {s.days > 0 ? <span className="meta">{plural(s.days, 'day')}</span> : null}
              </div>
            ))}
            <p className="meta">
              Nothing has been hidden or suspended — these {memoryWords().many} are still in the rotation. They
              are here because the answer to a child stuck on one passage is a person, not a
              scheduler.
            </p>
          </div>
        ) : null}

        {/* ── the dials ── */}
        <div className="card">
          <p className="label">Your dials{saving ? ' · saving' : ''}</p>
          <GuidedSettings key={me.id} keeper={false} />

          <Dial
            label="How often you want to remember"
            value={`${pct(prefs.desired_retention)}`}
            hint={inMemoryWords("Higher means seeing a verse more often. Anki's default is 90%.")}
          >
            <input
              className="slider"
              type="range" min={70} max={98} step={1}
              value={Math.round(prefs.desired_retention * 100)}
              onChange={(e) => change({ desired_retention: Number(e.target.value) / 100 })}
            />
          </Dial>

          <Dial label={inMemoryWords('New verses a day')} value={String(prefs.new_per_day)} hint="The biggest lever on whether this feels like a habit or a chore.">
            <input
              className="slider"
              type="range" min={0} max={40} step={1}
              value={prefs.new_per_day}
              onChange={(e) => change({ new_per_day: Number(e.target.value) })}
            />
          </Dial>

          <Dial label="Most reviews in a day" value={String(prefs.max_reviews_per_day)} hint="A ceiling, so a fortnight away does not become a wall.">
            <input
              className="slider"
              type="range" min={10} max={200} step={5}
              value={prefs.max_reviews_per_day}
              onChange={(e) => change({ max_reviews_per_day: Number(e.target.value) })}
            />
          </Dial>

          <div className="divider" />
          <p className="label">Lighter days</p>
          <div className="days">
            {DAY_NAMES.map((d, i) => {
              const level = prefs.easy_days[i] ?? 0;
              return (
                <button
                  key={d}
                  className={`day l${level}`}
                  aria-pressed={level > 0}
                  onClick={() => {
                    const next = [...prefs.easy_days] as DayLoad[];
                    next[i] = (((level + 1) % 3) as DayLoad);
                    change({ easy_days: next });
                  }}
                >
                  <span className="dn">{d}</span>
                  <span className="dl">{['normal', 'lighter', 'least'][level]}</span>
                </button>
              );
            })}
          </div>
          <p className="meta">
            Tap a day to make it lighter. Work does not disappear — it moves a day or two either
            side, inside the wobble the scheduler already allows, so no interval is distorted. All
            seven start normal on purpose: in this house Sunday might be the heaviest {memoryWords().set === 'verses' ? 'scripture' : 'practice'} day
            rather than the lightest.
          </p>
        </div>
      </div>
    </div>
  );
}

function Bucket({ label, b }: { label: string; b: { reviewed: number; retention: number | null } }) {
  return (
    <div className="grow">
      <div className="name">{b.retention === null ? '—' : pct(b.retention)}</div>
      <div className="meta">{label} · {plural(b.reviewed, 'review')}</div>
    </div>
  );
}

function Dial({ label, value, hint, children }: { label: string; value: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="dial">
      <div className="row">
        <span className="grow name">{label}</span>
        <span className="num" style={{ fontSize: 18 }}>{value}</span>
      </div>
      {children}
      <p className="meta">{hint}</p>
    </div>
  );
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

/** 82% is a problem against a target of 90 and a triumph against 80. */
function verdict(actual: number, target: number): string {
  if (actual >= target - 0.03) return 'done';
  if (actual >= target - 0.1) return '';
  return 'due';
}
function verdictWord(actual: number, target: number): string {
  if (actual >= target - 0.03) return 'on target';
  if (actual >= target - 0.1) return 'a little under';
  return 'harder than you asked for';
}
