/**
 * One's own Koin on a phone, while the house's kids switch is off: what there is to spend, what was
 * set aside at the wall and still has to be finished, and the shop, where one tap redeems. Approved
 * mockup: "Points for adults". The server answers only the person themselves, signed in on a phone
 * (server/modules/tasks/koin-routes.ts); with kids on there is no such page.
 */
import { useEffect, useRef, useState } from 'react';
import { call } from '../api.ts';
import { shopPictureKey } from '../../../shared/koin-shop.ts';
import { KitPicture } from '../wall/kit/KitPicture.tsx';
import { KIT, type KitLists } from '../wall/kit/kit.ts';
import { itemWords, randomKoinKey, storyTime, type AskAnswer, type WallShop, type WallShopItem } from '../wall/koin/koin-wall.ts';
import { sendFailureWords } from './wall-settings/koin/koin-client.ts';
import './wall-settings/koin/koin-settings.css';

export const MY_KOIN_PATH = '/tasks/koin';
export type MyKoin = WallShop & { earns: boolean };
type RedeemState = Exclude<AskAnswer['state'], 'asked'> | 'redeemed';
export type RedeemReply = Omit<AskAnswer, 'state'> & { state: RedeemState };
type OwnReply = { state: 'done' | 'already'; outcome: 'yes' | 'no' | 'released'; shop: WallShop };

const BASE = '/api/m/tasks/koin/mine';
export const readMyKoin = () => call<MyKoin>(BASE);

/** Whether the page has anything for this person: they earn, or they still have Koin or something set aside. */
export const hasKoin = (mine: MyKoin) => mine.earns || mine.balance !== 0 || mine.waiting.length > 0;

/** What a tap on Redeem says back. */
export function redeemWords(reply: RedeemReply, item: string): string {
  switch (reply.state) {
    case 'redeemed': case 'already': return `Redeemed: ${item}. You have ${reply.balance} Koin left.`;
    case 'cannot_afford': return `${item} needs ${reply.more ?? 0} more Koin.`;
    case 'three_waiting': return 'Three things are set aside already. Finish one or put it back first.';
    case 'not_in_shop': return `${item} is not in the shop any more. Nothing was spent.`;
    case 'price_changed': return `The price of ${item} changed to ${reply.price ?? 0} Koin. Nothing was spent. Tap Redeem if you still want it.`;
    case 'name_changed': return `${item} was changed in the shop. Nothing was spent. Look again before you redeem it.`;
  }
}

/** What finishing or putting back says; `already` when it was answered before this tap. */
export function ownWords(reply: Pick<OwnReply, 'state' | 'outcome'>, item: string, price: number): string {
  const was = reply.state === 'already' ? 'already ' : '';
  return reply.outcome === 'yes' ? `${item} is ${was}yours.` : `${item} was ${was}put back. Your ${price} Koin came back.`;
}

export type MyKoinActions = { onRedeem: (item: WallShopItem) => void; onFinish: (seq: number, yes: boolean) => void };

export function MyKoinView({ mine, saving, message, actions, kit = KIT }: { mine: MyKoin; saving: boolean; message: string; actions: MyKoinActions; kit?: KitLists }) {
  return (
    <>
      {message ? <p className="koin-message" role="status">{message}</p> : null}
      <section className="card koin-card" aria-label="What I have">
        <div className="koin-mine-purse">
          <span className="koin-picture-box" aria-hidden="true"><KitPicture place="root" name="koin" on="card" size={64} kit={kit} /></span>
          <p>{mine.balance < 0 ? <>You owe <b>{-mine.balance}</b> Koin</> : <><b>{mine.balance}</b> Koin to spend</>}</p>
        </div>
      </section>
      {mine.waiting.map((held) => (
        <section key={held.seq} className="card koin-card koin-ask-card" aria-label={`${held.item_name}, set aside`} data-koin-held={held.seq}>
          <p className="koin-ask-who">You set this aside on the wall, {storyTime(held.at)}</p>
          <p className="koin-ask-item"><b>{held.item_name}</b><span>{held.price} Koin</span></p>
          <div className="koin-choice">
            <button type="button" className="btn koin-send" disabled={saving} aria-label={`Finish ${held.item_name}`} onClick={() => actions.onFinish(held.seq, true)}>Finish</button>
            <button type="button" className="btn btn-quiet koin-send" disabled={saving} aria-label={`Put back ${held.item_name}`} onClick={() => actions.onFinish(held.seq, false)}>Put back</button>
          </div>
        </section>
      ))}
      <section className="card koin-card koin-mine-shop" aria-label="The shop">
        <h2 className="label">The shop</h2>
        {mine.items.length ? mine.items.map((item) => (
          <div key={item.id} className="koin-mine-row" data-koin-item={item.id}>
            <span className="koin-picture-box" aria-hidden="true"><KitPicture place="shop" name={shopPictureKey(item.picture)} on="card" size={64} kit={kit} /></span>
            <span className="koin-mine-what"><b>{item.name}</b><span className="koin-shoprow-price">{item.price} Koin</span></span>
            {item.can && !item.asked
              ? <button type="button" className="btn koin-send" disabled={saving} aria-label={`Redeem ${item.name} for ${item.price} Koin`} onClick={() => actions.onRedeem(item)}>Redeem</button>
              : <span className="koin-mine-why">{itemWords(item, mine)}</span>}
          </div>
        )) : <p className="koin-empty">The shop is empty. A Keeper adds rewards under The kitchen wall, The shop.</p>}
      </section>
    </>
  );
}

export function MyKoinPage({ go }: { go: (href: string) => void }) {
  const [mine, setMine] = useState<MyKoin | null>(null), [problem, setProblem] = useState(''), [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const live = useRef(true), sending = useRef(false);
  // One key per thing, kept until the house answers, so tapping again after a lost answer never spends twice.
  const keys = useRef(new Map<string, string>());
  useEffect(() => {
    live.current = true;
    readMyKoin().then((read) => { if (live.current) setMine(read); }, (error: unknown) => { if (live.current) setProblem(error instanceof Error ? error.message : 'Your Koin did not open.'); });
    return () => { live.current = false; };
  }, []);
  const send = async (work: () => Promise<{ shop: WallShop; words: string }>, retry: string) => {
    if (sending.current) return;
    sending.current = true;
    setSaving(true); setMessage('');
    try {
      const { shop, words } = await work();
      if (live.current) { setMine((was) => (was ? { ...was, ...shop } : was)); setMessage(words); window.scrollTo(0, 0); }
    } catch (error) {
      if (live.current) { setMessage(sendFailureWords(error, retry)); window.scrollTo(0, 0); }
    } finally {
      sending.current = false;
      if (live.current) setSaving(false);
    }
  };
  const onRedeem = (item: WallShopItem) => void send(async () => {
    const key = keys.current.get(item.id) ?? randomKoinKey('redeem');
    keys.current.set(item.id, key);
    try {
      const reply = await call<RedeemReply>(`${BASE}/redeem`, { method: 'POST', body: JSON.stringify({ item_id: item.id, request_key: key, price: item.price, name: item.name }) });
      keys.current.delete(item.id);
      return { shop: reply.shop, words: redeemWords(reply, item.name) };
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status;
      if (typeof status === 'number' && status >= 400 && status < 500 && status !== 401) keys.current.delete(item.id);
      throw error;
    }
  }, 'Tap Redeem again: it will not spend twice.');
  const onFinish = (seq: number, yes: boolean) => void send(async () => {
    const held = mine!.waiting.find((w) => w.seq === seq)!;
    const reply = await call<OwnReply>(`${BASE}/${seq}/${yes ? 'finish' : 'put-back'}`, { method: 'POST' });
    return { shop: reply.shop, words: ownWords(reply, held.item_name, held.price) };
  }, 'Tap it again: it is only ever done once.');
  return (
    <section className="koin-page" aria-label="My Koin">
      <header className="koin-head">
        <button type="button" className="btn btn-quiet koin-back koin-mine-back" onClick={() => go('/tasks')}>Back</button>
        <div><h1 className="page-title">My Koin</h1><p className="koin-sub">earn it on tasks, spend it here</p></div>
      </header>
      {mine ? <MyKoinView mine={mine} saving={saving} message={message} actions={{ onRedeem, onFinish }} /> : <p role="status">{problem || 'Opening your Koin…'}</p>}
    </section>
  );
}

/** The Tasks page's way in: a button with the balance, for someone who has any Koin or earns them. */
export function MyKoinButton({ go }: { go: (href: string) => void }) {
  const [mine, setMine] = useState<MyKoin | null>(null);
  useEffect(() => {
    let live = true;
    // A failed read only leaves the button out; the page itself says what went wrong.
    readMyKoin().then((read) => { if (live) setMine(read); }, () => undefined);
    return () => { live = false; };
  }, []);
  return mine && hasKoin(mine) ? <button type="button" className="btn btn-quiet" onClick={() => go(MY_KOIN_PATH)}>My Koin · {mine.balance}</button> : null;
}
