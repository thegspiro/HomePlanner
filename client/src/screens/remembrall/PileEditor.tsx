import { byKids } from '../../words.ts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  api,
  type StudyBrowse,
  type StudyDeckRef,
  type StudyFaceText,
  type StudyNoteType,
  type StudyPictureChoice,
  type StudyPictureStatus,
  type StudyPile,
  type StudySavedVerse,
} from '../../api.ts';
import { kept } from '../../kept.ts';
import { AddCard } from './AddCard.tsx';
import { mediaPath } from './CardFace.tsx';
import { goTo, REMEMBRALL_PATHS } from './paths.ts';
import {
  addCard,
  cardsOf,
  changeCard,
  deleteCard,
  fromPile,
  GROUPS,
  pickProblem,
  pickSpan,
  pileKey,
  problemOf,
  setPicture,
  spanPicks,
  spanWords,
  toPile,
  wholeNote,
  wordOf,
  type Draft,
  type PileCard,
  type Word,
} from './pile-edit.ts';
import { words as houseWords } from '../../words.ts';

/**
 * Add a verse (P8c; ISA F5): the pile the Burrow builds for a pasted verse, shown card by
 * card for the adder to change before Save. The screen halves of ISC-58 to ISC-61:
 *
 * - every card can be deleted, a cloze card's hidden words changed with the word picker, and a card
 *   added (ISC-58); a blank is picked word by word, so it can never split a word (ISC-56);
 * - what the cards show is the server's own faces for exactly the pile on screen, and Save is
 *   offered only while the faces on screen are that pile's, so the saved pile is the shown one (ISC-59);
 * - nothing here is in a deck number or a study queue until Save, and the screen says so (ISC-60);
 * - the whole-verse card's painted picture is offered with Accept, Repaint and Remove (ISC-61).
 *
 * A deck that is not a verses deck takes Anki's Add instead (AddCard.tsx, ISC-64). Meaning questions
 * are drafted at Save and wait for a parent (MeaningApproval.tsx).
 */

/** Browse with Anki's three note types, as the server sends it (GET /study/browse, ISC-64). */
type BrowseWithTypes = StudyBrowse & { note_types?: StudyNoteType[] };

// ── what the screen says ──────────────────────────────────────────────────────

export const NOT_SAVED_LINE = 'Nothing in this pile is in a deck count or a study queue until you press Save.';
export const SHARED_LINE = 'These are shared cards now. Only a parent changes or deletes them, from Browse.';

export const PICTURE_WORDS: Record<StudyPictureChoice, string> = { accept: 'Accept', repaint: 'Repaint', remove: 'Remove' };

/** Why there is no painting, when there is none. */
export const PICTURE_STATUS: Partial<Record<StudyPictureStatus, string>> = {
  parents_only: 'A painted picture is a parent’s to ask for. Save without one, or ask Daddy or Mommy.',
  cap: 'The house has painted all it may today. Repaint tomorrow, or save without a picture.',
  unavailable: 'The painter is not set up. Save without a picture.',
  failed: 'The painting did not come. Repaint to try again.',
  declined: 'The painter would not paint this verse. Repaint to try again, or save without a picture.',
};

const CARD_LABEL: Record<PileCard['kind'], string> = { cloze: 'Cloze', whole: 'Whole verse', whole_reverse: 'Whole verse, reversed', reversed: 'Reversed' };

// ── faces ─────────────────────────────────────────────────────────────────────

const MEDIA = /\[(img|sound):([0-9a-f]{64})\]/g;

/** A face as text (study/import.ts `faceText`), as elements: line breaks, pictures, the blank in bold. */
export function faceNodes(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  text.split('\n').forEach((line, li) => {
    if (li > 0) out.push(<br key={`${keyPrefix}.br${li}`} />);
    let at = 0;
    for (const m of line.matchAll(MEDIA)) {
      if (m.index! > at) out.push(...blanks(line.slice(at, m.index), `${keyPrefix}.${li}.${at}`));
      out.push(
        m[1] === 'img' ? (
          <img key={`${keyPrefix}.${li}.m${m.index}`} className="pe-pic" src={mediaPath(m[2]!)} alt="The painted picture" />
        ) : (
          <audio key={`${keyPrefix}.${li}.m${m.index}`} controls preload="none" src={mediaPath(m[2]!)} />
        ),
      );
      at = m.index! + m[0].length;
    }
    if (at < line.length) out.push(...blanks(line.slice(at), `${keyPrefix}.${li}.${at}`));
  });
  return out;
}

/** Text with Anki's `[...]` blank marker in bold, never by colour alone. */
function blanks(text: string, key: string): ReactNode[] {
  return text.split('[...]').flatMap((part, i) => (i === 0 ? [part] : [<b key={`${key}.b${i}`} className="cloze">[...]</b>, part])).filter((n) => n !== '');
}

/** A card's two sides as Anki shows them: the back repeats the front above its answer line. */
export function MiniFaces({ face, at }: { face: StudyFaceText; at: string }) {
  const answer = face.back.startsWith(`${face.front}\n`) ? face.back.slice(face.front.length + 1) : null;
  return (
    <div className="ak-mini">
      <div className="ak-mini-front">{faceNodes(face.front, `${at}f`)}</div>
      <div className="ak-mini-back">
        {answer === null ? (
          faceNodes(face.back, `${at}b`)
        ) : (
          <>
            {faceNodes(face.front, `${at}q`)}
            <hr />
            {faceNodes(answer, `${at}a`)}
          </>
        )}
      </div>
    </div>
  );
}

// ── the editor ────────────────────────────────────────────────────────────────

/** The painting on the whole-verse card, and what the adder did with it (ISC-61). */
export type Picture = { status: StudyPictureStatus; media: string | null; state: 'offered' | 'accepted' | 'removed'; choices: StudyPictureChoice[] };
export type Built = { reference: string; text: string; words: Word[] };
/** The word picker, open on one card (`card`) or on a new card (`card` null). */
export type Picking = { card: Pick<PileCard, 'key' | 'note' | 'ord'> | null; picks: number[] };
type Busy = 'build' | 'paint' | 'save' | 'meaning' | null;

export type PileEditorViewProps = {
  deck: StudyDeckRef;
  parent: boolean;
  reference: string;
  text: string;
  pasteOpen: boolean;
  confirmRebuild: boolean;
  built: Built | null;
  draft: Draft | null;
  /** The server's faces for the pile on screen; null while they are being fetched for an edit. */
  faces: StudyFaceText[][] | null;
  picture: Picture;
  picking: Picking | null;
  gone: { what: string } | null;
  busy: Busy;
  problem: string | null;
  saved: StudySavedVerse | null;
  meaningAsked: StudySavedVerse['meaning'] | null;
  decks: string;
  onReference: (v: string) => void;
  onText: (v: string) => void;
  onBuild: () => void;
  onKeepEdits: () => void;
  onPasteOpen: (open: boolean) => void;
  onDelete: (card: PileCard) => void;
  onUndoDelete: () => void;
  onPick: (card: PileCard | null) => void;
  onToggleWord: (i: number) => void;
  onPickDone: () => void;
  onPickCancel: () => void;
  onPicture: (choice: StudyPictureChoice) => void;
  onSave: () => void;
  onRetry: () => void;
  onDraftAgain: () => void;
  onAnother: () => void;
  onDecks: (e: { preventDefault(): void }) => void;
  go: (to: string) => void;
};

function Picker({ words, picks, label, onToggle }: { words: Word[]; picks: number[]; label: string; onToggle: (i: number) => void }) {
  const problem = picks.length ? pickProblem(words, picks) : null;
  return (
    <>
      <div className="pe-label">{label}</div>
      <div className="pe-words" role="group" aria-label="Words to hide">
        {words.map((w, i) =>
          w.core ? (
            <button key={i} type="button" className="pe-word" data-word={i} aria-pressed={picks.includes(i)} onClick={() => onToggle(i)}>
              {w.core}
            </button>
          ) : null,
        )}
      </div>
      {picks.length > 0 && !problem && (
        <p className="pe-preview">
          <span className="pe-label">Hides</span>
          <b className="cloze">{spanWords(words, pickSpan(picks))}</b>
        </p>
      )}
      {problem && <p className="pe-warn" role="status">{problem}</p>}
    </>
  );
}

function PictureBox(p: { picture: Picture; parent: boolean; busy: Busy; onPicture: (c: StudyPictureChoice) => void }) {
  const { picture } = p;
  const has = picture.media !== null && picture.state !== 'removed';
  const tag = picture.state === 'removed' ? 'Removed' : !has ? 'No picture' : picture.state === 'accepted' ? 'Accepted' : 'Offered';
  const why = picture.state === 'removed' ? 'No picture on this verse. Repaint makes a new one.' : !has ? (picture.status === 'parents_only' ? byKids(PICTURE_STATUS.parents_only!, 'A painted picture is a Keeper’s to ask for. Save without one, or ask a Keeper.') : PICTURE_STATUS[picture.status]) ?? 'No picture yet.' : 'It shows on the whole-verse card.';
  const offered = (c: StudyPictureChoice) => picture.choices.includes(c);
  const canPaint = picture.status !== 'parents_only';
  return (
    <div className="pe-picture">
      <div className="pe-picture-top">
        <span className="pe-label">Picture</span>
        <span className={`ak-tag${picture.state === 'accepted' && has ? ' ok' : has ? ' draft' : ''}`}>{tag}</span>
      </div>
      {has ? <img className="pe-pic" src={mediaPath(picture.media!)} alt="The painted picture" /> : <div className="pe-nopic">No picture</div>}
      <p className="meta">{why}</p>
      {picture.choices.length > 0 && (
        <div className="pe-three" role="group" aria-label="The picture">
          {offered('accept') && (
            <button className="ak-btn" type="button" aria-pressed={picture.state === 'accepted' && has} disabled={!has || p.busy !== null} onClick={() => p.onPicture('accept')}>
              {picture.state === 'accepted' && has ? 'Accepted' : PICTURE_WORDS.accept}
            </button>
          )}
          {offered('repaint') && (
            <button className="ak-btn" type="button" disabled={!canPaint || p.busy !== null} onClick={() => p.onPicture('repaint')}>
              {p.busy === 'paint' ? 'Painting' : PICTURE_WORDS.repaint}
            </button>
          )}
          {offered('remove') && (
            <button className="ak-btn quiet" type="button" disabled={!has || p.busy !== null} onClick={() => p.onPicture('remove')}>
              {PICTURE_WORDS.remove}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function CardItem(p: PileEditorViewProps & { card: PileCard; n: number; words: Word[] }) {
  const { card, faces } = p;
  const face = faces?.[card.at]?.[card.ord] ?? null;
  const open = p.picking?.card?.key === card.key;
  return (
    <li className="pe-card" data-card={card.key}>
      <div className="pe-card-head">
        <span className="pe-n">Card {p.n}</span>
        <span className="ak-tag">{CARD_LABEL[card.kind]}</span>
        {card.changed && <span className="ak-tag">Changed</span>}
        {card.added && <span className="ak-tag">Added by you</span>}
      </div>
      {card.kind === 'cloze' ? (
        <>
          <p className="pe-front">{face ? faceNodes(face.front.split('\n').slice(-1)[0] ?? '', `${card.key}f`) : 'Updating the card'}</p>
          <p className="pe-hides">
            Hides: <b>{spanWords(p.words, card.span!)}</b>
          </p>
        </>
      ) : face ? (
        <MiniFaces face={face} at={card.key} />
      ) : (
        <p className="pe-front">Updating the card</p>
      )}
      {card.kind === 'whole' && <PictureBox picture={p.picture} parent={p.parent} busy={p.busy} onPicture={p.onPicture} />}
      {open ? (
        <div className="pe-picker">
          <Picker words={p.words} picks={p.picking!.picks} label="Tap the words this card hides" onToggle={p.onToggleWord} />
          <div className="pe-actions">
            <button className="ak-btn primary" type="button" disabled={pickProblem(p.words, p.picking!.picks) !== null} onClick={p.onPickDone}>Done</button>
            <button className="ak-btn quiet" type="button" onClick={p.onPickCancel}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="pe-actions">
          {card.kind === 'cloze' && (
            <button className="ak-btn" type="button" onClick={() => p.onPick(card)}>Change what it hides</button>
          )}
          <button className="ak-btn quiet" type="button" onClick={() => p.onDelete(card)}>
            {card.kind === 'whole' && cardsOf(p.draft!).some((c) => c.note === card.note && c.ord === 1) ? 'Delete, with its reverse' : 'Delete'}
          </button>
        </div>
      )}
    </li>
  );
}

export function PileEditorView(p: PileEditorViewProps) {
  const { built, draft, saved } = p;
  const cards = draft ? cardsOf(draft) : [];
  const fresh = p.faces !== null;
  const changed = cards.filter((c) => c.changed).length;
  const added = cards.filter((c) => c.added).length;

  const paste =
    !built || p.pasteOpen ? (
      <section className="card pe-paste" aria-label="The verse">
        <div>
          <span className="pe-label">Deck</span>
          <span className="pe-deck">{p.deck.name}</span>
        </div>
        <div>
          <label className="pe-label" htmlFor="pe-ref">Reference</label>
          <input className="ak-input wide" id="pe-ref" autoComplete="off" value={p.reference} onChange={(e) => p.onReference(e.target.value)} />
        </div>
        <div>
          <label className="pe-label" htmlFor="pe-text">Text</label>
          <textarea className="ak-input" id="pe-text" rows={4} value={p.text} onChange={(e) => p.onText(e.target.value)} />
        </div>
        {p.confirmRebuild ? (
          <div className="pe-confirm" role="group" aria-label="Build the pile again">
            <p>Build the pile again? Your changes to it are lost.</p>
            <div className="pe-actions">
              <button className="ak-btn primary" type="button" onClick={p.onBuild}>Build again</button>
              <button className="ak-btn quiet" type="button" onClick={p.onKeepEdits}>Keep my changes</button>
            </div>
          </div>
        ) : (
          <div className="pe-paste-foot">
            <p className="meta">{built ? 'Building again starts the pile over.' : `${houseWords().house.name} builds the pile the Family Verses way.`}</p>
            {built && <button className="ak-btn quiet" type="button" onClick={() => p.onPasteOpen(false)}>Cancel</button>}
            <button className="ak-btn primary" type="button" disabled={p.busy !== null} onClick={p.onBuild}>
              {p.busy === 'build' ? 'Building' : built ? 'Build again' : 'Build pile'}
            </button>
          </div>
        )}
      </section>
    ) : (
      <section className="card pe-paste" aria-label="The verse">
        <div className="pe-verse-top">
          <p className="pe-verse-ref">{built.reference}</p>
          <span className="pe-deck-sm">{p.deck.name}</span>
        </div>
        <p className="pe-verse-text">{built.text}</p>
        {!saved && (
          <div className="pe-paste-foot">
            <button className="ak-btn quiet" type="button" onClick={() => p.onPasteOpen(true)}>Change the verse</button>
          </div>
        )}
      </section>
    );

  const problem = p.problem && (
    <p className="pe-warn" role="alert">
      {p.problem}{' '}
      {!fresh && built && (
        <button className="ak-link" type="button" onClick={p.onRetry}>Try again</button>
      )}
    </p>
  );

  if (!built || !draft) {
    return (
      <section className="ak-add-screen" aria-label="Add a verse">
        <Head deck={p.deck} decks={p.decks} onDecks={p.onDecks} />
        {paste}
        {problem}
        <div className="pe-pilehead">
          <h2>The pile</h2>
          <span className="ak-tag pe-tag-ground">Not built yet</span>
        </div>
        <p className="pe-pilenote">Press Build pile to see the cards: cloze cards in passes, single words and then phrases, a whole-verse card with a painted picture, and reversed cards.</p>
      </section>
    );
  }

  let n = 0;
  const groups = GROUPS.map((g) => {
    const list = cards.filter((c) => c.group === g.id);
    if (!list.length) return null;
    return (
      <details className="card pe-group" key={g.id} open>
        <summary>
          <span className="pe-sum-title">{g.title}</span>
          <span className="pe-sum-n">{list.length} {list.length === 1 ? 'card' : 'cards'}</span>
        </summary>
        <p className="pe-group-why">{g.why}</p>
        <ol className={`pe-cards${g.id === 'words' || g.id === 'phrases' ? ' cols' : ''}`}>
          {list.map((card) => {
            n += 1;
            return <CardItem key={card.key} {...p} card={card} n={n} words={built.words} />;
          })}
        </ol>
      </details>
    );
  });

  const total = cards.length;
  const meaning = saved && (p.meaningAsked ?? saved.meaning);

  return (
    <section className={`ak-add-screen${saved ? ' is-saved' : ''}`} aria-label="Add a verse">
      <Head deck={p.deck} decks={p.decks} onDecks={p.onDecks} />
      {paste}
      <div className="pe-pilehead">
        <h2>The pile</h2>
        <span className="pe-pilecount"><b>{total}</b> {total === 1 ? 'card' : 'cards'}</span>
        <span className={`ak-tag pe-tag-ground ${saved ? 'ok' : 'draft'}`}>{saved ? 'Saved' : 'Not saved'}</span>
      </div>
      <p className="pe-pilenote">{saved ? SHARED_LINE : NOT_SAVED_LINE}</p>
      {p.gone && !saved && (
        <p className="pe-gone" role="status">
          Card deleted{p.gone.what ? ` (it hid “${p.gone.what}”)` : ''}.{' '}
          <button className="ak-link" type="button" onClick={p.onUndoDelete}>Undo</button>
        </p>
      )}
      {saved ? null : groups}
      {!saved && (
        <section className="card pe-add" aria-labelledby="pe-add-title">
          <h2 id="pe-add-title">Add a card</h2>
          {p.picking && p.picking.card === null ? (
            <div className="pe-picker">
              <Picker words={built.words} picks={p.picking.picks} label="Text: tap the words the new card hides" onToggle={p.onToggleWord} />
              <div className="pe-actions">
                <button className="ak-btn primary" type="button" disabled={pickProblem(built.words, p.picking.picks) !== null} onClick={p.onPickDone}>Add</button>
                <button className="ak-btn quiet" type="button" onClick={p.onPickCancel}>Close</button>
              </div>
            </div>
          ) : (
            <div className="pe-add-foot">
              <p className="meta">A Cloze card of your own, hiding the words you tap. It joins this pile.</p>
              <button className="ak-btn" type="button" onClick={() => p.onPick(null)}>Add a card</button>
            </div>
          )}
        </section>
      )}
      {meaning && (
        <section className="card pe-meaning" aria-label="Meaning">
          {meaning.drafts.length > 0 ? (
            <p>
              Meaning: {meaning.drafts.length} {meaning.drafts.length === 1 ? 'question is' : 'questions are'} drafted for {saved.verse.reference}.
              <span className="meta">They wait for a parent to approve, and are not in this pile.</span>
            </p>
          ) : (
            <p>
              Meaning: no questions were drafted for {saved.verse.reference}.
              <span className="meta">{p.parent ? `Draft again asks ${houseWords().house.mid} once more.` : byKids('Daddy or Mommy can ask for them again.', 'A Keeper can ask for them again.')}</span>
            </p>
          )}
          {meaning.drafts.length > 0 ? (
            <a className="ak-btn" href={REMEMBRALL_PATHS.waiting(p.deck.slug)} onClick={goTo(p.go, REMEMBRALL_PATHS.waiting(p.deck.slug))}>Waiting for a parent</a>
          ) : (
            p.parent && (
              <button className="ak-btn" type="button" disabled={p.busy !== null} onClick={p.onDraftAgain}>Draft again</button>
            )
          )}
        </section>
      )}
      {problem && built && <div className="pe-problem">{problem}</div>}
      <div className="ak-bar pe-savebar-wrap">
        {saved ? (
          <div className="pe-savebar">
            <p className="pe-saved">
              Saved. {total} {total === 1 ? 'card' : 'cards'} added to {p.deck.name}, exactly as shown. {saved.verse.reference} is verse {saved.verse.position + 1} in{' '}
              <a href={REMEMBRALL_PATHS.order(p.deck.slug)} onClick={goTo(p.go, REMEMBRALL_PATHS.order(p.deck.slug))}>Verse order</a>; its cards come in as new cards when the family reaches it.
            </p>
            <div className="pe-savebtns">
              <button className="ak-btn" type="button" onClick={p.onAnother}>Add another verse</button>
            </div>
          </div>
        ) : (
          <div className="pe-savebar">
            <p className="pe-savecount">
              <b>{total}</b> {total === 1 ? 'card' : 'cards'} · not saved
              <span className="pe-changes">You changed {changed}, deleted {draft.deleted}, added {added}.</span>
            </p>
            <div className="pe-savebtns">
              <button className="ak-btn primary" type="button" disabled={!fresh || total === 0 || p.busy !== null} onClick={p.onSave}>
                {p.busy === 'save' ? 'Saving' : 'Save'}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function Head({ deck, decks, onDecks }: { deck: StudyDeckRef; decks: string; onDecks: (e: { preventDefault(): void }) => void }) {
  return (
    <header className="pe-head">
      <p className="pe-crumbs">
        <a href={decks} onClick={onDecks}>Decks</a> · {deck.name}
      </p>
      <h1>Add a verse</h1>
      <p className="pe-lede">Paste a reference and its words. {houseWords().house.name} builds the pile the Family Verses way. Change anything, then Save.</p>
    </header>
  );
}

const NO_PICTURE: Picture = { status: 'not_asked', media: null, state: 'offered', choices: [] };

function pictureOf(r: StudyPile['picture']): Picture {
  return { status: r.status, media: r.media_id, state: 'offered', choices: r.choices };
}

export function VerseAdder({ deck, parent, go }: { deck: StudyDeckRef; parent: boolean; go: (to: string) => void }) {
  const [reference, setReference] = useState('');
  const [text, setText] = useState('');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const [built, setBuilt] = useState<Built | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [faces, setFaces] = useState<{ key: string; faces: StudyFaceText[][] } | null>(null);
  const [picture, setPictureState] = useState<Picture>(NO_PICTURE);
  const [picking, setPicking] = useState<Picking | null>(null);
  const [gone, setGone] = useState<{ before: Draft; what: string } | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<StudySavedVerse | null>(null);
  const [meaningAsked, setMeaningAsked] = useState<StudySavedVerse['meaning'] | null>(null);
  const working = useRef(false);
  // The pile the newest faces request was for: an older reply never lands over a newer edit.
  const wanted = useRef('');
  /** The reference and words the current painting was painted for: Build again on them paints nothing. */
  const paintedFor = useRef('');
  const live = useRef(true);
  const decks = REMEMBRALL_PATHS.decks();

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  function run<T>(what: Exclude<Busy, null>, request: () => Promise<T>, done: (reply: T) => void) {
    if (working.current) return;
    working.current = true;
    setBusy(what);
    setProblem(null);
    let sent: Promise<T>;
    try {
      sent = request();
    } catch (error) {
      sent = Promise.reject(error);
    }
    sent.then(
      (reply) => {
        working.current = false;
        if (!live.current) return;
        setBusy(null);
        done(reply);
      },
      (error: unknown) => {
        working.current = false;
        if (!live.current) return;
        setBusy(null);
        setProblem(problemOf(error));
      },
    );
  }

  /** Puts an edited pile on screen and asks the server for its faces (ISC-59). */
  function edit(next: Draft, b: Built = built!) {
    setDraft(next);
    const key = pileKey(next);
    wanted.current = key;
    if (faces?.key === key) return;
    setFaces(null);
    setProblem(null);
    let sent: Promise<StudyPile>;
    try {
      sent = api.studyBuildPile({ reference: b.reference, text: b.text, pile: toPile(next) });
    } catch (error) {
      sent = Promise.reject(error);
    }
    sent.then(
      (r) => {
        if (!live.current || wanted.current !== key) return;
        setFaces({ key, faces: r.faces });
      },
      (error: unknown) => {
        if (!live.current || wanted.current !== key) return;
        setProblem(problemOf(error));
      },
    );
  }

  function build() {
    const ref = reference.trim();
    const verse = text.trim();
    if (!ref || !verse) {
      setProblem('Paste a reference and its words.');
      return;
    }
    const edited = draft !== null && (draft.deleted > 0 || cardsOf(draft).some((c) => c.changed || c.added));
    if (edited && !confirmRebuild) {
      setConfirmRebuild(true);
      return;
    }
    setConfirmRebuild(false);
    const replaces = picture.media;
    // Build again on the same words keeps the painting it already has: a painting is a paid call,
    // and only Repaint asks for another (wave 3 merge, 2026-11-15).
    const painted = `${ref}\n${verse}`;
    const keep = built !== null && picture.media !== null && paintedFor.current === painted;
    run('build', () => api.studyBuildPile({ reference: ref, text: verse, paint: !keep, replaces: keep ? null : replaces }), (r) => {
      const b: Built = { reference: r.reference, text: r.text, words: r.words.map(wordOf) };
      if (keep) {
        const d = picture.state === 'removed' ? fromPile(r.pile) : setPicture(fromPile(r.pile), picture.media);
        setBuilt(b);
        setPicking(null);
        setGone(null);
        setPasteOpen(false);
        edit(d, b);
        return;
      }
      if (r.picture.media_id) paintedFor.current = painted;
      const d = fromPile(r.pile);
      const key = pileKey(d);
      wanted.current = key;
      setBuilt(b);
      setDraft(d);
      setFaces({ key, faces: r.faces });
      setPictureState(pictureOf(r.picture));
      setPicking(null);
      setGone(null);
      setPasteOpen(false);
    });
  }

  function remove(card: PileCard) {
    if (!draft || !built || saved) return;
    const what = card.kind === 'cloze' && card.span ? spanWords(built.words, card.span) : '';
    setGone({ before: draft, what });
    if (picking?.card?.key === card.key) setPicking(null);
    edit(deleteCard(draft, card));
  }

  function undoDelete() {
    if (!gone) return;
    setGone(null);
    edit(gone.before);
  }

  function pick(card: PileCard | null) {
    if (saved) return;
    setPicking({ card: card && { key: card.key, note: card.note, ord: card.ord }, picks: card?.span ? spanPicks(card.span) : [] });
  }

  function toggle(i: number) {
    if (!picking) return;
    const picks = picking.picks.includes(i) ? picking.picks.filter((x) => x !== i) : [...picking.picks, i];
    setPicking({ ...picking, picks });
  }

  function pickDone() {
    if (!picking || !draft || !built || pickProblem(built.words, picking.picks) !== null) return;
    const span = pickSpan(picking.picks);
    setPicking(null);
    setGone(null);
    edit(picking.card ? changeCard(draft, picking.card, span) : addCard(draft, span));
  }

  function choosePicture(choice: StudyPictureChoice) {
    if (!draft || !built || saved) return;
    if (choice === 'accept') {
      if (picture.media && picture.state !== 'removed') setPictureState({ ...picture, state: 'accepted' });
      return;
    }
    if (choice === 'remove') {
      if (!wholeNote(draft)) return;
      setPictureState({ ...picture, state: 'removed' });
      edit(setPicture(draft, null));
      return;
    }
    const pile = toPile(draft);
    const replaces = picture.media;
    run('paint', () => api.studyBuildPile({ reference: built.reference, text: built.text, pile, paint: true, replaces }), (r) => {
      if (r.picture.status === 'ok' && r.picture.media_id) {
        paintedFor.current = `${reference.trim()}\n${text.trim()}`;
        const next = setPicture(draft, r.picture.media_id);
        const key = pileKey(next);
        wanted.current = key;
        setDraft(next);
        setFaces({ key, faces: r.faces });
        setPictureState(pictureOf(r.picture));
      } else {
        setPictureState({ ...picture, status: r.picture.status, choices: r.picture.choices });
      }
    });
  }

  function save() {
    if (!draft || !built || !faces || faces.key !== pileKey(draft) || saved) return;
    const pile = toPile(draft);
    run('save', () => api.studySaveVerse(deck.slug, { reference: built.reference, text: built.text, pile }), (r) => {
      setSaved(r);
      setPicking(null);
      setGone(null);
    });
  }

  function retry() {
    if (draft && built) {
      wanted.current = '';
      setFaces(null);
      edit(draft);
    }
  }

  function draftAgain() {
    if (!saved) return;
    run('meaning', () => api.studyDraftMeaning(saved.verse.id), (r) => setMeaningAsked(r.meaning));
  }

  function another() {
    setReference('');
    setText('');
    setBuilt(null);
    setDraft(null);
    setFaces(null);
    setPictureState(NO_PICTURE);
    setSaved(null);
    setMeaningAsked(null);
    setGone(null);
    setPicking(null);
    setProblem(null);
    wanted.current = '';
  }

  const current = draft && faces && faces.key === pileKey(draft) ? faces.faces : null;

  return (
    <PileEditorView
      deck={deck}
      parent={parent}
      reference={reference}
      text={text}
      pasteOpen={pasteOpen}
      confirmRebuild={confirmRebuild}
      built={built}
      draft={draft}
      faces={current}
      picture={picture}
      picking={picking}
      gone={gone && { what: gone.what }}
      busy={busy}
      problem={problem}
      saved={saved}
      meaningAsked={meaningAsked}
      decks={decks}
      onReference={setReference}
      onText={setText}
      onBuild={build}
      onKeepEdits={() => setConfirmRebuild(false)}
      onPasteOpen={(open) => {
        setPasteOpen(open);
        setConfirmRebuild(false);
        if (open && built) {
          setReference(built.reference);
          setText(built.text);
        }
      }}
      onDelete={remove}
      onUndoDelete={undoDelete}
      onPick={pick}
      onToggleWord={toggle}
      onPickDone={pickDone}
      onPickCancel={() => setPicking(null)}
      onPicture={choosePicture}
      onSave={save}
      onRetry={retry}
      onDraftAgain={draftAgain}
      onAnother={another}
      onDecks={goTo(go, decks)}
      go={go}
    />
  );
}

// ── the route ─────────────────────────────────────────────────────────────────

/** /remembrall/decks/:slug/add — Add a verse for a verses deck, Anki's Add for any other deck. */
export function PileEditor({ slug, go }: { slug: string; go: (to: string) => void }) {
  const [browse, setBrowse] = useState<BrowseWithTypes | null>(() => (kept(() => api.studyBrowse()) as BrowseWithTypes | undefined) ?? null);
  const [failed, setFailed] = useState(false);
  const decks = REMEMBRALL_PATHS.decks();

  function load() {
    setFailed(false);
    api.studyBrowse().then(
      (b) => setBrowse(b as BrowseWithTypes),
      () => setFailed(true),
    );
  }

  useEffect(load, [slug]);

  if (!browse) {
    return (
      <section className="ak-add-screen" aria-label="Add">
        {failed ? (
          <p className="ak-failed" role="alert">
            The deck did not load. <button className="ak-link" type="button" onClick={load}>Try again</button>
          </p>
        ) : (
          <p className="ak-loading" role="status">Opening the deck</p>
        )}
      </section>
    );
  }
  const deck = browse.decks.find((d) => d.slug === slug);
  if (!deck) {
    return (
      <section className="ak-add-screen" aria-label="Add">
        <p className="ak-empty">There is no such deck.</p>
        <a className="ak-link" href={decks} onClick={goTo(go, decks)}>Decks</a>
      </section>
    );
  }
  const ref: StudyDeckRef = { id: deck.id, slug: deck.slug, name: deck.name };
  if (deck.kind === 'verses') return <VerseAdder key={deck.slug} deck={ref} parent={deck.may_change_options} go={go} />;
  return <AddCard key={deck.slug} deck={ref} types={browse.note_types ?? []} go={go} />;
}

