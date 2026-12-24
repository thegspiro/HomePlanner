import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { type GuidedTask, type GuidedView } from '../api.ts';
import { guidedCardsHref, guidedCommand, guidedFeedback, guidedInstruction, guidedTarget, saveGuided, type GuidedAction, type GuidedCommand } from '../guided-review.ts';
import { ReviewMasthead } from './Review.tsx';
import { memoryWords, words as houseWords } from '../words.ts';

export function GuidedLoadError({ onLeave, onRetry }: { onLeave: () => void; onRetry: () => void }) {
  return <div className="app guided-review"><div className="inner guided-inner">
    <ReviewMasthead onLeave={onLeave} sub="opening the book" />
    <p role="alert">Your saved practice could not be loaded.</p>
    <button className="guided-button" type="button" onClick={onRetry}>Try again</button>
  </div></div>;
}

export function GuidedReview({ initial, allowance, deckId, hasCards, onLeave, onModeChanged }: {
  initial: GuidedView; allowance: number; deckId?: string; hasCards: boolean; onLeave: () => void; onModeChanged: () => void;
}) {
  const [view, setView] = useState(initial);
  const [opening, setOpening] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pending = useRef<GuidedCommand | null>(null);
  const flight = useRef(false);
  const alive = useRef(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { void send(guidedCommand(initial, 'resume')); }, []);
  useEffect(() => { if (error) errorRef.current?.focus(); else heading.current?.focus(); }, [view, error]);

  async function send(command: GuidedCommand) {
    if (flight.current) return;
    flight.current = true;
    pending.current = command;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await saveGuided(command, deckId);
      if (!alive.current) return;
      pending.current = null;
      if (!result.view) { onModeChanged(); return; }
      setView(result.view);
      setOpening(false);
      if (result.changedElsewhere) setNotice('The saved task changed. Here is where you are now.');
    } catch {
      if (alive.current) setError('That save could not be confirmed. Try again to check and save this step.');
    } finally {
      flight.current = false;
      if (alive.current) setBusy(false);
    }
  }

  return <GuidedPractice view={view} opening={opening} busy={busy} error={error} notice={notice} heading={heading} errorRef={errorRef}
    allowance={allowance} deckId={deckId} hasCards={hasCards} onLeave={onLeave}
    onAction={action => { if (!pending.current) void send(guidedCommand(view, action)); }}
    onRetry={() => { if (pending.current) void send(pending.current); }} />;
}

export function GuidedPassage({ task }: { task: GuidedTask }) {
  if (task.kind === 'recall' && !task.showWords) {
    return <p className="guided-recall-space">Say the passage aloud, then turn it over to check.</p>;
  }
  const target = guidedTarget(task);
  return <p className="guided-scripture">{task.tokens.map((token, index) => {
    const position = token.word === null ? 'visible' : task.positions[token.word];
    if (position !== 'visible' && token.word !== null) {
      const letter = position === 'first-letter' ? [...token.text][0] : null;
      if (task.kind === 'supported' && letter) return letter;
      return <span key={index} className="guided-blank" role="img"
        aria-label={letter ? `Missing word, first letter ${letter}` : 'Missing word'}>{letter ?? '\u00a0\u00a0\u00a0\u00a0'}</span>;
    }
    return target && token.word !== null && token.word >= target.start && token.word < target.end
      ? <span key={index} className="guided-answer-word">{token.text}</span> : token.text;
  })}</p>;
}

export function GuidedPractice({ view, allowance, opening = false, busy, error, notice, heading, errorRef, deckId, hasCards, onLeave, onAction, onRetry }: {
  view: GuidedView; busy: boolean; error: string; notice: string;
  opening?: boolean;
  allowance: number;
  heading?: RefObject<HTMLHeadingElement | null>; errorRef?: RefObject<HTMLDivElement | null>;
  deckId?: string; hasCards: boolean; onLeave: () => void;
  onAction: (action: GuidedAction) => void; onRetry: () => void;
}) {
  const task = view.task;
  const stopped = view.finished || !task;
  const minutes = `${allowance} ${allowance === 1 ? 'minute' : 'minutes'}`;
  const label = task?.kind === 'recall' ? 'Unaided recall' : task?.kind === 'supported' ? 'First-letter practice' : 'Guided learning';
  const button = (text: string, action: GuidedAction, outline = false): ReactNode =>
    <button type="button" className={`guided-button${outline ? ' guided-outline' : ''}`} disabled={busy || !!error}
      onClick={event => { if (event.detail < 2) onAction(action); }}>{text}</button>;
  return <div className="app guided-review"><div className="weave" /><div className="inner guided-inner">
    <ReviewMasthead onLeave={onLeave} sub={memoryWords().set === 'verses' ? 'A little scripture, learned together.' : `A few ${memoryWords().many}, learned together.`} />
    <section aria-label={memoryWords().set === 'verses' ? 'Scripture practice' : 'Practice'} aria-busy={busy || (opening && !error)}>
      <div className="guided-session-line"><span>{label} · about {minutes}</span>
        <span>{Math.floor(view.spentMs / 60000)} of {minutes} used</span></div>
      {opening ? <p className="guided-status" role="status">Opening your practice…</p> : stopped ? <>
        <article className="guided-card">
          <p className="guided-reference">A small step, taken</p>
          <h2 className="guided-summary-heading" tabIndex={-1} ref={heading}>A good place to stop.</h2>
          <p className="guided-summary-copy">{view.stop?.reason === 'ten minutes done' ? `About ${minutes} is a good place to pause.`
            : view.stop?.reason === 'nothing ready' ? "Everything that's ready today is done. More opens tomorrow."
              : view.finished ? 'You can stop while the work still feels manageable.' : 'Nothing is ready for more practice right now.'}</p>
          {view.finished ? <p>Finished for now</p> : !view.stop ? <p>No current task</p> : null}
          {view.stop && view.stop.unservedDueRecalls > 0 ? <p>{view.stop.unservedDueRecalls} {view.stop.unservedDueRecalls === 1 ? 'passage' : 'passages'} still waiting for a memory check.</p> : null}
          <p className="guided-small-copy">Your place is saved. You can come back to it.</p>
        </article>
        <div className="guided-actions">
          {view.finished ? button('Resume', 'resume') : !view.stop ? button('Load current task', 'resume') : null}
          <button className="guided-button guided-outline" type="button" onClick={onLeave}>Back to {houseWords().house.mid}</button>
        </div>
      </> : <>
        {task.kind === 'supported' ? <p className="guided-context">First letters are here to help.</p> : null}
        <article className="guided-card" aria-labelledby="guided-step-heading">
          <p className="guided-reference">{task.reference}</p>
          <h2 id="guided-step-heading" className="guided-instruction" tabIndex={-1} ref={heading}>{guidedInstruction(task)}</h2>
          {task.cue && task.kind === 'target' && task.phase === 'question' ? <p className="guided-support-label">First letters are here to help.</p> : null}
          <GuidedPassage task={task} />
        </article>
        <div className="guided-actions">
          {task.phase === 'feedback' ? button('Continue', 'continue')
            : task.kind === 'read' ? button('Ready to try', 'ready')
              : task.phase === 'question' ? <>{button('Show answer', 'reveal')}{button(task.kind === 'recall' ? 'Read with support' : 'Help me', 'help', true)}</>
                : <>{button(task.kind === 'recall' ? 'I remembered it' : 'I said it', 'success')}
                  {button(task.kind === 'recall' ? 'I needed help' : 'I missed it', 'miss', true)}</>}
        </div>
        {task.phase === 'feedback' ? <p className="guided-feedback" role="status">{guidedFeedback(task)}</p> : null}
        <button className="guided-text-button guided-finish" type="button" disabled={busy || !!error} onClick={() => onAction('finish')}>Finish for now</button>
      </>}
      {busy && !opening ? <p className="guided-status" role="status">Saving your place…</p> : null}
      {notice ? <p className="guided-status" role="status">{notice}</p> : null}
      {error ? <div className="guided-error" role="alert" tabIndex={-1} ref={errorRef}>
        <p>{error}</p><button className="guided-button guided-outline" type="button" disabled={busy} onClick={onRetry}>Try again</button>
      </div> : null}
      {hasCards ? <a className="guided-text-button" href={guidedCardsHref(deckId)}>Study cards</a> : null}
    </section>
    <p className="guided-footer">One small step is enough for today.</p>
  </div></div>;
}
