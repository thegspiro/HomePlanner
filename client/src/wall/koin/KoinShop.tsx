/**
 * The shop: a child's Burrow Koin shop behind her PIN at the wall (run ISA
 * wall-kit F9, release G4: ISC-82, ISC-83, ISC-84, ISC-122,
 * ISC-126; the approved mockup beats-7-koin-shop, its shop, waiting, yes and
 * not-this-time states). Lane G's file.
 *
 * Her purse and what waits for Mom or Dad (up to three), then two rows of four
 * things with their prices and, in words, whether she can get each or how many
 * more she needs. "Ask for it" holds the Koin at once; the answer comes on a
 * parent's phone, and the wall shows it as a sheet the next time she opens her
 * shop, and in her list of answers. Nothing here says yes, sets a price or gives
 * Koin. Each picture is the kit's, drawn by KitPicture in its fixed box: the
 * coin, and a prize's `shop/<key>` (the kit's `shop/any` for a key it does not
 * hold); a kit without it leaves the box empty, never a glyph.
 */
import { byKids, kidsOff } from '../../words.ts';
import { useEffect, useRef, useState } from 'react';
import type { TaskTransport } from '../../tasks-client.ts';
import { KitPicture } from '../kit/KitPicture.tsx';
import { KIT, type KitLists } from '../kit/kit.ts';
import { answerWords, askWords, itemWords, markAnswerShown, randomKoinKey, SHOP_PAGE, shownAnswers, storyTime, unseenAnswer, type AskAnswer, type WallShop } from './koin-wall.ts';
import { shopPictureKey } from '../../../../shared/koin-shop.ts';
import './koin-wall.css';

type Answered = WallShop['answered'][number];

/** The purse's coin, a prize's picture and the coin by its price, in CSS px (koin-wall.css). */
const PURSE_PX = 120, PRIZE_PX = 104, PRICE_PX = 40;

/** The page as drawn: pure, so a test renders every state. */
export function KoinShopView({ shop, page, line, sheet, asking, canAsk, onAsk, onPage, onSheet, kit = KIT }: {
  shop: WallShop; page: number; line: string; sheet: Answered | null; asking: string | null;
  /** False for a parent's PIN opening her list: only her own PIN asks. */
  canAsk: boolean;
  onAsk: (id: string) => void; onPage: (page: number) => void; onSheet: () => void;
  /** The kit's lists: KIT on the wall, a test's own lists in a test. */
  kit?: KitLists;
}) {
  const pages = Math.max(1, Math.ceil(shop.items.length / SHOP_PAGE)), shown = Math.min(page, pages - 1);
  const owes = shop.balance < 0, held = shop.waiting.reduce((sum, w) => sum + w.price, 0);
  const said = sheet ? answerWords(sheet) : null;
  return (
    <div className="koin-story koin-shop">
      <section className="card" aria-label="My purse">
        <h2 className="label">My purse <em>only mine</em></h2>
        <div className="koin-purse-head">
          <span className="koin-purse-coin" data-picture="koin" aria-hidden="true"><KitPicture place="root" name="koin" on="card" size={PURSE_PX} kit={kit} /></span>
          <div>{owes ? <><span>You owe</span><b>{-shop.balance}</b><span>Koin</span></> : <><b>{shop.balance}</b><span>Koin to spend</span></>}</div>
        </div>
        {held ? <p className="koin-held">{held} set aside{byKids(', waiting', '')}</p> : null}
        <h3 className="label koin-waiting-label">{byKids('Waiting', 'To finish')} <em>up to {shop.most_waiting} at once</em></h3>
        {shop.waiting.length ? (
          <ul className="koin-rows">
            {shop.waiting.map((w) => <li key={w.seq} className="koin-wait"><b>{w.item_name}</b><span>{byKids('Waiting for Mom or Dad · asked at', 'Set aside at')} {storyTime(w.at)}</span></li>)}
          </ul>
        ) : <p className="koin-quiet">{byKids('Nothing waiting. Tap Ask for it on anything that says You can get this.', 'Nothing set aside. Tap Set it aside on anything that says You can get this.')}</p>}
        {shop.answered.length ? (
          <ul className="koin-rows koin-answered" aria-label="Answered">
            {shop.answered.slice(0, 2).map((a) => <li key={a.seq}><b>{a.item_name}</b><span>{answerWords(a).title}</span></li>)}
          </ul>
        ) : null}
        <p className="koin-quiet koin-foot">{byKids('Mom or Dad answer on their phone. If they say no, your Koin come back to you.', 'Open Tasks on your phone, then My Koin, and tap Finish. You can put it back there too.')}</p>
      </section>
      <section className="card" aria-label="The shop">
        <h2 className="label">The shop <em>{byKids('stocked by Mom and Dad', 'stocked by the house')}</em></h2>
        {line ? <p className="koin-line" role="status">{line}</p> : null}
        {shop.items.length ? (
          <ul className="koin-items">
            {shop.items.slice(shown * SHOP_PAGE, (shown + 1) * SHOP_PAGE).map((item) => (
              <li key={item.id} className="koin-item" data-asked={item.asked ? 'true' : undefined}>
                <span className="koin-item-pic" data-picture={shopPictureKey(item.picture)} aria-hidden="true"><KitPicture place="shop" name={shopPictureKey(item.picture)} on="card" size={PRIZE_PX} kit={kit} /></span>
                <b>{item.name}</b>
                <span className="koin-item-price"><span className="tasks-pays-mark" data-picture="koin" aria-hidden="true"><KitPicture place="root" name="koin" on="card" size={PRICE_PX} kit={kit} /></span>{item.price}</span>
                <span className="koin-item-words">{itemWords(item, shop)}</span>
                {item.asked
                  ? <span className="koin-item-state">{byKids('Waiting for Mom or Dad', 'Finish on your phone')}</span>
                  : canAsk && item.can
                    ? <button type="button" className="btn koin-ask" disabled={asking !== null} data-saving={asking === item.id ? '' : undefined} onClick={() => onAsk(item.id)}>{byKids('Ask for it', 'Set it aside')}</button>
                    : null}
              </li>
            ))}
          </ul>
        ) : <p className="koin-quiet">{byKids('The shop is empty for now. Mom and Dad fill it on their phones.', 'The shop is empty for now. A Keeper fills it on a phone.')}</p>}
        {!canAsk ? <p className="koin-quiet">{byKids('Ask with your own PIN.', 'Open your own list to set something aside.')}</p> : null}
        {pages > 1 ? (
          <nav className="koin-pages" aria-label="Pages of the shop">
            <button type="button" className="btn btn-quiet" disabled={shown === 0} onClick={() => onPage(shown - 1)}>Back a page</button>
            <span>Page {shown + 1} of {pages}</span>
            <button type="button" className="btn btn-quiet" disabled={shown >= pages - 1} onClick={() => onPage(shown + 1)}>More things</button>
          </nav>
        ) : null}
      </section>
      {said && sheet ? (
        <div className="koin-sheet" role="dialog" aria-modal="true" aria-label={said.title} data-outcome={sheet.outcome}>
          <div className="card">
            <p className="koin-sheet-word">{sheet.outcome === 'yes' ? 'Yes' : `${sheet.price} back`}</p>
            <h2 className="page-title">{said.title}</h2>
            <p>{said.line}</p>
            <p className="koin-quiet">{owes ? `You owe ${-shop.balance}.` : `You have ${shop.balance} to spend.`}{sheet.outcome === 'no' ? ' You can ask again another day.' : ''}</p>
            <button type="button" className="btn koin-ask" onClick={onSheet}>{sheet.outcome === 'yes' ? 'Hooray' : 'OK'}</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The shop, read and asked through her wall session. `parent`: a parent's PIN opened her list, so nothing is asked. */
export function KoinShopPage({ request, user, parent }: { request: TaskTransport; user: string; parent: boolean }) {
  const [shop, setShop] = useState<WallShop | null>(null), [problem, setProblem] = useState(''), [line, setLine] = useState('');
  const [page, setPage] = useState(0), [asking, setAsking] = useState<string | null>(null), [sheet, setSheet] = useState<Answered | null>(null);
  const live = useRef(true);
  // One key per thing asked for, kept until the house answers, so a retry never asks twice.
  const keys = useRef(new Map<string, string>());
  const show = (next: WallShop) => { setShop(next); setSheet(parent || kidsOff() ? null : unseenAnswer(next.answered, shownAnswers(user))); };
  useEffect(() => {
    live.current = true;
    request<WallShop>('/koin/shop').then((read) => { if (live.current) { show(read); setProblem(''); } })
      .catch((error: unknown) => { if (live.current) setProblem(error instanceof Error ? error.message : 'The shop did not answer.'); });
    return () => { live.current = false; };
  }, [request, user]);
  const ask = async (id: string) => {
    const item = shop?.items.find((i) => i.id === id);
    if (!item || asking) return;
    const key = keys.current.get(id) ?? randomKoinKey('ask');
    keys.current.set(id, key);
    setAsking(id); setLine('');
    try {
      // The price she sees goes with her tap: if a parent changed it meanwhile, nothing is held and the fresh shop comes back.
      const answer = await request<AskAnswer>('/koin/requests', 'POST', { item_id: id, request_key: key, price: item.price, name: item.name });
      keys.current.delete(id);
      if (!live.current) return;
      setShop({ ...answer.shop, own: true });
      setLine(askWords(answer, item.name, answer.shop.most_waiting));
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status;
      if (typeof status === 'number' && status >= 400 && status < 500 && status !== 401) keys.current.delete(id);
      if (live.current) setLine(typeof status === 'number' && status >= 400 && status < 500 && status !== 401 && error instanceof Error
        ? `${error.message}. ${byKids('Nothing was asked.', 'Nothing was set aside.')}`
        : 'The house did not answer clearly, so the wall is not sure ' + byKids('you asked. Tap Ask for it again: it will not ask twice.', 'it was set aside. Tap Set it aside again: it will not do it twice.'));
    } finally {
      if (live.current) setAsking(null);
    }
  };
  if (!shop) return <p role="status" className="tasks-message">{problem || 'Opening the shop…'}</p>;
  return <KoinShopView shop={shop} page={page} line={line} sheet={sheet} asking={asking} canAsk={!parent || shop.own === true}
    onAsk={(id) => void ask(id)} onPage={setPage} onSheet={() => { if (sheet) markAnswerShown(user, sheet.seq); setSheet(unseenAnswer(shop.answered, [...shownAnswers(user), ...(sheet ? [sheet.seq] : [])])); }} />;
}
