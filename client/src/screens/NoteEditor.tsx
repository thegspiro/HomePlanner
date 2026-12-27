import { useRef, useState } from 'react';
import { Icon } from '../icons.tsx';
import {
  api,
  type AiImageModel,
  type AiImageOutcome,
  type BrowserNote,
  type NoteKind,
  type NoteMedia,
  type NotePreviewDraft,
  type Person,
  type RenderedCard,
} from '../api.ts';
import { CardFace } from '../CardFace.tsx';
import { Masthead } from '../ui.tsx';
import { SHIPPED_MEMORY, type MemoryWords } from '../../../shared/memory.ts';
import { inMemoryWords, words as houseWords } from '../words.ts';

const KINDS: { id: NoteKind; label: string; blurb: string }[] = [
  { id: 'basic', label: 'Basic', blurb: 'a question on the front, an answer on the back' },
  { id: 'basic_reversed', label: 'Both ways', blurb: 'asks it forwards and backwards — two cards' },
  { id: 'cloze', label: 'Fill the blank', blurb: 'hide a word inside a sentence' },
  { id: 'verse', label: 'Verse', blurb: 'scripture — reference, text, and blanks made for you' },
];

/** The kinds as this deck says them: only the verse is named for what the deck's set holds. */
export function kindsFor(memory: MemoryWords): typeof KINDS {
  if (memory.set === SHIPPED_MEMORY.set) return KINDS;
  return KINDS.map((kind) => kind.id === 'verse'
    ? { ...kind, label: inMemoryWords(kind.label, memory), blurb: 'to learn by heart — title, words, and blanks made for you' }
    : kind);
}

type MediaFace = 'front' | 'back';
type MediaKind = 'image' | 'audio';
type PaintPhase = 'idle' | 'painting' | 'preview' | AiImageOutcome;

export function withMediaItem(
  media: NoteMedia,
  where: MediaFace,
  what: MediaKind,
  id: string,
): NoteMedia {
  return { ...media, [where]: { ...(media[where] ?? {}), [what]: id } };
}

export function illustrationRequest(
  prompt: string,
  model: AiImageModel,
  houseStyle: boolean,
) {
  return { prompt, model, raw: !houseStyle };
}

export function illustrationFailureMessage(outcome: AiImageOutcome): string {
  switch (outcome) {
    case 'unavailable':
      return "The paints aren't out today.";
    case 'cap':
      return "That's enough painting for today — the daily limit is set on the Keeper's Desk.";
    case 'failed':
      return "The paint didn't take — try a different prompt.";
  }
}

export function illustrationButtonState(phase: PaintPhase) {
  return phase === 'painting'
    ? { disabled: true, label: 'painting…' }
    : { disabled: false, label: 'Generate' };
}

export function previewDraft(
  original: BrowserNote | null,
  draft: NotePreviewDraft,
): NotePreviewDraft {
  if (
    original?.kind !== 'verse' ||
    draft.kind !== 'verse' ||
    original.reference?.trim() !== draft.reference?.trim() ||
    original.text.trim() !== draft.text.trim()
  ) {
    return draft;
  }

  const masks = parseJson<number[][]>(original.masks);
  const extras = parseJson<Record<string, unknown>>(original.extras);
  return {
    ...draft,
    ...(masks ? { masks } : {}),
    ...(extras ? { extras } : {}),
  };
}

export function NotePreview({
  cards,
  index,
  shown,
  onFlip,
  onStep,
  onClose,
}: {
  cards: RenderedCard[];
  index: number;
  shown: boolean;
  onFlip: () => void;
  onStep: (index: number) => void;
  onClose: () => void;
}) {
  const card = cards[index]!;
  const multiple = cards.length > 1;
  return (
    <div className="note-preview">
      <div className="work">
        <CardFace
          card={card}
          shown={shown}
          mediaBehavior="preview"
        />
      </div>

      <button
        type="button"
        className="note-preview-flip"
        onClick={onFlip}
      >
        {shown ? 'Show front' : 'Flip to the back'}
      </button>

      {multiple ? (
        <div className="note-preview-stepper">
          <button
            type="button"
            className="note-preview-step"
            aria-label="Previous card"
            onClick={() =>
              onStep((index - 1 + cards.length) % cards.length)
            }
          >
            <Icon name="chevLeft" />
          </button>
          <span>Card {index + 1} of {cards.length}</span>
          <button
            type="button"
            className="note-preview-step"
            aria-label="Next card"
            onClick={() => onStep((index + 1) % cards.length)}
          >
            <Icon name="chev" />
          </button>
        </div>
      ) : null}

      <div className="note-editor-actions">
        <button
          type="button"
          className="cta"
          aria-pressed="true"
          onClick={onClose}
        >
          Preview
        </button>
        <button
          type="button"
          className="cta quiet note-preview-close"
          onClick={onClose}
        >
          Back to fields
        </button>
      </div>
    </div>
  );
}

/**
 * Write a card.
 *
 * The cloze editor is the interesting one: `{{c1::word}}` is Anki's real syntax
 * and adults know it, but it is hostile to a seven-year-old — so there is a
 * button that wraps whatever you have selected, and a live preview of the cards
 * it will make.
 */
export function NoteEditor({
  slug, note, me, memory = SHIPPED_MEMORY, onDone, onCancel,
}: {
  slug: string;
  /** What this deck's set calls its pieces. */
  memory?: MemoryWords;
  note: BrowserNote | null;
  me: Person;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState<NoteKind>(note?.kind ?? (memory.set === SHIPPED_MEMORY.set ? 'basic' : 'verse'));
  const [prompt, setPrompt] = useState(note?.prompt ?? '');
  const [text, setText] = useState(note?.text ?? '');
  const [reference, setReference] = useState(note?.reference ?? '');
  const [tags, setTags] = useState(note?.tags ?? '');
  const [media, setMedia] = useState<NoteMedia>(parseMedia(note?.media));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [previewCards, setPreviewCards] = useState<RenderedCard[] | null>(null);
  const [previewAt, setPreviewAt] = useState(0);
  const [previewShown, setPreviewShown] = useState(false);
  const body = useRef<HTMLTextAreaElement>(null);

  const ordinals = [...new Set([...text.matchAll(/\{\{c(\d+)::/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);

  /** Wrap the selection in the next free cloze number. */
  function blankIt() {
    const el = body.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b } = el;
    if (a === b) { setProblem('select a word first, then tap Make a blank'); return; }
    const next = (ordinals[ordinals.length - 1] ?? 0) + 1;
    const updated = `${text.slice(0, a)}{{c${next}::${text.slice(a, b)}}}${text.slice(b)}`;
    setText(updated);
    setProblem('');
    queueMicrotask(() => el.focus());
  }

  async function attach(where: 'front' | 'back', what: 'image' | 'audio', file: File | null) {
    if (!file) return;
    setBusy(true);
    try {
      const row = await api.uploadMedia(file);
      setMedia((m) => withMediaItem(m, where, what, row.id));
      setProblem('');
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'that file did not go');
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setProblem('');
    try {
      const payload = { kind, prompt, text, reference, tags, media };
      if (note) await api.updateNote(note.id, payload);
      else await api.createNote(slug, payload);
      onDone();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'that did not save');
    } finally {
      setBusy(false);
    }
  }

  async function preview() {
    setBusy(true);
    setProblem('');
    try {
      const draft = previewDraft(note, {
        kind,
        prompt,
        text,
        reference,
        tags,
        media,
      });
      const cards = await api.previewNote(draft);
      setPreviewCards(cards);
      setPreviewAt(0);
      setPreviewShown(false);
    } catch (err) {
      setProblem(
        err instanceof Error ? err.message : 'that preview did not open',
      );
    } finally {
      setBusy(false);
    }
  }

  const scripture = memory.set === SHIPPED_MEMORY.set;
  const frontLabel = kind === 'verse' ? (scripture ? 'Reference' : 'Title and author') : 'Front';
  const backLabel = kind === 'cloze' ? 'The sentence' : kind === 'verse' ? inMemoryWords('The verse', memory) : 'Back';
  const canGenerate = me.role === 'admin';

  return (
    <div className="touch">
      <Masthead title={note ? 'Edit a card' : 'A new card'} sub={note ? 'everyone sees this change' : 'shared with the whole house'} />

      {previewCards?.length ? (
        <div className="pad">
          <NotePreview
            cards={previewCards}
            index={previewAt}
            shown={previewShown}
            onFlip={() => setPreviewShown((shown) => !shown)}
            onStep={(index) => {
              setPreviewAt(index);
              setPreviewShown(false);
            }}
            onClose={() => {
              setPreviewCards(null);
              setPreviewAt(0);
              setPreviewShown(false);
            }}
          />
        </div>
      ) : (
      <div className="pad stack">
        <div className="card">
          <p className="label">What kind?</p>
          <div className="kinds">
            {kindsFor(memory).map((k) => (
              <button
                key={k.id}
                className={`kind ${kind === k.id ? 'on' : ''}`}
                aria-pressed={kind === k.id}
                onClick={() => setKind(k.id)}
              >
                <span className="kl">{k.label}</span>
                <span className="kb">{k.blurb}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="card">
          {kind !== 'cloze' ? (
            <>
              <p className="label">{frontLabel}</p>
              <input
                className="field"
                style={{ marginTop: 0 }}
                value={kind === 'verse' ? reference : prompt}
                onChange={(e) => (kind === 'verse' ? setReference(e.target.value) : setPrompt(e.target.value))}
                placeholder={kind !== 'verse' ? 'the question' : scripture ? 'Psalm 46:10' : 'Stopping by Woods · Robert Frost'}
              />
            </>
          ) : null}

          {kind === 'cloze' ? <p className="label ng-front-label">Front media</p> : null}
          <MediaRow
            side="front"
            media={media}
            canGenerate={canGenerate}
            onPick={attach}
            onGenerated={(id) => setMedia((m) => withMediaItem(m, 'front', 'image', id))}
            onClear={(w) => setMedia((m) => ({ ...m, front: { ...m.front, [w]: undefined } }))}
          />

          <p className="label" style={{ marginTop: 16 }}>{backLabel}</p>
          <textarea
            ref={body}
            className="field area"
            style={{ marginTop: 0 }}
            rows={kind === 'cloze' || kind === 'verse' ? 5 : 3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={kind === 'cloze' ? 'Be still, and know that I am God.' : kind === 'verse' && !scripture ? 'the words, one line under another' : 'the answer'}
          />

          {kind === 'cloze' ? (
            <>
              <div style={{ height: 10 }} />
              <button className="cta quiet" onClick={blankIt}>Make a blank of the selected words</button>
              <p className="meta" style={{ marginTop: 10 }}>
                {ordinals.length
                  ? `${ordinals.length} blank${ordinals.length === 1 ? '' : 's'} → ${ordinals.length} card${ordinals.length === 1 ? '' : 's'}`
                  : 'select a word above, then tap the button'}
              </p>
            </>
          ) : null}
          <MediaRow
            side="back"
            media={media}
            canGenerate={canGenerate}
            onPick={attach}
            onGenerated={(id) => setMedia((m) => withMediaItem(m, 'back', 'image', id))}
            onClear={(w) => setMedia((m) => ({ ...m, back: { ...m.back, [w]: undefined } }))}
          />
        </div>

        <div className="card">
          <p className="label">Tags</p>
          <input
            className="field"
            style={{ marginTop: 0 }}
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            placeholder="optional — japanese food"
          />
        </div>

        {problem ? <p className="notice">{problem}</p> : null}

        <div className="note-editor-actions">
          <button className="cta" onClick={save} disabled={busy}>{note ? 'Save it' : 'Add it'}</button>
          <button
            type="button"
            className="cta quiet"
            aria-pressed={false}
            onClick={() => void preview()}
            disabled={busy}
          >
            Preview
          </button>
        </div>
        <button className="cta quiet" onClick={onCancel}>Never mind</button>
      </div>
      )}
    </div>
  );
}

function MediaRow({
  side, media, canGenerate, onPick, onGenerated, onClear,
}: {
  side: MediaFace;
  media: NoteMedia;
  canGenerate: boolean;
  onPick: (where: MediaFace, what: MediaKind, file: File | null) => void;
  onGenerated: (mediaId: string) => void;
  onClear: (what: MediaKind) => void;
}) {
  const slot = media[side] ?? {};
  return (
    <div className="attach">
      {slot.image ? (
        <div className="thumb">
          <img src={`/api/media/${slot.image}`} alt={`${side} illustration`} />
          <button className="pill" onClick={() => onClear('image')}>remove</button>
        </div>
      ) : (
        <label className="pill file">
          ＋ picture
          <input type="file" accept="image/*" onChange={(e) => onPick(side, 'image', e.target.files?.[0] ?? null)} />
        </label>
      )}
      {slot.audio ? (
        <div className="thumb">
          <audio controls src={`/api/media/${slot.audio}`} />
          <button className="pill" onClick={() => onClear('audio')}>remove</button>
        </div>
      ) : (
        <label className="pill file">
          ＋ sound
          <input type="file" accept="audio/*" onChange={(e) => onPick(side, 'audio', e.target.files?.[0] ?? null)} />
        </label>
      )}
      {canGenerate ? <ImageGenerator side={side} onUse={onGenerated} /> : null}
    </div>
  );
}

function ImageGenerator({
  side, onUse,
}: {
  side: MediaFace;
  onUse: (mediaId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState<AiImageModel>('nano-banana-2');
  const [houseStyle, setHouseStyle] = useState(true);
  const [phase, setPhase] = useState<PaintPhase>('idle');
  const [mediaId, setMediaId] = useState('');
  const painting = useRef(false);

  async function paint() {
    if (painting.current) return;
    if (!prompt.trim()) {
      setPhase('failed');
      return;
    }
    painting.current = true;
    setPhase('painting');
    try {
      const result = await api.illustrate(
        illustrationRequest(prompt.trim(), model, houseStyle),
      );
      if ('media_id' in result) {
        setMediaId(result.media_id);
        setPhase('preview');
      } else {
        setMediaId('');
        setPhase(result.outcome);
      }
    } catch {
      setMediaId('');
      setPhase('failed');
    } finally {
      painting.current = false;
    }
  }

  const action = illustrationButtonState(phase);
  const failure =
    phase === 'unavailable' || phase === 'cap' || phase === 'failed'
      ? illustrationFailureMessage(phase)
      : '';

  if (!open) {
    return (
      <button
        type="button"
        className="pill ng-trigger"
        aria-label={`Generate a ${side} illustration`}
        onClick={() => setOpen(true)}
      >
        ✦ Generate
      </button>
    );
  }

  return (
    <section className="ng-panel" aria-label={`Generate a ${side} illustration`}>
      <div className="ng-heading">
        <p className="label">Paint the {side}</p>
        <button type="button" className="ng-close" onClick={() => setOpen(false)} aria-label="Close generator"><Icon name="close" /></button>
      </div>

      <label className="ng-field" htmlFor={`ng-${side}-prompt`}>
        <span>What should the picture show?</span>
        <textarea
          id={`ng-${side}-prompt`}
          className="field area"
          rows={3}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder="a warm scene beside the Sea of Galilee"
        />
      </label>

      <label className="ng-field" htmlFor={`ng-${side}-model`}>
        <span>Painter</span>
        <select
          id={`ng-${side}-model`}
          value={model}
          onChange={(event) => setModel(event.target.value as AiImageModel)}
        >
          <option value="nano-banana-2">Nano Banana 2.1</option>
          <option value="gpt-image-2.6-sunburst">GPT Image 2.6</option>
        </select>
      </label>

      <label className="ng-style">
        <input
          type="checkbox"
          checked={houseStyle}
          onChange={(event) => setHouseStyle(event.target.checked)}
        />
        <span>Use {houseWords().house.mid} house style</span>
      </label>

      {phase === 'preview' && mediaId ? (
        <div className="ng-preview">
          <img src={`/api/media/${mediaId}`} alt="Generated illustration preview" />
          <div className="ng-actions">
            <button
              type="button"
              className="pill ng-use"
              onClick={() => {
                onUse(mediaId);
                setOpen(false);
                setPhase('idle');
              }}
            >
              Use it
            </button>
            <button type="button" className="pill" onClick={() => void paint()}>
              Paint again
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="pill ng-paint"
          disabled={action.disabled}
          onClick={() => void paint()}
        >
          {action.label}
        </button>
      )}

      {failure ? <p className="ng-error" role="status">{failure}</p> : null}
    </section>
  );
}

function parseMedia(raw: string | null | undefined): NoteMedia {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as NoteMedia;
  } catch {
    return {};
  }
}

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
