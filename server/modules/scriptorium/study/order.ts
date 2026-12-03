import type { DB } from '../../../db.ts';
import { badRequest, notFound } from '../../../lib/http.ts';
import { requireSwitched } from './gate.ts';
import { insertAction, listVerses, setVersePosition, type DeckRow, type VerseRow } from './store.ts';

/**
 * Verse order (P7b; ISA F7). The family learns a verse together when everyone meets it
 * on the same days, so a deck's verses have one order, set by a parent, and every person's new cards
 * come verse by verse in it (queue.ts reads `position`, then the pile's place, then the card number).
 *
 * This is Anki's Reposition New Cards done once for the house instead of in each person's own
 * collection (behaviour list AB-53). A move rewrites `scriptorium_verses.position` and nothing else:
 * no card, note or schedule row is touched (ISC-121), so a verse moved to the front supplies the next
 * new cards for every person who still has new cards in it (ISC-70), and the cards she has already
 * met keep their schedules.
 *
 * Parents only, which the route decides (ISC-69). Refuses before the switch marker exists (gate.ts).
 */

export type OrderedVerse = { id: string; reference: string; position: number; status: VerseRow['status']; cards: number };

/** A deck's verses in their order, each with how many cards it has (waiting verses have none yet). */
export function verseOrder(db: DB, deckId: string): OrderedVerse[] {
  const cards = new Map(
    db
      .query<{ verse_id: string; n: number }, [string]>(
        `SELECT n.verse_id, COUNT(c.id) AS n FROM scriptorium_notes n JOIN scriptorium_cards c ON c.note_id = n.id
          WHERE n.deck_id = ? AND n.verse_id IS NOT NULL AND c.empty = 0 GROUP BY n.verse_id`,
      )
      .all(deckId)
      .map((r) => [r.verse_id, r.n]),
  );
  return listVerses(db, deckId).map((v) => ({ id: v.id, reference: v.reference, position: v.position, status: v.status, cards: cards.get(v.id) ?? 0 }));
}

export type Moved = { moved: boolean; from: number; to: number; verses: OrderedVerse[] };

/**
 * Moves one verse to place `to` (0 is the front) in its deck's order. The deck's positions are
 * written 0, 1, 2, ... in the new order; only verses whose position changes are rewritten. A move is
 * one record row (`order`) naming the parent and the mouth it came through.
 */
export function moveVerse(
  db: DB,
  input: { deck: DeckRow; verseId: unknown; to: unknown; parent: string; presser: { byUser: string; byActor: string }; day: string; at: string },
): Moved {
  requireSwitched(db);
  if (input.deck.kind !== 'verses') throw badRequest(`${input.deck.name} has no verses to order`);
  if (typeof input.verseId !== 'string' || !input.verseId) throw badRequest('verse_id is required');
  const verseId = input.verseId;
  const to = input.to;
  return db.transaction((): Moved => {
    const verses = listVerses(db, input.deck.id);
    const from = verses.findIndex((v) => v.id === verseId);
    if (from < 0) throw notFound(`no such verse in ${input.deck.name}`);
    if (typeof to !== 'number' || !Number.isInteger(to) || to < 0 || to >= verses.length) {
      throw badRequest(`to is a place from 0 to ${verses.length - 1}`);
    }
    const order = [...verses];
    const [verse] = order.splice(from, 1);
    order.splice(to, 0, verse!);
    order.forEach((v, place) => {
      if (v.position !== place) setVersePosition(db, v.id, place);
    });
    if (from !== to) {
      insertAction(db, {
        userId: input.parent,
        cardId: null,
        deckId: input.deck.id,
        kind: 'order',
        byUser: input.presser.byUser,
        byActor: input.presser.byActor,
        day: input.day,
        at: input.at,
        detail: { verse: verseId, from, to },
      });
    }
    return { moved: from !== to, from, to, verses: verseOrder(db, input.deck.id) };
  })();
}
