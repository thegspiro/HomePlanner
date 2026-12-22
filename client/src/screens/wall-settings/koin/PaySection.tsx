/**
 * The parents' wall settings, Burrow Koin: what each task and zone pays (run ISA wall-kit, ISC-76, ISC-121):
 * lane G's file, one section of /wall-settings (WallSettings.tsx). A parent
 * signed in on a phone sets it here; nothing in it is reachable from the wall.
 *
 * Approved mockup beats-9-parents.html, screen 4: pick a girl, her switch, and
 * each of her tasks and zones with Less and More in whole Koin. A task pays the
 * same for every girl who does it; a change pays from the next tick on. One tap
 * sends it: there is no Save step.
 */
import { byKids } from '../../../words.ts';
import { useRef, useState } from 'react';
import type { WallSettingsSectionProps } from '../sections.ts';
import { GirlPicker, KoinHead, KoinWaiting, useKoinFamily } from './KoinParts.tsx';
import { payWords, sendEarns, sendFailureWords, sendPay, stepPay, tasksOf, type KoinFamily, type KoinTask } from './koin-client.ts';

export const READY: boolean = true;

export type PayActions = { onPick: (girl: string) => void; onEarns: (girl: string, earns: boolean) => void; onPay: (task: KoinTask, koin: number) => void };

export function PayView({ family, picked, saving, message, actions }: { family: KoinFamily; picked: string | null; saving: string | null; message: string; actions: PayActions }) {
  const girl = family.people.find((p) => p.id === picked) ?? null;
  const tasks = girl ? tasksOf(family, girl.id) : [];
  return (
    <>
      <GirlPicker girls={family.people} picked={picked} onPick={actions.onPick} note="none" />
      {girl ? (
        <section className="card koin-card" aria-label={`What ${girl.name}'s jobs pay`}>
          <button type="button" className="btn btn-quiet koin-switch" aria-pressed={girl.earns} disabled={saving !== null} onClick={() => actions.onEarns(girl.id, !girl.earns)}>
            <span>{girl.name} earns Koin</span><b className="koin-switch-word">{girl.earns ? 'On' : 'Off'}</b>
          </button>
          {tasks.length ? null : <p className="koin-empty">{girl.name} has no tasks or zones yet.</p>}
          {tasks.map((task) => (
            <div className="koin-pay" key={task.id} data-koin-task={task.id}>
              <div className="koin-pay-text">
                <b>{/ zone$/i.test(task.name) ? <span className="koin-zone">Zone</span> : null}{task.name}</b>
                <span>{payWords(task)}{task.who.length > 1 ? ' · the same for everyone who does it' : ''}</span>
              </div>
              <div className="koin-step" role="group" aria-label={`What ${task.name} pays`}>
                <button type="button" className="btn btn-quiet" aria-label={`Pay less for ${task.name}`} disabled={saving !== null || (task.pays ?? 0) <= 0} onClick={() => actions.onPay(task, stepPay(task.pays, -1))}>Less</button>
                <span className="koin-value">{task.pays ?? 0}</span>
                <button type="button" className="btn btn-quiet" aria-label={`Pay more for ${task.name}`} disabled={saving !== null} onClick={() => actions.onPay(task, stepPay(task.pays, 1))}>More</button>
              </div>
            </div>
          ))}
          <p className="koin-note">A change pays from their next tick on. What they have already earned stays as it was.</p>
        </section>
      ) : <p className="koin-empty">{byKids('Pick a kid to see what their jobs pay.', 'Pick a person to see what their jobs pay.')}</p>}
      {message ? <p className="koin-message" role="status">{message}</p> : null}
    </>
  );
}

export function PaySection({ go }: WallSettingsSectionProps) {
  const { family, problem, reload } = useKoinFamily();
  const [picked, setPicked] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  // One change at a time: every control waits while a write is out, so none is sent from numbers that write may change.
  const sending = useRef(false);
  const send = async (id: string, work: () => Promise<unknown>, done: string) => {
    if (sending.current) return;
    sending.current = true;
    setSaving(id); setMessage('');
    try { await work(); await reload(); setMessage(done); }
    // A pay is set, not added, so tapping again sends the same number and never pays twice.
    catch (error) { setMessage(sendFailureWords(error, 'Tap again to set it: it sends the same number, never more.')); }
    finally { sending.current = false; setSaving(null); }
  };
  const shown = picked ?? family?.people[0]?.id ?? null;
  return (
    <section className="koin-page" aria-label="What jobs pay">
      <KoinHead title="What jobs pay" sub="in whole Koin" go={go} />
      {family ? (
        <PayView family={family} picked={shown} saving={saving} message={message} actions={{
          onPick: setPicked,
          onEarns: (girl, earns) => void send(girl, () => sendEarns(girl, earns), earns ? 'Earns Koin now.' : 'They have stopped earning Koin.'),
          onPay: (task, koin) => void send(task.id, () => sendPay(task.id, koin), koin ? `${task.name} pays ${koin} Koin from the next tick.` : `${task.name} pays nothing now.`),
        }} />
      ) : <KoinWaiting problem={problem} message={message} opening="Opening what jobs pay…" />}
    </section>
  );
}
