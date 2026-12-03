/**
 * A child's Burrow Koin under her ring on the home board (run ISA
 * wall-kit F9, ISC-79, ISC-80, ISC-88, ISC-137): lane G's
 * file, inside her koin place (home/places.ts, WALL_PLACES.koin, 160 by 52):
 * the Burrow Koin mark and the number; "owes N" in words when she is below zero,
 * never hidden or rounded; and when she earns, coins falling by motion and
 * "+N Koin" in words over her ring while the coins fall 60 px and rest on her balance (the approved
 * mockup, beats-1-home ?state=earn; the lead's calls of 2026-11-22 15:41 and 18:36).
 *
 * The board lists the girls in family order and this badge never reorders them.
 * The coin is the kit's painted `koin` (KitPicture), `koin-small` for the 22 px
 * coins that fall; a kit without it leaves each box empty, never a glyph.
 */
import { useEffect, useState } from 'react';
import type { TasksKoinBoard } from '../../api.ts';
import { KitPicture } from '../kit/KitPicture.tsx';
import { KIT, type KitLists } from '../kit/kit.ts';
import { koinArrival, koinSaid } from './koin-wall.ts';
import './koin-wall.css';

export const READY: boolean = true;

export type KoinBadgeProps = { koin: TasksKoinBoard | null | undefined; name: string };

/** How long the coins and "+N" take to arrive (the mockup's 2.6 s). */
export const KOIN_ARRIVAL_MS = 2600;

/** The newest earn this page has seen for each girl, by name: an earn newer than it arrives. Outlives a remount of the board. */
const seen = new Map<string, number>();

/** The mark's and a falling coin's size in CSS px (koin-wall.css): the falling coins are the kit's small one, at the mockup's 46 px. */
const MARK_PX = 38, DROP_PX = 46;

/** The badge as drawn: pure, so a test renders every state. `arriving` is the earn arriving now, if any; `kit` is a test's own lists. */
export function KoinBadgeView({ koin, name, arriving = null, kit = KIT }: KoinBadgeProps & { arriving?: { seq: number; amount: number } | null; kit?: KitLists }) {
  if (!koin) return null;
  const owes = koin.balance < 0;
  const drop = <span className="wall-koin-drop" data-picture="koin-small"><KitPicture place="root" name="koin-small" on="card" size={DROP_PX} kit={kit} /></span>;
  return (
    <span className="wall-koin" data-owes={owes ? 'true' : undefined} role="img" aria-label={`${koinSaid(name, koin.balance)}${arriving ? `, ${arriving.amount} just earned` : ''}`}>
      {owes
        ? <span className="wall-koin-owes"><small>owes</small><b>{-koin.balance}</b></span>
        : <><span className="wall-koin-mark" data-picture="koin" aria-hidden="true"><KitPicture place="root" name="koin" on="card" size={MARK_PX} kit={kit} /></span><b>{koin.balance}</b></>}
      {arriving ? (
        <span className="wall-koin-arrive" key={arriving.seq} aria-hidden="true">
          {drop}{drop}{drop}
          <span className="wall-koin-plus">+{arriving.amount}<small>Koin</small></span>
        </span>
      ) : null}
    </span>
  );
}

/** The badge on the board: draws `KoinBadgeView`, and the coins arriving once for each new earn this page sees. */
export function KoinBadge({ koin, name }: KoinBadgeProps) {
  const [arriving, setArriving] = useState<{ seq: number; amount: number } | null>(null);
  const newest = koin?.newest?.seq;
  // A newer earn than this page has seen for her arrives; the first sight of her only remembers.
  useEffect(() => {
    const arrival = koinArrival(seen.get(name), koin);
    if (newest !== undefined) seen.set(name, Math.max(newest, seen.get(name) ?? newest));
    else if (!seen.has(name)) seen.set(name, 0);
    if (arrival) setArriving(arrival);
  }, [name, newest]);
  // Each arrival is drawn once, for its own length, whatever the board reads meanwhile.
  useEffect(() => {
    if (!arriving) return;
    const done = window.setTimeout(() => setArriving(null), KOIN_ARRIVAL_MS);
    return () => window.clearTimeout(done);
  }, [arriving?.seq]);
  return <KoinBadgeView koin={koin} name={name} arriving={arriving} />;
}
