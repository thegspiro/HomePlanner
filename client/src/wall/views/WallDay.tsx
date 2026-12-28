/**
 * THE DAY (ISC-29, ISC-33): today's calendar with its who-is-home line, the
 * Pensieve's photos, Today's Bread, and the house list: groceries, the post,
 * copywork and the Christmas stickers. Each is the Burrow's existing wall
 * section, hosted in a pane that fits it to the screen (ISC-2). The wall's
 * calendar block holds today only, so today is what shows (ISA decision
 * 2026-11-21 15:30; the coming days are pass 2).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type GroceryPanelState, type OwleryPanelBlock } from '../../api.ts';
import { createAnswerOrder } from '../../answer-order.ts';
import { CalendarPanelSection } from '../../screens/CalendarToday.tsx';
import { PensieveWallSection, usePensieveTurn, wallSlides } from '../../screens/PensieveWall.tsx';
import { BreadPanelSection, GroceryPanelSection, QuillPanelRows, runPanelGroceryAdd } from '../../screens/Panel.tsx';
import { ReactionMarks } from '../../screens/LetterReactions.tsx';
import { FlyingOwl, LayeredLetter, postDay } from '../../screens/Owlery.tsx';
import { patFeedWanted, type WallPanel } from '../contract.ts';
import { todayCard, type TodayView } from '../home/today.ts';
import { WallFit } from './WallFit.tsx';

/**
 * The grocery list on the kitchen kiosk: the list and its count, and no text
 * box, because the 27-inch wall has no keyboard. Items reach it from the
 * Grocery screen or by asking Pat, who holds the grocery grant as pat.house.
 * Every other screen that opens /panel gets the old page's add box instead
 * (GroceryPanelSection below in WallDay); the kiosk is told apart by the one
 * fact the contract already carries, `?voice=1` on its address.
 *
 * Until a read has counted the list (THE DAY's own, or the panel's block),
 * it names no count; off the kiosk it is also what shows in that time, so
 * the add box waits for the house to have answered with the list.
 */
export function WallGroceries({ state, needs, problem }: { state: GroceryPanelState | null; needs: number | null; problem: string }) {
  const count = state?.needs ?? needs;
  return (
    <section className="panel-groceries wall-groceries" aria-label="Groceries">
      <p className="label">{count === null ? 'Groceries' : `Groceries · ${count} needed`}</p>
      <div className="stack">
        {state === null && !problem ? (
          <p className="meta">Looking at the grocery list…</p>
        ) : state === null ? null : state.items.length === 0 ? (
          <p className="meta">Nothing is needed right now.</p>
        ) : state.items.map((item) => (
          <div className="row" key={item.id}>
            <span className="grow name">{item.name}</span>
            {item.qty_note ? <span className="meta">{item.qty_note}</span> : null}
          </div>
        ))}
      </div>
      {problem ? <p className="meta" role="alert">{problem}</p> : null}
    </section>
  );
}

/** The post, as the old wall drew it: owls in flight and letters to everyone; sealed letters stay sealed. */
export function WallPost({ post }: { post: OwleryPanelBlock | null | undefined }) {
  if (!post || (post.flights.length === 0 && post.broadcasts.length === 0)) return null;
  return (
    <section className="ow-panel-post" aria-label="Letters">
      <p className="label">Letters</p>
      {post.flights.length > 0 ? (
        <div className="ow-panel-flights">
          {post.flights.map((flight, index) => (
            <div className="ow-panel-flight" key={`${flight.to}-${index}`}>
              <FlyingOwl />
              <span>A letter is on its way to {flight.to}…</span>
            </div>
          ))}
        </div>
      ) : null}
      {post.broadcasts.length > 0 ? (
        <div className="ow-panel-broadcasts">
          {post.broadcasts.map((broadcast, index) => (
            <article className="card ow-bcast ow-panel-broadcast" data-wall-whole="" key={`${broadcast.sender}-${broadcast.day}-${index}`}>
              <div className="ow-bcast-seal">❧ To everyone · from {broadcast.sender} ❧</div>
              {/* The panel's payload carries no voice and the wall plays none (ISC-164, ISC-174), so `voice: null`
                  is what the wall truly holds. A letter must have words, a drawing or a voice (owlery_letters'
                  CHECK), so one with neither words nor a drawing is a voice letter, and the wall says so. */}
              <LayeredLetter letter={{ ...broadcast, voice: null }} from={broadcast.sender} className="ow-bcast-letter" />
              {broadcast.body_text === null && broadcast.ink === null ? <p className="ow-panel-voice">A voice letter: listen to it in the Owlery.</p> : null}
              <div className="ow-postmark">By {broadcast.carried_by} · {postDay(broadcast.day)}</div>
              <ReactionMarks reactions={broadcast.reactions} />
            </article>
          ))}
        </div>
      ) : null}
      <p className="ow-panel-quiet">Only letters to everyone show here. The rest are private.</p>
    </section>
  );
}

/** True on the kitchen kiosk, whose address carries `?voice=1`; false on any other screen, and with no window. */
function onKitchenKiosk(): boolean {
  return typeof window !== 'undefined' && patFeedWanted(window.location.search);
}

export type WallGroceryListDeps = {
  read: () => Promise<GroceryPanelState>;
  add: (name: string) => Promise<unknown>;
  show: (state: GroceryPanelState) => void;
  /** The pane's problem line, from what it says now; '' clears it. */
  problem: (update: (current: string) => string) => void;
  clear: () => void;
  focus: () => void;
};

/**
 * THE DAY's grocery list: the minute's read and the add's own read after it,
 * through the old wall page's add (runPanelGroceryAdd), in one answer order
 * (answer-order.ts). A read's answer, good or failed, is shown only when it
 * was asked after what is on screen, and then it is what is on screen: an
 * older list never clears a newer failure's warning, and an older failure
 * never writes over a newer list. When an add succeeds, every read already
 * out may hold the list from before it, so none of them is shown. A good read
 * shown is the newest word on the list, whichever path asked for it, so it
 * clears the problem line too.
 */
export function createWallGroceryList(deps: WallGroceryListDeps) {
  const order = createAnswerOrder();
  const showRead = (asked: number, next: GroceryPanelState) => {
    if (!order.show(asked)) return;
    deps.show(next);
    deps.problem(() => '');
  };
  return {
    async poll(): Promise<void> {
      const asked = order.ask();
      try {
        showRead(asked, await deps.read());
      } catch {
        if (order.show(asked)) deps.problem((current) => current || 'The grocery list lost the house.');
      }
    },
    async add(name: string): Promise<void> {
      let asked = 0;
      deps.problem(() => '');
      await runPanelGroceryAdd(name, {
        add: async (item) => {
          await deps.add(item);
          order.mark();
        },
        refresh: () => {
          asked = order.ask();
          return deps.read();
        },
        clear: deps.clear,
        focus: deps.focus,
        apply: (next) => { showRead(asked, next); },
        reportRefreshFailure: (message) => { if (order.show(asked)) deps.problem(() => message); },
      });
    },
  };
}

/**
 * The grocery list's own login-free read, every minute while THE DAY is open,
 * and the old wall page's add (its add box shows only off the kiosk): the same
 * login-free add route through runPanelGroceryAdd, one add at a time.
 */
function useWallGroceries() {
  const [state, setState] = useState<GroceryPanelState | null>(null);
  const [problem, setProblem] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const busyRef = useRef(false);
  const live = useRef(true);
  const [list] = useState(() => createWallGroceryList({
    read: api.panelGroceryState,
    add: api.panelAddGroceryItem,
    show: (next) => { if (live.current) setState(next); },
    problem: (update) => { if (live.current) setProblem(update); },
    clear: () => setDraft(''),
    focus: () => inputRef.current?.focus(),
  }));
  useEffect(() => {
    live.current = true;
    void list.poll();
    const timer = window.setInterval(() => void list.poll(), 60_000);
    return () => { live.current = false; window.clearInterval(timer); };
  }, [list]);
  const add = async (name: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await list.add(name);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The grocery list would not answer.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  return { state, problem, draft, setDraft, busy, inputRef, add };
}

/**
 * An empty day over a calendar the wall cannot vouch for (a feed not
 * connected, paused or stale) is never "nothing on": it says what the home
 * board's Today card says for it, in the Today card's words (ISC-90).
 */
function UnsureCalendar({ card }: { card: TodayView }) {
  return (
    <section className="cal-panel" aria-label="The Calendar">
      <p className="label">Today</p>
      <span className="cal-empty cal-empty-ground">{card.empty}</span>
      {card.notices.map((line) => <span key={line} className="cal-sync cal-sync-ground" role="status">{line}</span>)}
    </section>
  );
}

/** What THE DAY's own grocery read holds right now, and its add (useWallGroceries). */
export type WallGroceryRead = ReturnType<typeof useWallGroceries>;

/**
 * THE DAY's house list as the pane's blocks (WallFit fits and pages each child
 * of its own): the groceries, the post, the Quill's assignments and, in the
 * season, the stickers.
 *
 * The groceries are always drawn, from whichever read has them: THE DAY's own
 * grocery read runs whether or not a panel has come, so the section says the
 * list, that it is looking, or that the read failed, and the pane is never
 * blank. The post and the Quill draw only what they hold, and each section
 * says its own "none" (the grocery list's "Nothing is needed right now."), so
 * the pane has no empty line of its own to say before anything was read.
 */
export function houseListBlocks({ panel, groceries, kiosk }: { panel: WallPanel; groceries: WallGroceryRead; kiosk: boolean }): ReactNode[] {
  const blocks = panel.blocks;
  const counted = groceries.state !== null || blocks.grocery !== undefined;
  return [
    kiosk || !counted ? <WallGroceries state={groceries.state} key="grocery" needs={blocks.grocery?.needs ?? null} problem={groceries.problem} />
      : (
        <GroceryPanelSection
          key="grocery"
          className="wall-groceries"
          block={blocks.grocery ?? null}
          state={groceries.state}
          draft={groceries.draft}
          busy={groceries.busy}
          problem={groceries.problem}
          inputRef={groceries.inputRef}
          onDraftChange={groceries.setDraft}
          onSubmit={() => { void groceries.add(groceries.draft); }}
        />
      ),
    <WallPost key="post" post={blocks.owlery} />,
    <QuillPanelRows key="quill" assignments={blocks.copywork?.assignments ?? []} />,
  ];
}

export function WallDay({ panel, onMemories }: { panel: WallPanel; onMemories?: (src: string) => void }) {
  const blocks = panel.blocks;
  const turn = usePensieveTurn(wallSlides(blocks.pensieve).length);
  const groceries = useWallGroceries();
  const [kiosk] = useState(onKitchenKiosk);
  const now = new Date();
  const todays = blocks.calendar ? todayCard(blocks.calendar, now) : null;
  const unsure = todays && blocks.calendar!.events.length === 0 && todays.notices.length > 0 ? todays : null;
  return (
    <div className="wall-day">
      <WallFit className="wall-day-calendar" label="Today's calendar">
        {unsure ? <UnsureCalendar card={unsure} />
          : blocks.calendar ? <CalendarPanelSection block={blocks.calendar} now={now} />
          : <p className="wall-pane-empty">The calendar is not on the wall today.</p>}
      </WallFit>
      <div className="wall-day-middle">
        <WallFit className="wall-day-photos" label="The Pensieve">
          {blocks.pensieve ? <PensieveWallSection block={blocks.pensieve} index={turn} now={now} onOpen={onMemories} />
            // A block for today with no photos says so in its own words; a block the wall does not hold (withheld, not read yet) is not that.
            : <p className="wall-pane-empty">The Pensieve is not on the wall today.</p>}
        </WallFit>
        <WallFit className="wall-day-bread" label="Today's Bread">
          {blocks.devotions ? <BreadPanelSection bread={blocks.devotions} />
            // The house sends null when no plan is on the table; a block the wall does not hold at all (withheld, not read yet) is not that.
            : <p className="wall-pane-empty">{blocks.devotions === null ? 'No reading plan is on the table today.' : "Today's Bread is not on the wall."}</p>}
        </WallFit>
      </div>
      <WallFit className="wall-day-list" label="The house list">
        {houseListBlocks({ panel, groceries, kiosk })}
      </WallFit>
    </div>
  );
}
