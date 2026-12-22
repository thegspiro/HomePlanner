/**
 * The parents' wall settings, Burrow Koin given or taken by hand, with a reason (run ISA wall-kit, ISC-85):
 * lane G's file, one section of /wall-settings (WallSettings.tsx). A parent
 * signed in on a phone sets it here; nothing in it is reachable from the wall.
 *
 * Approved mockup beats-9-parents.html, screen 3: pick a girl, Give or Take,
 * how many, why; the page shows her balance before and after, and one tap
 * sends it. A take never puts her below zero. The entry carries its own key,
 * kept until the server answers, so a retry never gives twice.
 */
import { byKids } from '../../../words.ts';
import { useRef, useState } from 'react';
import type { WallSettingsSectionProps } from '../sections.ts';
import { GirlPicker, KoinHead, KoinWaiting, useKoinFamily } from './KoinParts.tsx';
import { entryWords, handCheck, koinWords, newRequestKey, sendFailureWords, sendHand, type KoinFamily } from './koin-client.ts';

export const READY: boolean = true;

export const HAND_CHOICES = [1, 2, 5, 10] as const;

export type GiveDraft = { girl: string | null; give: boolean; amount: number; reason: string };
export type GiveActions = { onDraft: (draft: GiveDraft) => void; onSend: () => void };

export function GiveView({ family, draft, saving, message, actions }: { family: KoinFamily; draft: GiveDraft; saving: boolean; message: string; actions: GiveActions }) {
  const girl = family.people.find((p) => p.id === draft.girl) ?? null;
  const check = girl ? handCheck(girl, draft.give, draft.amount, draft.reason) : null;
  const set = (change: Partial<GiveDraft>) => { if (!saving) actions.onDraft({ ...draft, ...change }); };
  return (
    <>
      <GirlPicker girls={family.people} picked={draft.girl} onPick={(id) => set({ girl: id })} note="balance" />
      {girl ? (
        <section className="card koin-card" aria-label={`Give or take for ${girl.name}`}>
          <div className="koin-choice" role="group" aria-label="Give or take">
            <button type="button" className="btn btn-quiet" aria-pressed={draft.give} disabled={saving} onClick={() => set({ give: true })}>Give</button>
            <button type="button" className="btn btn-quiet" aria-pressed={!draft.give} disabled={saving} onClick={() => set({ give: false })}>Take</button>
          </div>
          <div className="koin-choice" role="group" aria-label="How many">
            {HAND_CHOICES.map((n) => <button type="button" key={n} className="btn btn-quiet" aria-pressed={draft.amount === n} disabled={saving} onClick={() => set({ amount: n })}>{n}</button>)}
          </div>
          <label className="tasks-field">Or type how many
            <input type="number" inputMode="numeric" min={1} max={1000} step={1} value={draft.amount || ''} disabled={saving}
              onChange={(e) => { const amount = Number(e.currentTarget.value); set({ amount }); }} />
          </label>
          <label className="tasks-field">Why (they read this at the wall)
            <input type="text" maxLength={140} value={draft.reason} disabled={saving} onChange={(e) => { const reason = e.currentTarget.value; set({ reason }); }} />
          </label>
          {check?.ok ? <p className="koin-after">{girl.name}: {koinWords(girl.balance)}, then {koinWords(check.after)}</p> : null}
          {check && !check.ok ? <p className="koin-why">{check.why}</p> : null}
          <button type="button" className="btn koin-send" disabled={saving || !check?.ok} onClick={actions.onSend}>{check?.ok ? check.label : draft.give ? 'Give' : 'Take'}</button>
          {girl.history.length ? (
            <details className="koin-history"><summary>{girl.name}'s newest Koin</summary>
              <ul>{girl.history.slice(0, 10).map((entry) => <li key={entry.seq}>{entryWords(entry)}</li>)}</ul>
            </details>
          ) : null}
        </section>
      ) : <p className="koin-empty">{byKids('Pick a kid to give or take Koin.', 'Pick a person to give or take Koin.')}</p>}
      {message ? <p className="koin-message" role="status">{message}</p> : null}
    </>
  );
}

export function GiveSection({ go }: WallSettingsSectionProps) {
  const { family, problem, reload } = useKoinFamily();
  const [draft, setDraft] = useState<GiveDraft>({ girl: null, give: true, amount: 5, reason: '' });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const savingRef = useRef(false);
  // One key per entry: a new draft gets a new key, a retry of the same draft keeps it.
  const key = useRef(newRequestKey());
  const onDraft = (next: GiveDraft) => {
    if (savingRef.current) return;
    // Tapping what is already picked changes nothing, so it keeps the key: a retry after a lost answer never gives twice.
    const same = next.girl === draft.girl && next.give === draft.give && next.amount === draft.amount && next.reason === draft.reason;
    if (!same) key.current = newRequestKey();
    setDraft(next); setMessage('');
  };
  const onSend = async () => {
    if (savingRef.current) return;
    const girl = family?.people.find((p) => p.id === draft.girl);
    if (!girl || !handCheck(girl, draft.give, draft.amount, draft.reason).ok) return;
    const sent = { ...draft }, requestKey = key.current;
    savingRef.current = true;
    setSaving(true); setMessage('');
    try {
      const answer = await sendHand({ user_id: girl.id, amount: sent.give ? sent.amount : -sent.amount, reason: sent.reason.trim(), request_key: requestKey });
      key.current = newRequestKey();
      if (answer.state === 'cannot_afford') setMessage(`${girl.name} has ${koinWords(answer.balance)}. Taking can't put them below zero.`);
      else { setMessage(`${sent.give ? 'Given' : 'Taken'}. ${girl.name} now has ${koinWords(answer.balance)}.`); setDraft({ ...sent, reason: '' }); }
      await reload();
    } catch (error) {
      // The key is kept, so tapping the same button again is answered with the first entry if it was saved.
      setMessage(sendFailureWords(error, `Tap ${sent.give ? 'Give' : 'Take'} again to check: it will not ${sent.give ? 'give' : 'take'} twice. Change anything first and it is a new entry.`));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  return (
    <section className="koin-page" aria-label="Give or take Koin">
      <KoinHead title="Give or take" sub="Koin by hand" go={go} />
      {family ? <GiveView family={family} draft={draft} saving={saving} message={message} actions={{ onDraft, onSend: () => void onSend() }} /> : <KoinWaiting problem={problem} message={message} opening={byKids('Opening the kids’ Koin…', 'Opening everyone’s Koin…')} />}
    </section>
  );
}
