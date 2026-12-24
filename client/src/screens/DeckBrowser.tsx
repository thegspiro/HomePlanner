import { useEffect, useRef, useState } from 'react';
import { api, isRefusal, type BrowserNote, type NoteKind, type Person } from '../api.ts';
import { kept } from '../kept.ts';
import { back, forgetOpened, initialOpened, useOpened } from '../navigation.ts';
import { saysGone } from '../read-failure.ts';
import { Masthead, plural } from '../ui.tsx';
import { NoteEditor } from './NoteEditor.tsx';
import { SHIPPED_MEMORY, type MemoryWords } from '../../../shared/memory.ts';
import { inMemoryWords, words as houseWords } from '../words.ts';

/** The card editor's opened level (O19): the card's id, or the new-card marker. Never the card itself. */
type DeckEditorLevel = string;
const NEW_CARD = 'new';

const KIND_LABEL: Record<NoteKind, string> = {
  basic: 'Basic',
  basic_reversed: 'Both ways',
  cloze: 'Fill the blank',
  verse: 'Verse',
};

/** The deck whose next opening starts on a new card (the Keeper's Desk, after adding a set). Taken once. */
let startOnNewCard: string | null = null;
export function openWithNewCard(slug: string): void { startOnNewCard = slug; }

type DeckPage = Awaited<ReturnType<typeof api.deckNotes>>;

/** List, search, add, edit and delete the cards in one deck. */
export function DeckBrowser({
  slug, me, go,
}: {
  slug: string;
  me: Person;
  go: (href: string) => void;
}) {
  // The deck's first page with no search, from its kept copy: the mount read's own call text, `query` being the
  // empty search it sends. One copy feeds the five states below.
  const firstPage = (slug: string): DeckPage | undefined => { const query = ''; return kept(() => api.deckNotes(slug, query)); };
  const [first] = useState(() => firstPage(slug));
  const [deck, setDeck] = useState<{ name: string; description: string | null; memory?: MemoryWords } | null>(first?.deck ?? null);
  const memory = deck?.memory ?? SHIPPED_MEMORY;
  const [notes, setNotes] = useState<BrowserNote[]>(first?.notes ?? []);
  const [q, setQ] = useState('');
  // The card editor is an opened thing (CONTRACT §8.1 O19): Back closes it to the deck's list, as Never mind does.
  // Its level holds the card's id (or the new-card marker), never the card: the editor's starting copy is taken from
  // a list read that answered after the last save or delete, so Forward or a remount never hands it the words a save
  // replaced (fix7). A card that is gone (deleted, or not in the search showing) does not reopen.
  const [editing, setEditing] = useState<DeckEditorLevel | null>(() => initialOpened<DeckEditorLevel>('deck:editor'));
  const [editorNote, setEditorNote] = useState<BrowserNote | null>(null);
  // Words for a card the editor could not be given: its read failed with no answer about the card. The level stays;
  // the next tap on edit (or Forward) reads again.
  const [editorProblem, setEditorProblem] = useState<string | null>(null);
  useOpened<DeckEditorLevel>('deck:editor', editing, (next) => {
    if (next === null) closeEditor();
    else return openEditor(next);
  });
  const [confirming, setConfirming] = useState<string | null>(null);
  const [canChange, setCanChange] = useState(first?.can_change ?? false);
  const [canDeleteVerse,setCanDeleteVerse] = useState(first?.can_delete_verse ?? false);
  const [deleteEverywhere,setDeleteEverywhere] = useState(first?.delete_everywhere ?? false);

  function show(page: DeckPage | undefined) {
    setDeck(page?.deck ?? null);
    setNotes(page?.notes ?? []);
    setCanChange(page?.can_change ?? false);
    setCanDeleteVerse(page?.can_delete_verse ?? false);
    setDeleteEverywhere(page?.delete_everywhere ?? false);
  }
  // The deck changes in place (recipe step 6, ISC-87): at the switch the screen takes the NEW deck's kept copy, or
  // nothing, before its read, so a frame never shows the old deck's cards.
  const [shownSlug, setShownSlug] = useState(slug);
  const [asked, setAsked] = useState('');
  const [answered, setAnswered] = useState('');
  const [searchFailed, setSearchFailed] = useState(false);
  // The new deck opens on its own first page, so the old deck's search goes with it.
  if (shownSlug !== slug) {
    setShownSlug(slug); show(firstPage(slug)); setQ(''); setAsked(''); setAnswered(''); setSearchFailed(false);
    setEditing(null); setEditorNote(null); setEditorProblem(null);
  }
  const current = useRef(slug);
  current.current = slug;
  // The search at the last render: an answer for a search she has typed past (the deck's first read, behind a kept
  // copy, among them) never replaces the cards her search found.
  const searched = useRef(q);
  searched.current = q;
  // Each search is its own address: the cards showing are drawn only while they answer the search last sent. From the
  // moment another search goes out until its answer, the list says it is searching, and a search that fails says so;
  // the last search's cards never stand under the new one. A re-read of the same search (after an edit) blanks nothing.
  const cards = shownSlug === slug && asked === answered ? notes : null;

  // Saves and deletes this screen has made, and how many of them the last list read to land began after: the list is
  // fresh enough to hand the editor its starting copy only when no save or delete has come since that read was sent.
  // -1: no read has landed in this mount, and a kept copy is never an editor's starting copy.
  const writes = useRef(0);
  const listSince = useRef(-1);
  // A card the editor is waiting to reopen on the next fresh list (a Forward or a remount while the list may still
  // hold words a save replaced); dropped by any other open or close. A remount onto an open card waits for the mount
  // read.
  const reopening = useRef<string | null>(editing !== null && editing !== NEW_CARD ? editing : null);
  const editingNow = useRef(editing);
  editingNow.current = editing;
  // The writes count each list read in flight began at: a wait for a fresh list starts its own read unless one that
  // began after the last write is already out (fix8: a wait is never passive).
  const readsOut = useRef<number[]>([]);

  /** A list read that began after the last write, unless one is already out. */
  function ensureFreshList() {
    if (!readsOut.current.includes(writes.current)) void load();
  }

  /** Open the editor on a card, from its id: the path a tap and a Forward share. False when the card is not in a
   *  fresh list (deleted, or outside the search showing). */
  function openEditor(id: DeckEditorLevel): boolean {
    reopening.current = null;
    setEditorProblem(null);
    if (id === NEW_CARD) {
      setEditorNote(null);
      setEditing(NEW_CARD);
      return true;
    }
    if (listSince.current === writes.current) {
      const note = notes.find((n) => n.id === id);
      if (!note) return false;
      setEditorNote(note);
      setEditing(id);
      return true;
    }
    reopening.current = id;                    // a list read after the last save opens it, or says it is gone
    editingNow.current = id;                   // before any render: the read may answer first
    setEditorNote(null);
    setEditing(id);
    ensureFreshList();
    return true;
  }

  function closeEditor() {
    reopening.current = null;
    editingNow.current = null;
    setEditorProblem(null);
    setEditorNote(null);
    setEditing(null);
  }

  /** The card a waiting reopen asked for, settled by the list read that just answered, or failed with `error`. A list
   *  read that answered without the card, or a failure that says the deck is gone or not hers, forgets the level; any
   *  other failure keeps it and says so, and the next tap reads again. */
  function settleReopen(page: DeckPage | null, error?: unknown) {
    const wanted = reopening.current;
    if (wanted === null) return;
    reopening.current = null;
    if (editingNow.current !== wanted) return;  // closed or replaced meanwhile: the answer is for no open level
    const note = page?.notes.find((n) => n.id === wanted);
    if (note) {
      setEditorNote(note);
      return;
    }
    if (page === null && !saysGone(error)) {
      setEditorProblem('That card could not be opened just now. Tap edit to try again.');
      return;
    }
    forgetOpened('deck:editor');
    setEditing(null);
  }

  async function load(query = q) {
    setAsked(query);
    setSearchFailed(false);
    const since = writes.current;
    readsOut.current.push(since);
    try {
      const res = await api.deckNotes(slug, query);
      // An answer for a deck the screen has left, or for a search no longer in the box, is dropped.
      if (current.current === slug && searched.current === query) {
        show(res);
        setAnswered(query);
        listSince.current = since;
        if (since === writes.current) settleReopen(res);
      }
    } catch (error) {
      // A refused page comes down; any other failure keeps what shows (ISC-94, ISC-36). Every caller is `void load()`,
      // so a rejection here only ever reached the console as an unhandled one.
      if (isRefusal(error) && current.current === slug) show(undefined);
      if (current.current === slug && searched.current === query) {
        setSearchFailed(true);
        settleReopen(null, error);             // no fresh copy to open the editor on
      }
    } finally {
      readsOut.current.splice(readsOut.current.indexOf(since), 1);
    }
  }
  useEffect(() => { void load(''); }, [slug]);
  // After the first read, so the editor opens in the words of the deck's set.
  useEffect(() => {
    if (!deck || startOnNewCard !== slug) return;
    startOnNewCard = null;
    openEditor(NEW_CARD);
  }, [deck, slug]);

  // Search as you type, but debounced — a nine-year-old types slowly and a
  // request per keystroke over the LAN is a lot of thrash for no benefit.
  useEffect(() => {
    const t = setTimeout(() => void load(q), 220);
    return () => clearTimeout(t);
  }, [q]);

  if (editing === NEW_CARD || (editing !== null && editorNote?.id === editing)) {
    return (
      <NoteEditor
        key={editing}
        slug={slug}
        note={editing === NEW_CARD ? null : editorNote}
        me={me}
        memory={memory}
        // A save closes only the editor it was made from: one a Back or Forward opened since stays open (fix9).
        onDone={() => { const savedFrom = editing; writes.current += 1; if (editingNow.current === savedFrom) closeEditor(); void load(); }}
        onCancel={closeEditor}
      />
    );
  }

  // Scripture is looked up by its reference; any other deck's pieces are pasted into it.
  const illuminator = deck?.memory ? `/illuminator?deck=${encodeURIComponent(slug)}` : '/illuminator';

  return (
    <div className="touch scripture-page db-page">
      <Masthead title={deck?.name ?? 'Deck'} sub={cards ? `${plural(cards.length, 'card')}${answered ? ' found' : ''}` : undefined} />

      <div className="pad stack">
        <button className="back" onClick={() => back('/remembrall', go)}>Back to the shelf</button>
        <div className="db-actions">
          <button className="cta" onClick={() => openEditor(NEW_CARD)}>＋ Add a card</button>
          {me.role === 'admin' ? (
            <a
              className="cta quiet"
              href={illuminator}
              onClick={(event) => {
                event.preventDefault();
                go(illuminator);
              }}
            >
              ✦ The Illuminator
            </a>
          ) : null}
        </div>

        <input
          className="field"
          placeholder="search this deck"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />

        {editorProblem ? <p className="meta" role="status">{editorProblem}</p>
          : editing !== null && editing !== NEW_CARD ? <p className="meta" role="status">Opening the card…</p> : null}

        {cards === null ? (
          <p className="meta" role="status">{searchFailed ? 'That search did not finish. Change it to try again.' : 'Searching…'}</p>
        ) : null}

        {(cards ?? []).map((n) => (
          <div className="card" key={n.id}>
            <div className="row">
              <div className="grow">
                <div className="name">{summarise(n)}</div>
                <div className="meta">
                  {n.kind === 'verse' ? inMemoryWords(KIND_LABEL.verse, memory) : KIND_LABEL[n.kind] ?? n.kind} · {plural(n.cards, 'card')}
                  {n.tags ? ` · ${n.tags}` : ''}
                </div>
              </div>
            </div>
            {canChange || (n.kind === 'verse' && canDeleteVerse) ? (
              <>
                <div className="divider" />
                <div className="row">
                  {canChange ? <button className="pill btn btn-quiet" onClick={() => openEditor(n.id)}>
                    edit
                  </button> : null}
                  <NoteDeleteControl
                    allowed={n.kind === 'verse' ? canDeleteVerse : canChange}
                    confirming={confirming === n.id}
                    memory={memory}
                    deleteEverywhere={n.kind === 'verse' && deleteEverywhere}
                    onConfirm={() => setConfirming(n.id)}
                    onDelete={async () => { try { await api.deleteNote(n.id); } finally { writes.current += 1; } setConfirming(null); void load(); }}
                    onKeep={() => setConfirming(null)}
                  />
                  <div className="grow" />
                </div>
              </>
            ) : null}
          </div>
        ))}

        {cards?.length === 0 ? (
          <div className="card">
            <p className="meta" style={{ textAlign: 'center', margin: 0 }}>
              {answered ? 'Nothing matches that.' : 'This deck is empty. Add the first card.'}
            </p>
          </div>
        ) : null}

      </div>
    </div>
  );
}

export function NoteDeleteControl({allowed,confirming,deleteEverywhere=false,memory=SHIPPED_MEMORY,onConfirm,onDelete,onKeep}: {
  allowed:boolean; confirming:boolean; deleteEverywhere?:boolean; memory?:MemoryWords; onConfirm:()=>void; onDelete:()=>void; onKeep:()=>void;
}) {
  if (!allowed) return null;
  if (!confirming) return <button className="pill btn btn-quiet btn-danger" onClick={onConfirm}>delete</button>;
  const buttons=<>
    <button className="pill btn btn-quiet btn-danger" onClick={onDelete}>really delete</button>
    <button className="pill btn btn-quiet" onClick={onKeep}>keep it</button>
  </>;
  return deleteEverywhere ? <div className="stack">
    <p className="meta" style={{margin:0}}>This removes the {memory.one} from {houseWords().house.mid} and erases everyone’s {houseWords().house.bare} history for it. The {memory.one} will be removed from everyone’s Anki, phones included, on their next sync. Anki keeps its old answers only in its stats.</p>
    <div className="row">{buttons}</div>
  </div> : buttons;
}

/** One line that identifies the card in a list. */
function summarise(n: BrowserNote): string {
  const raw =
    n.kind === 'verse' ? (n.reference ?? n.text)
    : n.kind === 'cloze' ? n.text.replace(/\{\{c\d+::(.*?)(?:::.*?)?\}\}/g, '[$1]')
    : (n.prompt ?? n.text);
  return raw.length > 90 ? `${raw.slice(0, 90)}…` : raw;
}
