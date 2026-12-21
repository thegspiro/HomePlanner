import { byKids } from './words.ts';
import { useEffect, useRef, useState } from 'react';
import { api, isRefusal, type GuidedPrefs } from './api.ts';
import { guidedMinutes } from './guided-review.ts';
import { afterSave, edited, readSince, saveLanded, shown, type Edit } from './draft.ts';
import { kept } from './kept.ts';

/** Owns only these two grown-up dials, alongside the existing legacy settings. */
export function GuidedSettings({ keeper, user }: { keeper: boolean; user?: string }) {
  const [prefsHeld, setPrefs] = useState<GuidedPrefs | null>(() => kept(() => api.guidedPrefs(user)) ?? null);
  // Only the minutes the grown-up typed are held; the field shows the server's minutes until then (draft.ts), so no
  // answer to a read, or to the switch's save, replaces what was typed.
  const [minutesEdit, setMinutesEdit] = useState<Edit<string>>(null);
  const minutes = shown(minutesEdit, prefsHeld ? String(prefsHeld.guided_minutes) : '');
  const [busy, setBusy] = useState(false);
  const [errorHeld, setError] = useState('');
  const [noticeHeld, setNotice] = useState('');
  const flight = useRef(false);
  const alive = useRef(true);
  // An answer to a read sent before the last successful save never lands: the read is sent again (draft.ts).
  const saves = useRef(0);
  // Both parents key this component by person. Handed another person in place all the same, it shows nothing of the
  // last person's settings, typing or lines from that very render, reads the new person's, and drops any answer
  // about the last one.
  const [prefsUser, setPrefsUser] = useState(user);
  const same = prefsUser === user;
  if (!same) {
    setPrefsUser(user); setPrefs(kept(() => api.guidedPrefs(user)) ?? null); setMinutesEdit(null); setError(''); setNotice('');
  }
  const userNow = useRef(user);
  userNow.current = user;
  async function load() {
    const asked = user;
    setError('');
    try {
      const next = await readSince(saves, () => api.guidedPrefs(user));
      if (!alive.current || userNow.current !== asked) return;
      setPrefs(next);
    } catch (cause) {
      if (!alive.current || userNow.current !== asked) return;
      if (isRefusal(cause)) setPrefs(null);        // a refused copy comes down; any other failure keeps it (ISC-94, ISC-36)
      setError('Guided learning settings could not be loaded.');
    }
  }
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, [user]);
  async function save(patch: Pick<Partial<GuidedPrefs>, 'guided_learning' | 'guided_minutes'>, sent: Edit<string> = null) {
    if (!keeper || flight.current) return;
    flight.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    const asked = user;
    try {
      const next = await api.setGuidedPrefs(patch, user);
      saveLanded(saves);
      if (!alive.current || userNow.current !== asked) return;
      setPrefs(next);
      if (patch.guided_minutes !== undefined) setMinutesEdit((current) => afterSave(current, sent));
      setNotice('Guided learning settings saved.');
    } catch {
      if (alive.current) setError('Those settings did not save. Please try again.');
    } finally {
      flight.current = false;
      if (alive.current) setBusy(false);
    }
  }
  // The render in which another person arrives draws none of the last person's state (React draws it again at once).
  const prefs = same ? prefsHeld : null, error = same ? errorHeld : '', notice = same ? noticeHeld : '';
  return <section className="guided-settings" aria-label="Guided learning settings" aria-busy={busy}>
    <p className="label">Guided learning</p>
    {prefs ? <>
      <p>{prefs.guided_learning ? 'On' : 'Off'} · {prefs.guided_minutes} {prefs.guided_minutes === 1 ? 'minute' : 'minutes'} a day</p>
      {keeper ? <>
        <button type="button" className="guided-settings-button btn btn-quiet" role="switch" aria-checked={prefs.guided_learning}
          aria-label="Guided learning" disabled={busy} onClick={() => void save({ guided_learning: !prefs.guided_learning })}>
          Guided learning: {prefs.guided_learning ? 'On' : 'Off'}
        </button>
        <form className="guided-settings-form" onSubmit={event => {
          event.preventDefault();
          const value = guidedMinutes(minutes);
          if (value === null) { setError('Choose a whole number of minutes from 1 to 60.'); return; }
          void save({ guided_minutes: value }, minutesEdit);
        }}>
          <label>Minutes a day (1–60)
            <input type="number" min={1} max={60} step={1} required value={minutes} disabled={busy}
              onChange={event => setMinutesEdit(edited(event.currentTarget.value))} />
          </label>
          <button className="guided-settings-button btn btn-quiet" type="submit" disabled={busy}>Save minutes</button>
        </form>
      </> : <p className="meta">{byKids('A grown-up chooses guided learning and its minutes.', 'A Keeper chooses guided learning and its minutes.')}</p>}
    </> : !error ? <p>Loading guided learning settings…</p> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    {!prefs && error ? <button type="button" className="guided-settings-button" onClick={() => void load()}>Try again</button> : null}
  </section>;
}
