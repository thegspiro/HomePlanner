import { useEffect, useRef, useState } from 'react';
import type { ZoneSettings } from '../api.ts';
import type { TaskTransport } from '../tasks-client.ts';
import { byKids } from '../words.ts';

/**
 * ZONE MODE settings in the Tasks Keeper's desk (Phase 48, C25): how long a
 * session runs, the music, and the ten lines Pat says, in the desk's own form
 * style (`.tasks-field`, `.tasks-main`). Parents only: the server answers 403
 * to anyone else, and this section stays closed until it has the settings.
 */
export const ZONE_LINE_LABELS: [keyof ZoneSettings['lines'], string][] = [
  ['start', 'When it starts'],
  ['finished', 'When a kid finishes'],
  ['fifteen', 'Halfway, or fifteen minutes left'],
  ['five', 'Five minutes left'],
  ['one', 'Last call, one minute left'],
  ['sweep', 'Every zone is done'],
  ['buzzer', 'Time’s up'],
  ['extend', 'Five minutes added'],
  ['stop', 'When it is stopped early'],
  ['restart', 'When it starts over'],
];

type Draft = { minutes: string; music: string; lines: ZoneSettings['lines'] };
const draftOf = (s: ZoneSettings): Draft => ({ minutes: String(s.minutes), music: s.music ?? '', lines: { ...s.lines } });

/** Only what changed is sent; an empty music field is sent as null (voice and lights only). */
export function zoneSettingsPatch(saved: ZoneSettings, draft: Draft): Partial<ZoneSettings> | string {
  const patch: Partial<ZoneSettings> = {};
  const minutes = Number(draft.minutes);
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 120) return 'Minutes must be a whole number from 5 to 120.';
  if (minutes !== saved.minutes) patch.minutes = minutes;
  const music = draft.music.trim() || null;
  if (music !== saved.music) patch.music = music;
  const lines: Partial<ZoneSettings['lines']> = {};
  for (const [key] of ZONE_LINE_LABELS) {
    const value = draft.lines[key].trim();
    if (!value) return 'Every line needs some words.';
    if (value !== saved.lines[key]) lines[key] = value;
  }
  if (Object.keys(lines).length) patch.lines = lines as ZoneSettings['lines'];
  return patch;
}

export function ZoneSettingsSection({ request }: { request: TaskTransport }) {
  const [saved, setSaved] = useState<ZoneSettings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    request<ZoneSettings>('/zone-mode/settings').then(value => { if (mounted.current) { setSaved(value); setDraft(draftOf(value)); } }).catch(() => undefined);
    return () => { mounted.current = false; };
  }, [request]);
  if (!saved || !draft) return null;
  const save = async () => {
    const patch = zoneSettingsPatch(saved, draft);
    if (typeof patch === 'string') { setMessage(patch); return; }
    if (!Object.keys(patch).length) { setMessage('Nothing has changed.'); return; }
    setBusy(true); setMessage('');
    try {
      const value = await request<ZoneSettings>('/zone-mode/settings', 'PATCH', patch);
      if (!mounted.current) return;
      setSaved(value); setDraft(draftOf(value)); setMessage('Zone mode settings saved.');
    } catch (error) {
      if (mounted.current) setMessage(error instanceof Error ? error.message : 'The settings could not be saved.');
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  return (
    <details className="card zone-settings">
      <summary className="label">Zone mode · timed clean-up: minutes, music and what Pat says</summary>
      <form className="tasks-form" onSubmit={e => { e.preventDefault(); void save(); }}>
        <label className="tasks-field">How long it runs, in minutes
          <input type="number" inputMode="numeric" min={5} max={120} step={1} required value={draft.minutes} disabled={busy}
            onChange={e => { const minutes = e.currentTarget.value; setDraft(d => d && { ...d, minutes }); }} />
        </label>
        <label className="tasks-field">Music (a playlist name or link)
          <input type="text" maxLength={500} value={draft.music} disabled={busy} placeholder="None yet"
            onChange={e => { const music = e.currentTarget.value; setDraft(d => d && { ...d, music }); }} />
          <span className="tasks-meta">Leave empty for voice and lights only.</span>
        </label>
        <fieldset className="tasks-field">
          <legend className="label">What Pat says</legend>
          <p className="tasks-meta">These are filled in when Pat speaks: {'{name}'} is the {byKids('kid', 'person')} who finished, {'{minutes}'} is the number of minutes, and {'{open}'} is who still has which zones.</p>
          {ZONE_LINE_LABELS.map(([key, label]) => (
            <label className="tasks-field" key={key}>{key === 'finished' ? byKids(label, 'When someone finishes') : label}
              <input type="text" maxLength={400} required value={draft.lines[key]} disabled={busy}
                onChange={e => { const value = e.currentTarget.value; setDraft(d => d && { ...d, lines: { ...d.lines, [key]: value } }); }} />
            </label>
          ))}
        </fieldset>
        <button className="btn tasks-main" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save zone mode'}</button>
        <p className="tasks-meta" role="status">{message}</p>
      </form>
    </details>
  );
}
