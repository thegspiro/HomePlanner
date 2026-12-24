import type { ReactNode } from 'react';
import type { MediaSlot, RenderedCard } from './api.ts';
import { inMemoryWords } from './words.ts';

const BLANK = '————';

export function CardFace({
  card,
  shown,
  captionExtra,
  mediaBehavior = 'session',
  scrambleOrder = [],
  scrambleFocusIndex,
  onScramblePlace,
  onScrambleReturn,
}: {
  card: RenderedCard;
  shown: boolean;
  captionExtra?: ReactNode;
  mediaBehavior?: 'session' | 'preview';
  scrambleOrder?: number[];
  scrambleFocusIndex?: number;
  onScramblePlace?: (index: number) => void;
  onScrambleReturn?: (index: number) => void;
}) {
  const slot =
    mediaBehavior === 'preview'
      ? shown
        ? card.media?.front
        : undefined
      : shown
        ? card.media?.back
        : card.media?.front;
  const poemAnswer = card.mode !== 'basic' && hasLineBreak(card.answer);
  const poemPrompt = card.mode === 'name' && hasLineBreak(card.prompt);

  return (
    <>
      <p className="ref">
        {card.caption}
        {captionExtra}
      </p>

      <Attachments slot={slot} />

      {card.mode === 'read' ? (
        // The bottom rung asks nothing, so it has no two halves: the passage is
        // the prompt AND the answer, and `shown` never changes what is on the
        // card. The quiet line under it is the whole instruction.
        <>
          <p className={poemAnswer ? 'verse poem' : 'verse'}>
            {poemAnswer ? poemLines(card.answer, (line) => line) : card.answer}
          </p>
          <p className="read-aloud">read it out loud</p>
        </>
      ) : card.mode === 'scramble' ? (
        <ScrambleFace
          card={card}
          shown={shown}
          placed={scrambleOrder}
          focusIndex={scrambleFocusIndex}
          readOnly={mediaBehavior === 'preview'}
          onPlace={onScramblePlace}
          onReturn={onScrambleReturn}
        />
      ) : !shown ? (
        card.mode === 'cloze' ? (
          <p className={poemAnswer ? 'cloze poem' : 'cloze'}>
            {poemAnswer
              ? poemLines(card.prompt, renderBlanks)
              : renderBlanks(card.prompt)}
          </p>
        ) : card.mode === 'recall' ? (
          <p className="prompt">say it, then reveal</p>
        ) : (
          <p className={poemPrompt ? 'cloze poem' : 'cloze'}>
            {poemPrompt
              ? poemLines(card.prompt, (line) => line)
              : card.prompt}
          </p>
        )
      ) : (
        <p className={poemAnswer ? 'verse poem' : 'verse'}>
          {poemAnswer
            ? poemLines(card.answer, (line) => card.hidden.length ? highlight(line, card.hidden) : line)
            : card.hidden.length ? highlight(card.answer, card.hidden) : card.answer}
        </p>
      )}
    </>
  );
}

function hasLineBreak(text: string): boolean {
  return text.includes('\n') || text.includes('\r');
}

function poemLines(text: string, renderLine: (line: string) => ReactNode): ReactNode[] {
  return text.split(/\r\n|\r|\n/).map((line, index) => line.trim() === ''
    ? <span className="poem-gap" aria-hidden="true" key={index} />
    : <span className="poem-line" key={index}>{renderLine(line)}</span>);
}

function renderBlanks(prompt: string): ReactNode[] {
  return prompt.split(BLANK).map((piece, index, all) => (
    <span key={index}>
      {piece}
      {index < all.length - 1 ? (
        <span className="blank" aria-label="blank" role="img" />
      ) : null}
    </span>
  ));
}

export type ScrambleFeedback = {
  actual: string | null;
  expected: string;
  status: 'correct' | 'different' | 'missing';
};

export function isUsableScramble(
  card: RenderedCard,
): card is RenderedCard & { slips: string[]; order: number[] } {
  if (
    card.mode !== 'scramble' ||
    !Array.isArray(card.slips) ||
    !Array.isArray(card.order) ||
    card.slips.length < 3 ||
    card.order.length !== card.slips.length ||
    !card.slips.every((slip) => typeof slip === 'string' && slip.length > 0)
  ) {
    return false;
  }
  return (
    new Set(card.order).size === card.order.length &&
    card.order.every(
      (index) =>
        Number.isInteger(index) && index >= 0 && index < card.slips!.length,
    )
  );
}

function validPlaced(placed: number[], slipCount: number): number[] {
  const seen = new Set<number>();
  return placed.filter((index) => {
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= slipCount ||
      seen.has(index)
    ) {
      return false;
    }
    seen.add(index);
    return true;
  });
}

export function scrambleFeedback(
  card: RenderedCard,
  placed: number[],
): ScrambleFeedback[] {
  if (!isUsableScramble(card)) return [];
  const accepted = validPlaced(placed, card.slips.length);
  return card.order.map((expectedIndex, position) => {
    const actualIndex = accepted[position];
    const actual = actualIndex === undefined ? null : card.slips[actualIndex]!;
    const expected = card.slips[expectedIndex]!;
    return {
      actual,
      expected,
      status:
        actual === null
          ? 'missing'
          : actual === expected
            ? 'correct'
            : 'different',
    };
  });
}

function ScrambleFace({
  card,
  shown,
  placed,
  focusIndex,
  readOnly,
  onPlace,
  onReturn,
}: {
  card: RenderedCard;
  shown: boolean;
  placed: number[];
  focusIndex?: number;
  readOnly: boolean;
  onPlace?: (index: number) => void;
  onReturn?: (index: number) => void;
}) {
  if (!isUsableScramble(card)) {
    return (
      <p className="scramble-disabled" role="status">
        {readOnly
          ? 'This scramble is unavailable in preview.'
          : 'This scramble can’t open. Use More → Not today to set it aside.'}
      </p>
    );
  }

  const accepted = validPlaced(placed, card.slips.length);
  if (readOnly) {
    return (
      <div className="scramble-preview">
        <p className="scramble-readonly" role="note">
          Read-only preview — slips move during review.
        </p>
        {shown ? (
          <p className="verse">{card.answer}</p>
        ) : (
          <section
            className="scramble-zone"
            role="group"
            aria-label="Shuffled slips"
          >
            <h3 className="scramble-zone-label">Shuffled slips</h3>
            <div className="scramble-tray" role="list">
              {card.slips.map((slip, index) => (
                <span
                  className="scramble-item"
                  role="listitem"
                  key={index}
                >
                  <span className="scramble-chip scramble-chip-preview">
                    {slip}
                  </span>
                </span>
              ))}
            </div>
          </section>
        )}
      </div>
    );
  }

  if (shown) {
    return (
      <div className="scramble-reveal">
        <p className="verse">{card.answer}</p>
        <ol className="scramble-feedback" aria-label="Your scramble result">
          {scrambleFeedback(card, accepted).map((item, index) => (
            <li
              className={`scramble-result scramble-result-${item.status}`}
              data-result={item.status}
              key={index}
            >
              <span className="scramble-result-position">{index + 1}</span>
              <span className="scramble-result-actual">
                {item.actual ?? 'No slip placed'}
              </span>
              <span className="scramble-result-note">
                {item.status === 'correct'
                  ? 'Correct'
                  : item.status === 'different'
                    ? `Needed: ${item.expected}`
                    : `Missing: ${item.expected}`}
              </span>
            </li>
          ))}
        </ol>
      </div>
    );
  }

  const placedSet = new Set(accepted);
  return (
    <div className="scramble-card">
      <p className="scramble-instruction">{card.prompt}</p>
      <section className="scramble-zone" role="group" aria-label="Your answer">
        <h3 className="scramble-zone-label">Your answer</h3>
        <div className="scramble-answer" role="list">
          {accepted.length ? (
            accepted.map((index, position) => (
              <span className="scramble-item" role="listitem" key={index}>
                <button
                  type="button"
                  className="scramble-chip scramble-chip-placed"
                  aria-label={`Return answer position ${position + 1}, source slip ${index + 1} of ${card.slips.length}: ${card.slips[index]}`}
                  autoFocus={focusIndex === index}
                  disabled={!onReturn}
                  onClick={() => onReturn?.(index)}
                >
                  {card.slips[index]}
                </button>
              </span>
            ))
          ) : (
            <span className="scramble-answer-empty" role="listitem">
              {inMemoryWords('Tap the slips below to build the verse.')}
            </span>
          )}
        </div>
      </section>
      <section className="scramble-zone" role="group" aria-label="Slips to place">
        <h3 className="scramble-zone-label">Slips to place</h3>
        <div className="scramble-tray" role="list">
          {card.slips.map((slip, index) =>
            placedSet.has(index) ? null : (
              <span className="scramble-item" role="listitem" key={index}>
                <button
                  type="button"
                  className="scramble-chip scramble-chip-tray"
                  aria-label={`Place source slip ${index + 1} of ${card.slips.length}: ${slip}`}
                  autoFocus={focusIndex === index}
                  disabled={!onPlace}
                  onClick={() => onPlace?.(index)}
                >
                  {slip}
                </button>
              </span>
            ),
          )}
        </div>
      </section>
    </div>
  );
}

function Attachments({ slot }: { slot?: MediaSlot }) {
  if (!slot?.image && !slot?.audio) return null;
  return (
    <>
      {slot.image ? (
        <img className="shot" src={`/api/media/${slot.image}`} alt="" />
      ) : null}
      {slot.audio ? (
        <audio controls src={`/api/media/${slot.audio}`} />
      ) : null}
    </>
  );
}

/** Mark the words that were hidden, so the reveal shows what was missed. */
function highlight(answer: string, hidden: string[]) {
  const set = new Set(hidden);
  return answer
    .split(/(\s+)/)
    .map((word, index) =>
      set.has(word) ? (
        <mark key={index}>{word}</mark>
      ) : (
        <span key={index}>{word}</span>
      ),
    );
}
