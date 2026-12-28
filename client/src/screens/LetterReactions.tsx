import { useState } from 'react';
import { LETTER_REACTIONS, reactionWords, type LetterReactionKey } from '../../../shared/letter-reactions.ts';
import { api, type Letter, type LetterReaction, type Mailbox, type Person } from '../api.ts';

const FACE = new Map(LETTER_REACTIONS.map((reaction) => [reaction.key, reaction] as const));
/** The most reactions the mailbox names before it counts the rest. */
const NEWS_MOST = 3;

/** Whether this person may react: someone the letter was sent to, never its writer or a Keeper reading another's post. */
export function canReact(letter: Pick<Letter, 'sender' | 'audience'>, me: Pick<Person, 'id' | 'role'>): boolean {
  return me.role !== 'guest' && letter.sender !== me.id && (letter.audience === 'everyone' || letter.audience === me.id);
}

/** Who reacted, and with what. */
export function ReactionMarks({ reactions }: { reactions: readonly Pick<LetterReaction, 'name' | 'reaction'>[] | undefined }) {
  const known = (reactions ?? []).filter(({ reaction }) => FACE.has(reaction));
  if (known.length === 0) return null;
  return (
    <ul className="ow-marks" aria-label="Reactions">
      {known.map(({ name, reaction }, index) => (
        <li key={`${name}-${index}`}>
          <span role="img" aria-label={FACE.get(reaction)!.name}>{FACE.get(reaction)!.face}</span> {name}
        </li>
      ))}
    </ul>
  );
}

/** The line under a chosen reaction: who can see it, and how to undo it. */
export function reactedLine(reaction: LetterReactionKey, audience: string, from: string): string {
  const seer = audience === 'everyone' ? 'Everyone in the house' : from;
  return `${seer} can see your ${FACE.get(reaction)!.name}. Tap it again to take it back.`;
}

/** The reactions under a letter: everyone else's, and for a reader the five to pick from. `changed` gets the letter as it now stands. */
export function LetterReactions({ letter, from, me, changed }: {
  letter: Letter;
  from: string;
  me: Pick<Person, 'id' | 'role'>;
  changed: (letter: Letter) => void;
}) {
  const [pending, setPending] = useState<{ reaction: LetterReactionKey | null } | null>(null);
  const [failed, setFailed] = useState(false);
  if (!canReact(letter, me)) return <ReactionMarks reactions={letter.reactions} />;
  const saved = letter.reactions?.find((reaction) => reaction.user_id === me.id)?.reaction ?? null;
  const mine = pending ? pending.reaction : saved;

  async function choose(key: LetterReactionKey) {
    if (pending) return;
    const reaction = key === saved ? null : key;
    setPending({ reaction });
    setFailed(false);
    try {
      const now = await api.reactToLetter(letter.id, reaction);
      changed({ ...letter, reactions: now.reactions });
    } catch {
      setFailed(true);
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="ow-react">
      <ReactionMarks reactions={letter.reactions?.filter((reaction) => reaction.user_id !== me.id)} />
      <div className="ow-react-row" role="group" aria-label="React to this letter">
        <p className="ow-react-label" aria-hidden="true">React to this letter</p>
        {LETTER_REACTIONS.map(({ key, face, name }) => (
          <button
            className="ow-react-button"
            type="button"
            key={key}
            aria-label={name}
            aria-pressed={mine === key}
            onClick={() => void choose(key)}
          >
            {face}
          </button>
        ))}
      </div>
      <p className={failed ? 'ow-error' : 'ow-react-line'} aria-live="polite">
        {failed ? 'Your reaction was not saved. Please try again.' : mine ? reactedLine(mine, letter.audience, from) : null}
      </p>
    </div>
  );
}

/** At the top of the mailbox: new reactions to this person's letters, until they open Sent letters. */
export function ReactionNews({ reacted, open }: { reacted: Mailbox['reacted']; open: () => void }) {
  const known = (reacted ?? []).filter(({ reaction }) => FACE.has(reaction));
  if (known.length === 0) return null;
  return (
    <button className="card ow-news" type="button" onClick={open}>
      {known.slice(0, NEWS_MOST).map((news) => (
        <span className="ow-news-row" key={`${news.letter_id}-${news.user_id}`}>
          <span className="ow-news-face" aria-hidden="true">{FACE.get(news.reaction)!.face}</span>
          <span>
            <strong>{reactionWords(news.name, news.reaction)}</strong>
            {news.words ? <span className="ow-news-words">“{news.words}”</span> : null}
          </span>
        </span>
      ))}
      {known.length > NEWS_MOST ? <span className="ow-news-more">and {known.length - NEWS_MOST} more</span> : null}
      <span className="ow-news-more">See your sent letters</span>
    </button>
  );
}
