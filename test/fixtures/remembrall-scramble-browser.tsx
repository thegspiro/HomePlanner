/** Browser proof using a card emitted by the real queue. No server or writes. */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { QueueCard } from '../../client/src/api.ts';
import {
  ReviewCard, ReviewMasthead, reviewSub, scrambleReducer,
  type ScrambleState,
} from '../../client/src/screens/Review.tsx';
import '../../client/src/app.css';
import '../../client/src/family-shell.css';

const card: QueueCard = JSON.parse(
  document.getElementById('scramble-payload')!.textContent!,
);

function Proof() {
  const [shown, setShown] = useState(false);
  const [scrambles, setScrambles] = useState<ScrambleState>({});
  const [answer, setAnswer] = useState<number | null>(null);
  return (
    <div className="app">
      <div className="weave" />
      <div className="inner touch">
        <ReviewMasthead onLeave={() => undefined} sub={reviewSub(card, 0, 1)} />
        <div className="pad">
          <ReviewCard
            card={card}
            shown={shown}
            busy={false}
            scrambleOrder={scrambles[card.card_id] ?? []}
            scrambleFocus={null}
            onScrambleAction={(action) =>
              setScrambles((current) => scrambleReducer(current, action))
            }
            onReveal={() => setShown(true)}
            onAnswer={setAnswer}
          />
          {answer !== null && (
            <p role="status" className="work-caption">
              Fixture received rating {answer}; no family history changed.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Proof />);
