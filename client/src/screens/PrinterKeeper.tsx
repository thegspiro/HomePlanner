/**
 * THE KEEPER'S DESK — the daily printout (spec docs/superpowers/specs/2026-12-09-daily-printout-ui-design.md, §3;
 * approved mockup var/mockup-printer.html, redrawn 2026-12-12).
 *
 * One row per person who could get a slip (the server leaves guests out): their time, an on/off switch, and More,
 * which holds what prints, the optional Home Assistant helper, a test print and today's slip as it will print. Each
 * change saves on its own through the existing routes and reads the desk again, so the row always shows what the
 * server holds. The server cannot see the printer, and the words never claim it can.
 */
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import {
  api,
  isRefusal,
  PRINT_SECTIONS,
  type AdminPrinter,
  type AdminPrinterPatch,
  type AdminPrinterPerson,
  type PrintSection,
} from '../api.ts';
import { kept } from '../kept.ts';
import './printer-keeper.css';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const SECTION_WORD: Record<PrintSection, string> = { weather: 'Weather', calendar: 'Calendar', tasks: 'Tasks' };

/** The section list after one tap: on goes off, off comes on in the slip's own order; the last one never goes off. */
export function toggleSection(current: readonly PrintSection[], section: PrintSection): PrintSection[] {
  if (current.includes(section)) {
    return current.length === 1 ? [...current] : current.filter((s) => s !== section);
  }
  return PRINT_SECTIONS.filter((s) => s === section || current.includes(s));
}

/** The helper field's patch: trimmed, and an empty field clears the helper (the server reads "" as none). */
export function helperPatch(value: string): { ha_entity: string } {
  return { ha_entity: value.trim() };
}

/** The line under a person's name: off, what prints, or that their helper did not answer and which time stands in. */
export function personSummary(person: AdminPrinterPerson): { text: string; warn: boolean } {
  if (!person.enabled) return { text: 'Off', warn: false };
  if (person.ha_entity && person.effective?.from === 'fallback') {
    return { text: `⚠ Home Assistant didn’t answer · printing at ${person.effective.time} instead`, warn: true };
  }
  const words = person.sections.map((s, i) => (i === 0 ? SECTION_WORD[s] : SECTION_WORD[s].toLowerCase()));
  return { text: words.join(' · '), warn: false };
}

export type PrinterRowViewProps = {
  person: AdminPrinterPerson;
  open: boolean;
  busy: boolean;
  /** The server's own words for the last change that failed on this row. */
  problem: string | null;
  /** Today's slip as it will print, once read. */
  preview: string | null;
  /** What became of the last test print. */
  testNote: string | null;
  onPatch: (patch: AdminPrinterPatch) => void;
  onToggleOpen: () => void;
  onTest: () => void;
};

/** One person's row, and their More panel when it is open. A plain function of its props. */
export function PrinterRowView({ person, open, busy, problem, preview, testNote, onPatch, onToggleOpen, onTest }: PrinterRowViewProps) {
  const summary = personSummary(person);
  const fromHelper = person.enabled && person.effective?.from === 'home-assistant';
  const panelId = `pr-more-${person.user_id}`;
  // Every edit but the switch carries the on/off the row shows: a person never set up has no settings row yet, and the
  // server's first row for them is on, so a first edit to their sections, helper or time would otherwise turn on a
  // slip the desk showed as off.
  const edit = (change: AdminPrinterPatch) => onPatch({ ...change, enabled: person.enabled });

  // Saved when the field is left (or on Enter), never on each edit: a time field reports a whole value after every
  // segment typed, so saving on change would save 07:03 on the way from 07:00 to 07:30.
  const saveTime = (event: FocusEvent<HTMLInputElement>) => {
    const value = event.currentTarget.value;
    if (TIME.test(value) && value !== person.fallback_time) edit({ fallback_time: value });
  };
  const saveHelper = (event: FocusEvent<HTMLInputElement>) => {
    const patch = helperPatch(event.currentTarget.value);
    if (patch.ha_entity !== (person.ha_entity ?? '')) edit(patch);
  };

  return (
    <div className="pr-row" data-person={person.user_id}>
      <span className="ad-person-glyph" aria-hidden="true">{person.glyph}</span>
      <span className="ad-person-copy">
        <strong>{person.name}</strong>
        <small className={summary.warn ? 'pr-warn' : undefined}>{summary.text}</small>
      </span>
      {fromHelper ? (
        <span className="pr-time pr-ha">{person.effective!.time}<small>from Home Assistant</small></span>
      ) : (
        <label className="pr-time">
          <span className="pr-sr">{person.name}&apos;s print time</span>
          <input
            key={person.fallback_time}
            type="time"
            defaultValue={person.fallback_time}
            disabled={!person.enabled}
            onBlur={saveTime}
            onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
          />
        </label>
      )}
      <button
        className="pr-switch"
        type="button"
        role="switch"
        aria-checked={person.enabled}
        aria-label={`${person.name}'s daily slip`}
        disabled={busy}
        onClick={() => onPatch({ enabled: !person.enabled })}
      >
        <span className="pr-track" aria-hidden="true"><span className="pr-knob" /></span>
        {person.enabled ? 'On' : 'Off'}
      </button>
      <button className="ad-button pr-more" type="button" aria-expanded={open} aria-controls={panelId} onClick={onToggleOpen}>
        {open ? 'Less' : 'More'}
      </button>
      {problem ? <p className="pr-problem" role="alert">{problem}</p> : null}
      {open ? (
        <div className="pr-panel" id={panelId}>
          <div className="pr-panel-settings">
            <div className="ad-field">
              <span>What prints</span>
              <div className="pr-chips">
                {PRINT_SECTIONS.map((section) => (
                  <button
                    key={section}
                    className="pr-chip"
                    type="button"
                    aria-pressed={person.sections.includes(section)}
                    disabled={busy}
                    onClick={() => {
                      const next = toggleSection(person.sections, section);
                      if (next.length !== person.sections.length) edit({ sections: next });
                    }}
                  >
                    {SECTION_WORD[section]}
                  </button>
                ))}
              </div>
              <small>At least one stays on.</small>
            </div>
            <label className="ad-field">
              Home Assistant time helper
              <input
                key={person.ha_entity ?? ''}
                defaultValue={person.ha_entity ?? ''}
                placeholder="input_datetime.print_time"
                spellCheck={false}
                autoCapitalize="off"
                disabled={busy}
                onBlur={saveHelper}
              />
              <small>Optional. Its time wins while Home Assistant answers. Leave it empty to use the time above.</small>
            </label>
            <div className="ad-actions">
              <button className="ad-button ad-button-primary btn" type="button" disabled={busy} onClick={onTest}>Print a test now</button>
              {testNote ? <span className="pr-test-note" role="status">{testNote}</span> : null}
            </div>
          </div>
          <div className="pr-panel-slip">
            <span className="ad-field">Today&apos;s slip</span>
            <pre className="pr-slip" aria-label={`${person.name}'s slip for today`}>{preview ?? 'Reading the slip…'}</pre>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'The Keeper\'s Desk did not answer.';
}

/** The tab itself: reads the desk, and saves each change on its own. */
export function PrinterKeeperArea() {
  const [printer, setPrinter] = useState<AdminPrinter | null>(() => kept(() => api.adminPrinter()) ?? null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [testNotes, setTestNotes] = useState<Record<string, string>>({});
  // A change on its way, set at the tap so a second tap on the same desk before the next draw sends nothing.
  const sending = useRef(false);

  function load() {
    api.adminPrinter()
      .then((read) => { setPrinter(read); setNotice(null); })
      .catch((error: unknown) => {
        if (isRefusal(error)) setPrinter(null);
        setNotice(message(error));
      });
  }

  function readPreview(id: string) {
    api.adminPrinterPreview(id)
      .then((read) => setPreviews((all) => ({ ...all, [id]: read.text })))
      .catch((error: unknown) => setProblems((all) => ({ ...all, [id]: message(error) })));
  }

  useEffect(() => { load(); }, []);

  async function patch(id: string, change: AdminPrinterPatch) {
    if (sending.current) return;
    sending.current = true;
    setBusy(id);
    setProblems((all) => { const { [id]: _gone, ...rest } = all; return rest; });
    try {
      await api.adminPrinterPatch(id, change);
      load();
      if (open === id && change.sections) readPreview(id);
    } catch (error) {
      const words = message(error);
      setProblems((all) => ({ ...all, [id]: words }));
      load();
    } finally {
      sending.current = false;
      setBusy(null);
    }
  }

  async function testPrint(id: string) {
    if (sending.current) return;
    sending.current = true;
    setBusy(id);
    try {
      await api.adminPrinterTest(id);
      setTestNotes((all) => ({ ...all, [id]: 'Test sent · waiting for the printer' }));
      load();
    } catch (error) {
      const words = message(error);
      setProblems((all) => ({ ...all, [id]: words }));
    } finally {
      sending.current = false;
      setBusy(null);
    }
  }

  function toggleOpen(id: string) {
    const opening = open !== id;
    setOpen(opening ? id : null);
    if (opening) readPreview(id);
  }

  const pending = printer?.pending ?? 0;
  return (
    <section className="ad-section pr-section" aria-labelledby="pr-heading">
      <div className="ad-section-head">
        <div>
          <p className="label">Daily printout</p>
          <h1 id="pr-heading">A slip for each person, every morning</h1>
        </div>
        {printer ? (
          <span className="pr-head-pill" data-waiting={pending > 0 ? 'true' : undefined} role="status">
            {pending > 0 ? `${pending} waiting for the printer` : 'Nothing waiting'}
          </span>
        ) : null}
      </div>
      <p className="pr-intro">
        Each person who is on gets their day on the receipt printer at their time
        {printer ? ` (house time, ${printer.zone})` : ''}: the weather, their calendar and their tasks. If the printer is
        off, the slip waits and prints when it&apos;s back. The server can&apos;t see whether the printer is on.
      </p>
      {notice ? <p className="ad-notice" role="status">{notice}</p> : null}
      {printer ? (
        <div className="card ad-card pr-rows">
          {printer.people.length === 0 ? <p className="ad-roster-empty">Nobody here can get a slip yet.</p> : null}
          {printer.people.map((person) => (
            <PrinterRowView
              key={person.user_id}
              person={person}
              open={open === person.user_id}
              busy={busy === person.user_id}
              problem={problems[person.user_id] ?? null}
              preview={previews[person.user_id] ?? null}
              testNote={testNotes[person.user_id] ?? null}
              onPatch={(change) => void patch(person.user_id, change)}
              onToggleOpen={() => toggleOpen(person.user_id)}
              onTest={() => void testPrint(person.user_id)}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}
