import { useEffect, useRef, type ReactNode } from 'react';
import type { StudyCard, StudyCardNode } from '../../api.ts';

/**
 * One side of a card on the new Remembrall (P8a), laid out as Anki's stock note types
 * lay it out:
 *
 * - **Basic**: the front shows Front; the back shows Front, the answer line, then Back.
 *   **Basic (and reversed card)**: its second card the other way round.
 * - **Cloze**: the front shows the card's own cloze as `[...]` (or `[hint]`), the other clozes as
 *   their words; the back shows those words in bold, then Back Extra beneath (ISC-29). Bold, never
 *   colour alone, marks the answer.
 *
 * A field is a node tree from study/sanitize.ts and is rendered as React elements, never through
 * `innerHTML`: nothing in a deck file can run. Pictures sit where the deck file put them (ISC-30).
 * Recordings play when their side is shown (ISC-31); on a Basic back only those after the answer
 * line, as Anki does (the question's sound is not played again).
 */

export type Side = 'front' | 'back';
type FaceCard = Pick<StudyCard, 'id' | 'ord' | 'note'>;
type Walk = { cloze: { active: number; side: Side } | null; fresh: boolean; key: string };

export const mediaPath = (id: string) => `/api/media/${encodeURIComponent(id)}`;

function nodes(list: StudyCardNode[], walk: Walk): ReactNode[] {
  return list.map((n, i) => node(n, { ...walk, key: `${walk.key}.${i}` }));
}

function node(n: StudyCardNode, walk: Walk): ReactNode {
  const key = walk.key;
  if (typeof n === 'string') return n;
  switch (n.t) {
    case 'br':
      return <br key={key} />;
    case 'img':
      return <img key={key} src={mediaPath(n.m)} alt="" />;
    case 'sound':
      // The control is there for a replay; `data-autoplay` marks the ones this side plays on show.
      return <audio key={key} controls preload="auto" src={mediaPath(n.m)} data-autoplay={walk.fresh ? '1' : undefined} />;
    case 'cloze': {
      const own = walk.cloze !== null && n.n === walk.cloze.active;
      if (own && walk.cloze!.side === 'front') return <b key={key} className="cloze">{n.h ? `[${n.h}]` : '[...]'}</b>;
      if (own) return <b key={key} className="cloze">{nodes(n.c, walk)}</b>;
      return <span key={key}>{nodes(n.c, walk)}</span>;
    }
    case 'b':
    case 'i':
    case 'u':
    case 'sup':
    case 'sub':
    case 'div': {
      const Tag = n.t;
      return <Tag key={key}>{nodes(n.c, walk)}</Tag>;
    }
    default:
      return null;
  }
}

/** The elements of one side of a card. Pure: the tests render it without a browser. */
export function faceOf(card: FaceCard, side: Side): ReactNode {
  const f = card.note.fields as Record<string, StudyCardNode[] | undefined>;
  if (card.note.kind === 'cloze') {
    const cloze = { active: card.ord + 1, side };
    const text = nodes(f.text ?? [], { cloze, fresh: true, key: 't' });
    if (side === 'front') return text;
    const extra = f.extra ?? [];
    return (
      <>
        {text}
        {extra.length > 0 && <br />}
        {nodes(extra, { cloze: null, fresh: true, key: 'x' })}
      </>
    );
  }
  const [question, answer] = card.ord === 1 ? [f.back ?? [], f.front ?? []] : [f.front ?? [], f.back ?? []];
  if (side === 'front') return nodes(question, { cloze: null, fresh: true, key: 'q' });
  return (
    <>
      {nodes(question, { cloze: null, fresh: false, key: 'q' })}
      <hr id="answer" />
      {nodes(answer, { cloze: null, fresh: true, key: 'a' })}
    </>
  );
}

/** Plays this side's recordings one after another, as Anki's autoplay does; stops them on leaving. */
function playFresh(box: HTMLElement | null): () => void {
  if (!box || typeof box.querySelectorAll !== 'function') return () => {};
  const all = Array.from(box.querySelectorAll('audio'));
  const fresh = all.filter((a) => a.dataset.autoplay === '1');
  for (const a of all) a.pause();
  let stopped = false;
  const play = (i: number) => {
    const a = fresh[i];
    if (!a || stopped) return;
    a.onended = () => play(i + 1);
    // A browser that wants a tap first refuses; the player is on the card for that tap.
    void a.play()?.catch(() => {});
  };
  play(0);
  return () => {
    stopped = true;
    for (const a of all) {
      a.onended = null;
      a.pause();
    }
  };
}

export function CardFace({ card, side }: { card: FaceCard; side: Side }) {
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => playFresh(box.current), [card.id, side]);
  return (
    <div className="ak-card" ref={box} data-side={side}>
      {faceOf(card, side)}
    </div>
  );
}
