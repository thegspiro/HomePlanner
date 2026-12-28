import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  api,
  isRefusal,
  type GroceryItem,
  type GroceryState,
  type Person,
} from '../api.ts';
import { readSince, saveLanded } from '../draft.ts';
import { kept } from '../kept.ts';
import { TickGuard, tapPoint, type TapPoint } from '../tick.ts';
import { placeNotice } from '../notice.ts';
import { Masthead } from '../ui.tsx';

type MaybeResult = boolean | void | Promise<boolean | void>;
/** A read of the list: its place in the screen's order (`n`) and the save count when it was sent (`at`). */
type ListRead = { readonly n: number; readonly at: number };

type GroceryViewProps = {
  state: GroceryState;
  pending: string | null;
  notice: string | null;
  onAddItem: (name: string, qtyNote?: string) => MaybeResult;
  onDoneItem: (id: string, at?: TapPoint) => MaybeResult;
  /** Send the list to the receipt printer. */
  onPrint?: () => void;
  /** True while that request is on its way. */
  printing?: boolean;
  /** Items shown checked before the server has answered: the one tick that runs ahead (ISC-61, ISA Decisions 2026-11-13 07:50). */
  ticked?: ReadonlySet<string>;
  /** True while that item's check-off is saving: its box alone wears the in-flight cue (ISC-59). */
  saving?: (id: string) => boolean;
};
const NONE: ReadonlySet<string> = new Set();
const NOT_SAVING = () => false;
const PRINT_SENT = "The list is on its way to the printer. If the printer is off, it prints when it's back on.";
/** How long that stays up before it steps off the list it sits over. */
const PRINT_SENT_MS = 6_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The grocery list did not answer.';
}

function requesterLine(item: GroceryItem): string {
  return [...new Set([item.added_by_name, ...item.requesters])].join(' + ');
}

function ItemAddForm({
  historyNames,
  busy,
  onAdd,
}: {
  historyNames: string[];
  busy: boolean;
  onAdd: (name: string, qtyNote?: string) => MaybeResult;
}) {
  const [name, setName] = useState('');
  const [qtyNote, setQtyNote] = useState('');
  const nameRef = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const itemName = name.trim();
    const note = qtyNote.trim();
    if (!itemName || busy) return;
    const accepted = await onAdd(itemName, note || undefined);
    if (accepted === false) return;
    setName('');
    setQtyNote('');
    nameRef.current?.focus();
  }

  return (
    <form className="card grocery-card grocery-add" onSubmit={(event) => void submit(event)}>
      <label className="grocery-field grocery-item-field">
        <span>What do we need?</span>
        <input
          ref={nameRef}
          className="grocery-text-input"
          type="text"
          value={name}
          list="grocery-history"
          autoComplete="off"
          enterKeyHint="done"
          required
          disabled={busy}
          onChange={(event) => setName(event.currentTarget.value)}
        />
      </label>
      <label className="grocery-field grocery-note-field">
        <span>Qty / note <small>optional</small></span>
        <input
          className="grocery-text-input"
          type="text"
          value={qtyNote}
          enterKeyHint="done"
          disabled={busy}
          onChange={(event) => setQtyNote(event.currentTarget.value)}
        />
      </label>
      <button className="grocery-action grocery-add-action" type="submit" disabled={busy || !name.trim()}>
        {busy ? 'Adding…' : 'Add to the list'}
      </button>
      <datalist id="grocery-history">
        {historyNames.map((historyName) => (
          <option value={historyName} key={historyName} />
        ))}
      </datalist>
    </form>
  );
}

function IntakeItemRow({
  item,
  busy,
  checked,
  saving,
  onDone,
}: {
  item: GroceryItem;
  busy: boolean;
  checked: boolean;
  saving: boolean;
  onDone: (id: string, at?: TapPoint) => MaybeResult;
}) {
  return (
    <li className="grocery-intake-item">
      <div className="grocery-item-copy">
        <strong>{item.name}</strong>
        {item.qty_note ? <span className="grocery-qty">{item.qty_note}</span> : null}
        <small>{requesterLine(item)}</small>
      </div>
      <label className="grocery-check">
        <input
          type="checkbox"
          checked={checked}
          disabled={busy}
          data-grocery-done={item.id}
          aria-label={`Check off ${item.name}`}
          data-saving={saving ? '' : undefined}
          // The change event is the click's own, so its point is where the finger landed (none for a key press). That
          // point tells a second tap at the same spot from a tap on the row that slid up under it (ISC-63).
          onChange={(event) => void onDone(item.id, tapPoint(event?.nativeEvent as MouseEvent | undefined))}
        />
      </label>
    </li>
  );
}

function IntakeGroup({
  items,
  pending,
  ticked,
  saving,
  onDone,
}: {
  items: GroceryItem[];
  pending: string | null;
  ticked: ReadonlySet<string>;
  saving: (id: string) => boolean;
  onDone: (id: string, at?: TapPoint) => MaybeResult;
}) {
  return (
    <section className="card grocery-card grocery-intake-group">
      <ul className="grocery-intake-list">
        {items.map((item) => (
          <IntakeItemRow
            item={item}
            busy={pending !== null}
            checked={ticked.has(item.id) || pending === `done:${item.id}`}
            saving={saving(item.id)}
            onDone={onDone}
            key={item.id}
          />
        ))}
      </ul>
    </section>
  );
}

export function GroceryUnavailable({
  loaded,
  notice,
  onRetry,
}: {
  loaded: boolean;
  notice: string | null;
  onRetry: () => void;
}) {
  return (
    <main className="grocery-page">
      <Masthead title="Groceries" sub="The family list" />
      <div className="grocery-stack">
        {loaded ? (
          <section className="card grocery-card grocery-status-card" role="alert">
            <p>{notice ?? 'The grocery list could not be opened.'}</p>
            <button className="grocery-action" type="button" onClick={onRetry}>
              Try again
            </button>
          </section>
        ) : (
          <p className="grocery-loading" role="status">Gathering the list…</p>
        )}
      </div>
    </main>
  );
}

export function GroceryView({
  state,
  pending,
  notice,
  onAddItem,
  onDoneItem,
  onPrint,
  printing = false,
  ticked = NONE,
  saving = NOT_SAVING,
}: GroceryViewProps) {
  return (
    <main className="grocery-page">
      <Masthead title="Groceries" sub="The family list" />
      <div className="grocery-stack">
        {notice ? <p ref={(el) => placeNotice(el)} className="grocery-notice page-notice" role="status">{notice}</p> : null}

        <section className="grocery-region" aria-labelledby="grocery-intake-heading">
          <h2 className="grocery-region-title" id="grocery-intake-heading">THE INTAKE</h2>
          <div className="grocery-add-grid">
            <ItemAddForm
              historyNames={state.history_names}
              busy={pending === 'add-item'}
              onAdd={onAddItem}
            />
          </div>
          {onPrint && state.items.length > 0 ? (
            <button className="grocery-quiet-button grocery-print" type="button" disabled={printing} onClick={onPrint}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 9V3.5h10V9" />
                <rect x="3.5" y="9" width="17" height="7.5" rx="1.5" />
                <path d="M7 14h10v6.5H7z" />
              </svg>
              {printing ? 'Sending…' : 'Print the list'}
            </button>
          ) : null}
          {state.items.length > 0 ? (
            <IntakeGroup
              items={state.items}
              pending={pending}
              ticked={ticked}
              saving={saving}
              onDone={onDoneItem}
            />
          ) : (
            <section className="card grocery-card grocery-empty">
              Nothing is waiting on the list.
            </section>
          )}
        </section>
      </div>
    </main>
  );
}

export function Grocery({ me: _me }: { me: Person }) {
  const [state, setState] = useState<GroceryState | null>(() => kept(() => api.groceryState()) ?? null);
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The check-off is a tick (smooth pass, CONTRACT.md §11): one guard, one key per item, so only the box tapped shows the
  // cue and a second tap at the same spot sends nothing. Groceries is the one tick that runs ahead of the server (ISA
  // Decisions 2026-11-13 07:50): the box shows checked at the tap, and `ticked` holds those items until the list is read.
  const [printing, setPrinting] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const [, rerender] = useState(0);
  const mounted = useRef(true);
  const reads = useRef(0);
  // Every save here (a check-off, an added item) is counted, and every read of the list lands through landList: the
  // newest read wins (`reads`), and an answer to a read sent before a later save is read again (fix6; live, the shared
  // `pending` kept the add and a check-off's refresh apart).
  const saves = useRef(0);
  const [guard] = useState(() => new TickGuard(() => { if (mounted.current) rerender((n) => n + 1); }, { serial: true }));
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  /** Every read of the list on this screen (the first load and its retry, an add's refresh, a tick's re-read) takes a
   *  ticket here and lands through landList: one order for all of them (fix6). */
  function beginRead(): ListRead {
    return { n: ++reads.current, at: saves.current };
  }

  /** Lands a list read: the newest read wins, so one begun before another is never applied over it; and an answer to
   *  a read sent before a later save is read again first (readSince). Whatever list lands hands the checked-ahead
   *  paint over (a tick whose row went is dropped). False when a newer read took its place. */
  async function landList(read: ListRead, answer: GroceryState): Promise<boolean> {
    const next = saves.current === read.at ? answer : await readSince(saves, () => api.groceryState());
    if (!mounted.current || read.n !== reads.current) return false;
    setState(next);
    setTicked((held) => new Set([...held].filter((id) => next.items.some((item) => item.id === id))));
    return true;
  }

  /** Reads the list after a tick. The tick's own words stay on screen: only a read after a saved tick takes the message
   *  away (`saved`). */
  async function reread(saved: boolean): Promise<void> {
    const read = beginRead();
    try {
      if (!(await landList(read, await api.groceryState()))) return;
      if (saved) setNotice(null);
    } catch (error) {
      if (!mounted.current || read.n !== reads.current) return;
      if (isRefusal(error)) setState(null);
      if (saved) setNotice(`The change succeeded, but the grocery list could not refresh. ${errorMessage(error)}`);
    } finally {
      if (mounted.current) setLoaded(true);
    }
  }

  async function checkOff(id: string, at?: TapPoint): Promise<void> {
    await guard.run({
      key: `grocery:done:${id}`,
      type: 'grocery',
      at,
      ahead: {
        paint: () => setTicked((held) => new Set(held).add(id)),
        unpaint: () => setTicked((held) => { const next = new Set(held); next.delete(id); return next; }),
      },
      write: async () => { const done = await api.checkOffGroceryItem(id); saveLanded(saves); return done; },
      // Told after the key is free: say so in plain words, and read the list again in case the save landed.
      failed: (message) => {
        if (!mounted.current) return;
        setNotice(message);
        void reread(false);
      },
      // Saved: the list is read again while the box still saves and still shows checked, so it is never free on a row
      // the screen still draws from before the save. The read hands the paint over (reread drops a tick whose row went).
      landed: () => reread(true),
    });
  }

  async function load(): Promise<boolean> {
    setLoaded(false);
    setNotice(null);
    const read = beginRead();
    try {
      await landList(read, await api.groceryState());
      return true;
    } catch (error) {
      if (read.n !== reads.current) return false;
      if (isRefusal(error)) setState(null);     // a refused list comes down; any other failure keeps it (ISC-94, ISC-36)
      setNotice(errorMessage(error));
      return false;
    } finally {
      setLoaded(true);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function run(key: string, action: () => Promise<unknown>): Promise<boolean> {
    if (pending !== null) return false;
    setPending(key);
    setNotice(null);
    try {
      await action();
      saveLanded(saves);
    } catch (error) {
      setNotice(errorMessage(error));
      setPending(null);
      setLoaded(true);
      return false;
    }

    const read = beginRead();
    try {                  // the list stays on screen; every checkbox stays disabled until the refresh settles
      const next = await api.groceryState();
      // Only a list that lands takes the words down: a refresh a newer read overtook (a tick's, after its failure) leaves
      // that tick's words where they are (fix10).
      if (await landList(read, next)) setNotice(null);
    } catch (error) {
      if (read.n === reads.current) {
        if (isRefusal(error)) setState(null);
        setNotice(
          `The change succeeded, but the grocery list could not refresh. ${errorMessage(error)}`,
        );
      }
    } finally {
      setPending(null);
      setLoaded(true);
    }
    return true;
  }

  useEffect(() => {
    if (notice !== PRINT_SENT) return undefined;
    const id = window.setTimeout(() => setNotice((now) => (now === PRINT_SENT ? null : now)), PRINT_SENT_MS);
    return () => window.clearTimeout(id);
  }, [notice]);

  /** Printing changes nothing on the list, so it is no save and nothing is read again. */
  async function print(): Promise<void> {
    if (printing) return;
    setPrinting(true);
    setNotice(null);
    try {
      await api.printGroceries();
      if (mounted.current) setNotice(PRINT_SENT);
    } catch (error) {
      if (mounted.current) setNotice(errorMessage(error));
    } finally {
      if (mounted.current) setPrinting(false);
    }
  }

  if (!state) {
    return (
      <GroceryUnavailable
        loaded={loaded}
        notice={notice}
        onRetry={() => void load()}
      />
    );
  }

  return (
    <GroceryView
      state={state}
      pending={pending}
      notice={notice}
      onPrint={() => void print()}
      printing={printing}
      ticked={ticked}
      saving={(id) => guard.saving(`grocery:done:${id}`)}
      onAddItem={(name, qtyNote) => run('add-item', () => api.addGroceryItem(name, qtyNote))}
      onDoneItem={(id, at) => checkOff(id, at)}
    />
  );
}
