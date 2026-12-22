/**
 * The parents' wall settings, Burrow Koin: which kids earn (run ISA wall-kit, ISC-139):
 * lane G's file, one section of /wall-settings (WallSettings.tsx). A parent
 * signed in on a phone sets it here; nothing in it is reachable from the wall.
 *
 * Only the girls are listed: a parent and a guest never earn. Each switch says
 * On or Off in words. Switching a girl off keeps what she has; she earns
 * nothing new until she is switched on again.
 */
import { byKids } from '../../../words.ts';
import { useRef, useState } from 'react';
import type { WallSettingsSectionProps } from '../sections.ts';
import { KoinHead, KoinWaiting, useKoinFamily } from './KoinParts.tsx';
import { koinWords, sendEarns, sendFailureWords, type KoinFamily } from './koin-client.ts';

export const READY: boolean = true;

export function EarnersView({ family, saving, message, onEarns }: { family: KoinFamily; saving: string | null; message: string; onEarns: (girl: string, earns: boolean) => void }) {
  return (
    <section className="card koin-card" aria-label="Who earns Koin">
      {family.people.map((girl) => (
        <button type="button" key={girl.id} className="btn btn-quiet koin-switch" aria-pressed={girl.earns} disabled={saving !== null} data-koin-girl={girl.id} onClick={() => onEarns(girl.id, !girl.earns)}>
          <span>{girl.name} earns Koin<small className="koin-switch-has">{koinWords(girl.balance)}</small></span><b className="koin-switch-word">{girl.earns ? 'On' : 'Off'}</b>
        </button>
      ))}
      <p className="koin-note">{byKids('Switched off, a kid keeps what they have and earns nothing new. Parents never earn.', 'Switched off, a person keeps what they have and earns nothing new.')}</p>
      {message ? <p className="koin-message" role="status">{message}</p> : null}
    </section>
  );
}

export function EarnersSection({ go }: WallSettingsSectionProps) {
  const { family, problem, reload } = useKoinFamily();
  const [saving, setSaving] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  // One switch at a time: every switch waits while a write is out (the same rule as what jobs pay).
  const sending = useRef(false);
  const onEarns = async (girl: string, earns: boolean) => {
    if (sending.current) return;
    sending.current = true;
    setSaving(girl); setMessage('');
    try { await sendEarns(girl, earns); await reload(); }
    catch (error) { setMessage(sendFailureWords(error, 'Tap again to set it: on or off is set, not added.')); }
    finally { sending.current = false; setSaving(null); }
  };
  return (
    <section className="koin-page" aria-label="Who earns Koin">
      <KoinHead title="Who earns Koin" sub={byKids('the kids a parent switches on', 'everyone you switch on')} go={go} />
      {family ? <EarnersView family={family} saving={saving} message={message} onEarns={(girl, earns) => void onEarns(girl, earns)} /> : <KoinWaiting problem={problem} message={message} opening="Opening who earns…" />}
    </section>
  );
}
