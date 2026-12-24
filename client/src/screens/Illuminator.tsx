import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  api,
  type AiImageModel,
  type IlluminatorApproveResult,
  type IlluminatorComponent,
  type IlluminatorComponentKind,
  type IlluminatorDraft,
  type IlluminatorDraftPatch,
  type IlluminatorPassage,
} from '../api.ts';
import { Masthead, plural } from '../ui.tsx';

type IlluminatorClient = Pick<
  typeof api,
  | 'passage'
  | 'generateIlluminatorSet'
  | 'updateIlluminatorDraft'
  | 'approveIlluminatorDraft'
>;

type IlluminatorLoader = Pick<
  IlluminatorClient,
  'passage' | 'generateIlluminatorSet'
>;

type FlowPhase =
  | 'idle'
  | 'resolving'
  | 'generating'
  | 'saving'
  | 'painting'
  | 'approving'
  | 'approved';

type GroupDefinition = {
  label: string;
  kinds: IlluminatorComponentKind[];
  note: string;
};

const GROUPS: GroupDefinition[] = [
  { label: 'Recite', kinds: ['recite'], note: 'reference and words, both ways' },
  { label: 'The ladder', kinds: ['ladder'], note: 'built up blank by blank' },
  { label: 'First letters', kinds: ['first-letters'], note: 'one guide per verse' },
  { label: 'Chain & scramble', kinds: ['chain', 'scramble'], note: 'sequence and order' },
  { label: 'The illumination', kinds: ['illumination'], note: 'look, then recite' },
  { label: 'Good questions', kinds: ['question'], note: 'written by the model, yours to edit' },
];

export type IlluminatorGroup = GroupDefinition & {
  components: IlluminatorComponent[];
};

export function groupIlluminatorComponents(
  components: IlluminatorComponent[],
): IlluminatorGroup[] {
  return GROUPS.map((group) => ({
    ...group,
    components: components.filter((component) =>
      group.kinds.includes(component.kind),
    ),
  })).filter((group) => group.components.length > 0);
}

export function approvedLearnerIds(draft: IlluminatorDraft): string[] {
  return draft.payload.learners
    .filter((learner) => learner.member && learner.checked)
    .map((learner) => learner.id);
}

export function questionEditPatch(
  componentId: string,
  prompt: string,
  answer: string,
): IlluminatorDraftPatch {
  return {
    component_id: componentId,
    prompt: prompt.trim(),
    answer: answer.trim(),
  };
}

export async function loadIlluminatorDraft(
  client: IlluminatorLoader,
  rawReference: string,
  onPassage: (passage: IlluminatorPassage) => void,
  pasted?: { text: string; deck: string },
): Promise<{ passage: IlluminatorPassage; draft: IlluminatorDraft | null }> {
  const reference = rawReference.trim();
  if (pasted) {
    // Nothing to look up: the draft's own passage is the words that were pasted.
    const draft = await client.generateIlluminatorSet(reference, pasted);
    return { passage: { ...draft.payload.passage, existing: null }, draft };
  }
  const passage = await client.passage(reference);
  onPassage(passage);
  if (passage.existing) return { passage, draft: null };
  const draft = await client.generateIlluminatorSet(reference);
  return { passage, draft };
}

export function Illuminator({
  go,
  deck = null,
  client = api,
}: {
  /** The deck a pasted piece goes to; without one, scripture is looked up for the family's verses. */
  deck?: string | null;
  go: (href: string) => void;
  client?: IlluminatorClient;
}) {
  const [reference, setReference] = useState('');
  const [pieceText, setPieceText] = useState('');
  const [passage, setPassage] = useState<IlluminatorPassage | null>(null);
  const [draft, setDraft] = useState<IlluminatorDraft | null>(null);
  const [phase, setPhase] = useState<FlowPhase>('idle');
  const [problem, setProblem] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editPrompt, setEditPrompt] = useState('');
  const [editAnswer, setEditAnswer] = useState('');
  const [approved, setApproved] = useState<IlluminatorApproveResult | null>(null);
  const [paintPrompt, setPaintPrompt] = useState('');
  const working = useRef(false);

  async function generate(event: FormEvent) {
    event.preventDefault();
    const requested = reference.trim();
    if (!requested || (deck && !pieceText.trim()) || working.current) return;
    working.current = true;
    setProblem('');
    setDraft(null);
    setApproved(null);
    setPassage(null);
    setPhase(deck ? 'generating' : 'resolving');
    try {
      const result = await loadIlluminatorDraft(
        client,
        requested,
        (resolved) => {
          setPassage(resolved);
          if (!resolved.existing) setPhase('generating');
        },
        deck ? { text: pieceText, deck } : undefined,
      );
      setReference(result.passage.canonical);
      setDraft(result.draft);
      setPhase('idle');
    } catch (error) {
      setPhase('idle');
      setProblem(problemMessage(error, deck ? 'That piece did not reach the desk.' : 'That reference did not resolve in the family Bible.'));
    } finally {
      working.current = false;
    }
  }

  async function patchDraft(
    patch: IlluminatorDraftPatch,
    nextPhase: FlowPhase = 'saving',
  ): Promise<IlluminatorDraft | null> {
    if (!draft || working.current) return null;
    working.current = true;
    setProblem('');
    setPhase(nextPhase);
    try {
      const next = await client.updateIlluminatorDraft(draft.id, patch);
      setDraft(next);
      setPassage({ ...next.payload.passage, existing: null });
      setPhase('idle');
      return next;
    } catch (error) {
      setPhase('idle');
      setProblem(problemMessage(error, 'That change did not stay on the page.'));
      return null;
    } finally {
      working.current = false;
    }
  }

  function beginEdit(component: IlluminatorComponent) {
    setEditingId(component.id);
    setEditPrompt(component.prompt);
    setEditAnswer(component.answer);
  }

  async function saveEdit() {
    if (!editingId || !editPrompt.trim() || !editAnswer.trim()) return;
    const saved = await patchDraft(
      questionEditPatch(editingId, editPrompt, editAnswer),
    );
    if (saved) setEditingId(null);
  }

  async function approve() {
    if (!draft || working.current) return;
    const userIds = approvedLearnerIds(draft);
    if (!userIds.length) {
      setProblem('Choose at least one child before approving the set.');
      return;
    }
    working.current = true;
    setProblem('');
    setPhase('approving');
    try {
      const result = await client.approveIlluminatorDraft(draft.id, userIds);
      setApproved(result);
      setPhase('approved');
    } catch (error) {
      setPhase('idle');
      setProblem(problemMessage(error, 'The set did not reach the family deck.'));
    } finally {
      working.current = false;
    }
  }

  return (
    <div className="il-page">
      <Masthead
        title="The Illuminator"
        sub={deck ? 'Paste a piece. It sets the type; you approve the page.' : 'Give it a passage. It sets the type; you approve the page.'}
      />
      <IlluminatorView
        reference={reference}
        pasted={deck ? { text: pieceText, onText: (next) => { setPieceText(next); setProblem(''); } } : undefined}
        passage={passage}
        draft={draft}
        phase={phase}
        problem={problem}
        editingId={editingId}
        editPrompt={editPrompt}
        editAnswer={editAnswer}
        approved={approved}
        onReference={(next) => {
          setReference(next);
          setProblem('');
        }}
        onGenerate={generate}
        onRegenerate={() => void patchDraft({ action: 'regenerate' })}
        onEdit={beginEdit}
        onEditPrompt={setEditPrompt}
        onEditAnswer={setEditAnswer}
        onSaveEdit={() => void saveEdit()}
        onCancelEdit={() => setEditingId(null)}
        onToggleAside={(component) =>
          void patchDraft({
            component_id: component.id,
            set_aside: !component.set_aside,
          })}
        paintPrompt={paintPrompt}
        onPaintPrompt={setPaintPrompt}
        onRepaint={(model) =>
          void patchDraft(
            {
              action: 'illustrate',
              model,
              prompt: paintPrompt.trim() || undefined,
            },
            'painting',
          )}
        onToggleLearner={(id, checked) =>
          void patchDraft({ user_id: id, checked })}
        onApprove={() => void approve()}
        onKeepDraft={() => go(`/decks/${deck ?? 'family-verses'}`)}
      />
    </div>
  );
}

export function IlluminatorView({
  reference,
  pasted,
  passage,
  draft,
  phase,
  problem,
  editingId,
  editPrompt,
  editAnswer,
  approved,
  onReference,
  onGenerate,
  onRegenerate,
  onEdit,
  onEditPrompt,
  onEditAnswer,
  onSaveEdit,
  onCancelEdit,
  onToggleAside,
  paintPrompt,
  onPaintPrompt,
  onRepaint,
  onToggleLearner,
  onApprove,
  onKeepDraft,
}: {
  reference: string;
  /** Set when the piece is pasted in, for a deck that is not scripture. */
  pasted?: { text: string; onText: (value: string) => void };
  passage: IlluminatorPassage | null;
  draft: IlluminatorDraft | null;
  phase: FlowPhase;
  problem: string;
  editingId: string | null;
  editPrompt: string;
  editAnswer: string;
  approved?: IlluminatorApproveResult | null;
  onReference: (value: string) => void;
  onGenerate: (event: FormEvent) => void;
  onRegenerate: () => void;
  onEdit: (component: IlluminatorComponent) => void;
  onEditPrompt: (value: string) => void;
  onEditAnswer: (value: string) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onToggleAside: (component: IlluminatorComponent) => void;
  paintPrompt: string;
  onPaintPrompt: (value: string) => void;
  onRepaint: (model: AiImageModel) => void;
  onToggleLearner: (id: string, checked: boolean) => void;
  onApprove: () => void;
  onKeepDraft?: () => void;
}) {
  const busy =
    phase === 'resolving' ||
    phase === 'generating' ||
    phase === 'saving' ||
    phase === 'painting' ||
    phase === 'approving';
  const displayedPassage =
    passage ?? (draft ? { ...draft.payload.passage, existing: null } : null);
  const paintPromptField = (
    <label className="il-paint-prompt">
      <span className="il-paint-prompt-label">
        Paint it your way — your words go to the painter exactly as written
      </span>
      <input
        type="text"
        maxLength={300}
        value={paintPrompt}
        placeholder={`any picture that will make this ${pasted ? 'piece' : 'verse'} stick — cartoon, photo, anything`}
        disabled={busy || phase === 'approved'}
        onChange={(event) => onPaintPrompt(event.target.value)}
      />
    </label>
  );
  const active =
    draft?.payload.components.filter((component) => !component.set_aside) ?? [];
  const groups = draft
    ? groupIlluminatorComponents(draft.payload.components)
    : [];
  const groupedByLabel = new Map(groups.map((group) => [group.label, group]));
  const kinds = new Set(active.map((component) => component.kind)).size;
  const checked = draft ? approvedLearnerIds(draft) : [];
  const place = pasted ? 'deck' : 'family deck';

  return (
    <div className="il-desk">
      <form className="card il-reference" onSubmit={onGenerate}>
        <label className="il-cap" htmlFor="illuminator-reference">
          {pasted ? 'Title and author' : 'The passage'}
        </label>
        <div className="il-reference-row">
          <input
            id="illuminator-reference"
            className="il-reference-input"
            value={reference}
            onChange={(event) => onReference(event.target.value)}
            placeholder={pasted ? 'Stopping by Woods · Robert Frost' : 'Philippians 4:6–7'}
            autoComplete="off"
          />
          <button
            className="il-primary btn"
            type="submit"
            disabled={busy || !reference.trim() || (pasted !== undefined && !pasted.text.trim())}
          >
            {phase === 'resolving'
              ? 'Finding the passage…'
              : phase === 'generating'
                ? 'Setting the type…'
                : 'Generate the set'}
          </button>
        </div>
        {pasted ? (
          <label className="il-paste">
            <span className="il-cap">The words</span>
            <textarea
              className="il-editbox"
              rows={6}
              maxLength={2000}
              value={pasted.text}
              onChange={(event) => pasted.onText(event.target.value)}
              placeholder="Paste it here, one line under another."
            />
          </label>
        ) : null}

        {displayedPassage && !pasted ? (
          <>
            <p className="il-passage">
              {displayedPassage.verses.map((verse) => (
                <span className="il-verse" key={verse.n}>
                  <sup className="il-vnum">{verse.n}</sup>
                  {verse.text}{' '}
                </span>
              ))}
            </p>
            <p className="il-source">KJV · The family Bible</p>
            <p className="il-passage-note">
              {displayedPassage.existing ? (
                <>
                  This passage already lives in The Remembrall as{' '}
                  <strong>
                    {displayedPassage.existing.reference ??
                      displayedPassage.canonical}
                  </strong>
                  . No duplicate set was made.
                </>
              ) : (
                <>
                  ✦ This passage is new — no existing cards for{' '}
                  <strong>{displayedPassage.canonical}</strong> under any
                  spelling.
                </>
              )}
            </p>
          </>
        ) : null}
      </form>

      {problem ? <p className="il-problem" role="alert">{problem}</p> : null}

      {draft ? (
        <>
          <section className="il-summary" aria-label="Set summary">
            <p className="il-count">
              {plural(active.length, 'card')} · {plural(kinds, 'kind')}
            </p>
            <p className="il-provenance">
              {pasted
                ? 'The words are exactly as you pasted them — the models only wrote the questions and the picture.'
                : 'Scripture is word-perfect from the family Bible — the models only wrote the questions and the picture.'}
            </p>
            <button
              className="il-ground-action"
              type="button"
              disabled={busy || phase === 'approved'}
              onClick={onRegenerate}
            >
              ↻ Regenerate (keeps your edits)
            </button>
          </section>

          {GROUPS.map((definition) => {
            const group = groupedByLabel.get(definition.label);
            if (!group) {
              if (
                definition.kinds.includes('illumination') &&
                draft.payload.art_status !== 'ok'
              ) {
                return (
                  <div key={definition.label}>
                    <MissingSection
                      label={definition.label}
                      message={artNote(draft)}
                      action="↻ paint again"
                      disabled={busy || phase === 'approved'}
                      onAction={() => onRepaint(draft.payload.image_model)}
                    />
                    {paintPromptField}
                  </div>
                );
              }
              if (
                definition.kinds.includes('question') &&
                draft.payload.question_status !== 'ok'
              ) {
                return (
                  <MissingSection
                    key={definition.label}
                    label={definition.label}
                    message={questionNote(draft)}
                  />
                );
              }
              return null;
            }
            return (
              <section className="il-group" key={group.label}>
                <div className="il-kindhead">
                  <h2>{group.label}</h2>
                  <span>
                    · {group.components.length} · {group.note}
                  </span>
                </div>
                <div className="il-grid">
                  {group.components.map((component) => (
                    <IlluminatorCard
                      key={component.id}
                      component={component}
                      draft={draft}
                      editing={editingId === component.id}
                      editPrompt={editPrompt}
                      editAnswer={editAnswer}
                      busy={busy || phase === 'approved'}
                      onEdit={onEdit}
                      onEditPrompt={onEditPrompt}
                      onEditAnswer={onEditAnswer}
                      onSaveEdit={onSaveEdit}
                      onCancelEdit={onCancelEdit}
                      onToggleAside={onToggleAside}
                      onRepaint={onRepaint}
                      paintPromptField={
                        component.kind === 'illumination'
                          ? paintPromptField
                          : null
                      }
                    />
                  ))}
                </div>
                {group.kinds.includes('illumination') &&
                draft.payload.art_status !== 'ok' ? (
                  <p className="il-honest-note">{artNote(draft)}</p>
                ) : null}
                {group.kinds.includes('question') &&
                draft.payload.question_status !== 'ok' ? (
                  <p className="il-honest-note">{questionNote(draft)}</p>
                ) : null}
              </section>
            );
          })}

          <section className="card il-approval">
            <p className="il-cap">Who learns this passage?</p>
            <div className="il-learners">
              {draft.payload.learners.map((learner) => (
                <span className="il-learner-choice" key={learner.id}>
                  <button
                    className={`il-learner${
                      learner.checked ? ' on' : ''
                    }${learner.member ? '' : ' il-learner-nonmember'}`}
                    type="button"
                    aria-pressed={learner.checked}
                    aria-label={
                      learner.member
                        ? learner.name
                        : `${learner.name}. Not studying this deck yet — she joins from her own shelf, not here`
                    }
                    disabled={!learner.member || busy || phase === 'approved'}
                    onClick={() => onToggleLearner(learner.id, !learner.checked)}
                  >
                    <span aria-hidden="true">{learner.glyph}</span>{' '}
                    {learner.name}{learner.checked ? ' ✓' : ''}
                  </button>
                  {!learner.member ? (
                    <small className="il-learner-note">
                      Not studying this deck yet — she joins from her own shelf,
                      not here
                    </small>
                  ) : null}
                </span>
              ))}
            </div>
            <div className="il-approve-row">
              <button
                className="il-primary btn"
                type="button"
                disabled={
                  busy ||
                  phase === 'approved' ||
                  active.length === 0 ||
                  checked.length === 0
                }
                onClick={onApprove}
              >
                {phase === 'approving'
                  ? `Sending to the ${place}…`
                  : approved
                    ? `Approved ${plural(approved.cards, 'card')}`
                    : `Approve ${plural(active.length, 'card')} → the ${place}`}
              </button>
              {onKeepDraft && !approved ? (
                <button
                  className="il-card-action"
                  type="button"
                  disabled={busy}
                  onClick={onKeepDraft}
                >
                  Keep as draft
                </button>
              ) : null}
            </div>
            <p className="il-approval-note">
              {approved
                ? `${plural(approved.cards, 'card')} ${
                    approved.cards === 1 ? 'is' : 'are'
                  } now in the ${place} for ${plural(
                    approved.learners.length,
                    'child',
                    'children',
                  )}.`
                : 'Nothing touches anyone’s schedule until you approve.'}
            </p>
          </section>
        </>
      ) : null}
    </div>
  );
}

function MissingSection({
  label,
  message,
  action,
  disabled,
  onAction,
}: {
  label: string;
  message: string;
  action?: string;
  disabled?: boolean;
  onAction?: () => void;
}) {
  return (
    <section className="il-group">
      <div className="il-kindhead">
        <h2>{label}</h2>
      </div>
      <div className="card il-missing-card">
        <p className="il-honest-note">{message}</p>
        {action && onAction ? (
          <button
            className="il-card-action"
            type="button"
            disabled={disabled}
            onClick={onAction}
          >
            {action}
          </button>
        ) : null}
      </div>
    </section>
  );
}

function IlluminatorCard({
  component,
  draft,
  editing,
  editPrompt,
  editAnswer,
  busy,
  onEdit,
  onEditPrompt,
  onEditAnswer,
  onSaveEdit,
  onCancelEdit,
  onToggleAside,
  onRepaint,
  paintPromptField,
}: {
  component: IlluminatorComponent;
  draft: IlluminatorDraft;
  editing: boolean;
  editPrompt: string;
  editAnswer: string;
  busy: boolean;
  onEdit: (component: IlluminatorComponent) => void;
  onEditPrompt: (value: string) => void;
  onEditAnswer: (value: string) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onToggleAside: (component: IlluminatorComponent) => void;
  onRepaint: (model: AiImageModel) => void;
  paintPromptField?: ReactNode;
}) {
  return (
    <article
      className={`il-card${component.set_aside ? ' il-card-aside' : ''}${
        editing ? ' il-card-editing' : ''
      }`}
    >
      <p className="il-card-kind">{componentLabel(component, draft.payload.pasted !== undefined)}</p>

      {editing ? (
        <>
          <label className="il-edit-label">
            Question
            <textarea
              className="il-editbox"
              name="question-prompt"
              rows={3}
              value={editPrompt}
              onChange={(event) => onEditPrompt(event.target.value)}
            />
          </label>
          <label className="il-edit-label">
            Answer
            <textarea
              className="il-editbox"
              name="question-answer"
              rows={3}
              value={editAnswer}
              onChange={(event) => onEditAnswer(event.target.value)}
            />
          </label>
        </>
      ) : component.kind === 'illumination' &&
        draft.payload.illustration_media_id ? (
        <div className="il-plate">
          <img
            src={`/api/media/${draft.payload.illustration_media_id}`}
            alt={`Illumination for ${draft.reference}`}
          />
          <p>{component.prompt}</p>
        </div>
      ) : component.kind === 'scramble' ? (
        <div className="il-slips">
          {component.prompt
            .split('\n')
            .map((line) => line.replace(/^—\s*/, '').trim())
            .filter(Boolean)
            .map((line) => (
              <span className="il-slip" key={line}>{line}</span>
            ))}
        </div>
      ) : (
        <>
          <p className="il-card-front">{component.prompt}</p>
          <p className="il-card-back">{component.answer}</p>
        </>
      )}

      <div className="il-card-actions">
        {editing ? (
          <>
            <button
              className="il-card-action il-save"
              type="button"
              disabled={busy || !editPrompt.trim() || !editAnswer.trim()}
              onClick={onSaveEdit}
            >
              save
            </button>
            <button
              className="il-card-action"
              type="button"
              disabled={busy}
              onClick={onCancelEdit}
            >
              cancel
            </button>
          </>
        ) : component.set_aside ? (
          <button
            className="il-card-action"
            type="button"
            disabled={busy}
            onClick={() => onToggleAside(component)}
          >
            ↩ restore
          </button>
        ) : (
          <>
            {component.kind === 'question' ? (
              <button
                className="il-card-action"
                type="button"
                disabled={busy}
                onClick={() => onEdit(component)}
              >
                ✎ edit
              </button>
            ) : null}
            {component.kind === 'illumination' ? (
              <>
                {paintPromptField}
                <button
                  className="il-card-action"
                  type="button"
                  disabled={busy}
                  onClick={() => onRepaint(draft.payload.image_model)}
                >
                  ↻ paint again
                </button>
              </>
            ) : null}
            {/* A pasted piece's own cards come as one, so only its questions and picture can be left out. */}
            {!draft.payload.pasted || component.kind === 'question' || component.kind === 'illumination' ? <button
              className="il-card-action il-warn"
              type="button"
              disabled={busy}
              onClick={() => onToggleAside(component)}
            >
              ✕ set aside
            </button> : null}
          </>
        )}
      </div>
    </article>
  );
}

function componentLabel(component: IlluminatorComponent, pasted: boolean): string {
  if (pasted && component.template === 'ref2text') return 'Title → words';
  if (pasted && component.template === 'text2ref') return 'Words → title';
  if (component.template === 'ref2text') return 'Reference → words';
  if (component.template === 'text2ref') return 'Words → reference';
  if (component.kind === 'ladder') {
    return `Rung ${component.template.split(':')[1] ?? ''}`.trim();
  }
  if (component.kind === 'first-letters') {
    return `First letters · v${component.template.split(':')[1] ?? ''}`;
  }
  if (component.kind === 'chain') {
    return `Chain · v${component.template.split(':')[1] ?? ''}`;
  }
  if (component.kind === 'scramble') {
    return `Scramble · v${component.template.split(':')[1] ?? ''}`;
  }
  if (component.kind === 'illumination') return 'Illumination → recite';
  return component.edited ? 'Question · edited' : 'Question';
}

function questionNote(draft: IlluminatorDraft): string {
  const cards = draft.payload.pasted ? 'other cards' : 'scripture cards';
  return draft.payload.question_status === 'unavailable' ||
    draft.payload.question_status === 'declined'
    ? `The question writer wasn’t available today. The ${cards} are still ready.`
    : `The questions didn’t come back cleanly. The ${cards} are still ready.`;
}

function artNote(draft: IlluminatorDraft): string {
  if (draft.payload.illustration_media_id) {
    return 'The new paint didn’t take. The plate already on the page was kept.';
  }
  if (draft.payload.art_status === 'cap') {
    return 'That’s enough painting for today. This set can still be approved without an illumination.';
  }
  return draft.payload.art_status === 'unavailable' ||
    draft.payload.art_status === 'declined'
    ? 'The paints aren’t out today. This set can still be approved without an illumination.'
    : 'The paint didn’t take. This set can still be approved without an illumination.';
}

function problemMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
