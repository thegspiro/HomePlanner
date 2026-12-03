/**
 * The parents' wall settings, Burrow Koin: what the kids asked for, approved or refused (run ISA wall-kit, ISC-83, ISC-140):
 * lane G's file, one section of /wall-settings (WallSettings.tsx). A parent
 * signed in on a phone sets it here; nothing in it is reachable from the wall.
 *
 * Approved mockup beats-9-parents.html, screen 2: each request a girl made at
 * the wall, what it costs and what she has left after it (her Koin is already
 * set aside), and one tap says yes or sends it back. No extra step. If the other
 * parent answered first, the tap says who and how, and nothing changes.
 */
import { useState } from 'react';
import { houseTimeZone } from '../../../wall/home/header.ts';
import type { WallSettingsSectionProps } from '../sections.ts';
import { KoinHead, KoinWaiting, useKoinFamily } from './KoinParts.tsx';
import { answeredWords, answerReplyWords, koinWords, sendAnswer, sendFailureWords, type KoinFamily } from './koin-client.ts';

export const READY: boolean = true;

const time = (at: string) => new Date(at).toLocaleTimeString('en-US', { timeZone: houseTimeZone(), hour: 'numeric', minute: '2-digit' });

export function AsksView({ asks, saving, message, onAnswer }: { asks: KoinFamily['asks']; saving: number | null; message: string; onAnswer: (seq: number, yes: boolean) => void }) {
  return (
    <>
      {message ? <p className="koin-message" role="status">{message}</p> : null}
      {asks.waiting.length ? asks.waiting.map((ask) => (
        <section key={ask.seq} className="card koin-card koin-ask-card" aria-label={`${ask.name} asked for ${ask.item_name}`} data-koin-ask={ask.seq}>
          <p className="koin-ask-who"><b>{ask.name}</b> asked for this at the wall, {time(ask.at)}</p>
          <p className="koin-ask-item"><b>{ask.item_name}</b><span>{ask.price} Koin</span></p>
          <p className="koin-ask-after">Set aside {ask.price} · left after {koinWords(ask.balance)}</p>
          <div className="koin-choice">
            <button type="button" className="btn koin-send" disabled={saving === ask.seq} onClick={() => onAnswer(ask.seq, true)}>Approve</button>
            <button type="button" className="btn btn-quiet koin-send" disabled={saving === ask.seq} onClick={() => onAnswer(ask.seq, false)}>Send back</button>
          </div>
        </section>
      )) : <p className="koin-empty">Nothing is waiting. When a kid asks at the wall, it shows here.</p>}
      {asks.answered_today.length ? (
        <section className="card koin-card" aria-label="Answered today">
          <h2 className="label">Answered today</h2>
          {asks.answered_today.map((a) => <p key={a.seq} className="koin-answered-line"><b>{a.name} · {a.item_name}</b><span>{answeredWords(a)}</span></p>)}
        </section>
      ) : null}
    </>
  );
}

export function AsksSection({ go }: WallSettingsSectionProps) {
  const { family, problem, reload } = useKoinFamily();
  const [saving, setSaving] = useState<number | null>(null), [message, setMessage] = useState('');
  const onAnswer = async (seq: number, yes: boolean) => {
    const ask = family?.asks.waiting.find((a) => a.seq === seq);
    if (!ask || saving !== null) return;
    setSaving(seq); setMessage('');
    try { const reply = await sendAnswer(seq, yes); setMessage(answerReplyWords(reply, ask.item_name, ask.name)); await reload(); }
    catch (error) { setMessage(sendFailureWords(error, 'Tap it again: a request is answered once, and a second tap says who answered.')); }
    finally { setSaving(null); }
  };
  const waiting = family?.asks.waiting.length ?? 0;
  return (
    <section className="koin-page" aria-label="Asks">
      <KoinHead title="Asks" sub={family ? (waiting ? `${waiting} waiting for you` : 'nothing waiting') : 'what the kids asked for'} go={go} />
      {family ? <AsksView asks={family.asks} saving={saving} message={message} onAnswer={(seq, yes) => void onAnswer(seq, yes)} /> : <KoinWaiting problem={problem} message={message} opening="Opening the asks…" />}
    </section>
  );
}
