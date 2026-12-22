/**
 * The parents' wall settings, Burrow Koin: the shop's prizes, pictures and prices (run ISA wall-kit, ISC-81):
 * lane G's file, one section of /wall-settings (WallSettings.tsx). A parent
 * signed in on a phone sets it here; nothing in it is reachable from the wall.
 *
 * Approved mockup beats-9-parents.html, screens 5 and 6: the price list the
 * girls see at the wall, each thing with its picture, name and price; tap one to
 * change it, or add one. A picture is chosen from the painted set by its word;
 * its box draws the kit's `shop/<key>` (KitPicture, the file the wall draws too),
 * and stays empty when the kit holds no such picture. Nothing is preset. Taking a thing out keeps it, because a request names it.
 */
import { byKids } from '../../../words.ts';
import { useRef, useState } from 'react';
import type { WallSettingsSectionProps } from '../sections.ts';
import { SHOP_PICTURES, shopPictureKey } from '../../../../../shared/koin-shop.ts';
import { KitPicture } from '../../../wall/kit/KitPicture.tsx';
import { KIT, type KitLists } from '../../../wall/kit/kit.ts';
import { KoinHead, KoinWaiting, useKoinFamily } from './KoinParts.tsx';
import { priceCheck, sendFailureWords, sendItem, sendNewItem, sendTakeOut, type KoinItem } from './koin-client.ts';

export const READY: boolean = true;

/** A thing being written: `id` null for a new one; the price as typed. */
export type ShopDraft = { id: string | null; name: string; picture: string; price: string };
export type ShopActions = { onOpen: (draft: ShopDraft) => void; onDraft: (draft: ShopDraft) => void; onSave: () => void; onTakeOut: () => void; onClose: () => void };

const pictureWords = (key: string) => SHOP_PICTURES.find((p) => p.key === key)?.words ?? key;

/** A picture's box on the phone, in CSS px (koin-settings.css). */
const PICTURE_PX = 64;

export function ShopView({ shop, draft, saving, message, actions, kit = KIT }: { shop: KoinItem[]; draft: ShopDraft | null; saving: boolean; message: string; actions: ShopActions; kit?: KitLists }) {
  if (draft) {
    const price = priceCheck(draft.price), named = draft.name.trim().length > 0 && draft.name.trim().length <= 60, pictured = SHOP_PICTURES.some((p) => p.key === draft.picture);
    const set = (change: Partial<ShopDraft>) => actions.onDraft({ ...draft, ...change });
    return (
      <section className="card koin-card" aria-label={draft.id ? `Change ${draft.name}` : 'A new thing for the shop'}>
        <label className="tasks-field">Name
          <input type="text" maxLength={60} value={draft.name} disabled={saving} onChange={(e) => { const name = e.currentTarget.value; set({ name }); }} />
        </label>
        <p className="koin-label">Picture <span>Chosen: {pictured ? pictureWords(draft.picture) : 'none yet'}</span></p>
        <div className="koin-pictures" role="group" aria-label="Choose a picture">
          {SHOP_PICTURES.map((p) => (
            <button type="button" key={p.key} className="btn btn-quiet koin-picture" aria-pressed={draft.picture === p.key} disabled={saving} onClick={() => set({ picture: p.key })}>
              <span className="koin-picture-box" data-picture={p.key} aria-hidden="true"><KitPicture place="shop" name={p.key} on="card" size={PICTURE_PX} kit={kit} /></span><span>{p.words}</span>
            </button>
          ))}
        </div>
        <label className="tasks-field">Price in Koin
          <input type="number" inputMode="numeric" min={1} max={10000} step={1} value={draft.price} disabled={saving} onChange={(e) => { const raw = e.currentTarget.value; set({ price: raw }); }} />
        </label>
        {!price.ok && draft.price !== '' ? <p className="koin-why">{price.why}</p> : null}
        <button type="button" className="btn koin-send" disabled={saving || !price.ok || !named || !pictured} onClick={actions.onSave}>{draft.id ? 'Save' : 'Put it in the shop'}</button>
        {draft.id ? <button type="button" className="btn btn-quiet koin-send" disabled={saving} onClick={actions.onTakeOut}>Take it out of the shop</button> : null}
        <button type="button" className="btn btn-quiet" disabled={saving} onClick={actions.onClose}>Back to the price list</button>
        {message ? <p className="koin-message" role="status">{message}</p> : null}
      </section>
    );
  }
  return (
    <>
      <section className="card koin-card" aria-label="The price list">
        {shop.length ? shop.map((item) => (
          <button type="button" key={item.id} className="btn btn-quiet koin-shoprow" onClick={() => actions.onOpen({ id: item.id, name: item.name, picture: item.picture, price: String(item.price) })}>
            <span className="koin-picture-box" data-picture={shopPictureKey(item.picture)} aria-hidden="true"><KitPicture place="shop" name={shopPictureKey(item.picture)} on="card" size={PICTURE_PX} kit={kit} /></span><b>{item.name}</b><span className="koin-shoprow-price">{item.price} Koin</span><span className="koin-shoprow-go">Change</span>
          </button>
        )) : <p className="koin-empty">{byKids('The shop is empty. Add the first thing the kids can ask for.', 'The shop is empty. Add the first reward.')}</p>}
        <button type="button" className="btn koin-send" onClick={() => actions.onOpen({ id: null, name: '', picture: '', price: '' })}>Add a thing</button>
      </section>
      {message ? <p className="koin-message" role="status">{message}</p> : null}
    </>
  );
}

export function ShopSection({ go }: WallSettingsSectionProps) {
  const { family, problem, reload } = useKoinFamily();
  const [draft, setDraft] = useState<ShopDraft | null>(null), [saving, setSaving] = useState(false), [message, setMessage] = useState('');
  const sending = useRef(false);
  const run = async (work: () => Promise<unknown>, done: string, retry: string, refreshOnAmbiguous = false) => {
    if (sending.current) return;
    sending.current = true;
    setSaving(true); setMessage('');
    try { await work(); await reload(); setDraft(null); setMessage(done); }
    catch (error) {
      setMessage(sendFailureWords(error, retry));
      const status = (error as { status?: unknown } | null)?.status;
      const definiteNo = typeof status === 'number' && status >= 400 && status < 500;
      if (refreshOnAmbiguous && !definiteNo) await reload();
    }
    finally { sending.current = false; setSaving(false); }
  };
  const actions: ShopActions = {
    onOpen: (next) => { setDraft(next); setMessage(''); },
    onDraft: setDraft,
    onClose: () => { if (sending.current) return; setDraft(null); setMessage(''); void reload(); },
    onSave: () => {
      if (!draft) return;
      const price = priceCheck(draft.price);
      if (!price.ok) return;
      const fields = { name: draft.name.trim(), picture: draft.picture, price: price.price };
      void run(() => (draft.id ? sendItem(draft.id, fields) : sendNewItem(fields)), `${fields.name} is in the shop at ${fields.price} Koin. The wall shows it now.`,
        draft.id ? 'Tap Save again: it sets the same name, picture and price.' : 'Look at the price list first: if it is there, it was saved.', !draft.id);
    },
    onTakeOut: () => { if (draft?.id) void run(() => sendTakeOut(draft.id!), `${draft.name} is out of the shop.`, 'Tap it again: taking it out twice is the same.'); },
  };
  return (
    <section className="koin-page" aria-label="The shop">
      <KoinHead title="The shop" sub={family ? `${family.shop.length} ${family.shop.length === 1 ? 'thing' : 'things'} to ${byKids('ask for', 'redeem')}` : byKids('the price list the kids see', 'the rewards and what they cost')} go={go} />
      {family ? <ShopView shop={family.shop} draft={draft} saving={saving} message={message} actions={actions} /> : <KoinWaiting problem={problem} message={message} opening="Opening the shop…" />}
    </section>
  );
}
