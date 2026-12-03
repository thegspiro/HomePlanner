/**
 * The Burrow Koin shop's picture keys, shared by the server (which refuses any
 * other) and the parents' phone page (which offers these). Run ISA
 * wall-kit F9, ISC-81. Lane G's file.
 *
 * The keys are the picture kit's `shop` group, which Alex approved on
 * 2026-11-22: these eleven, and `any`, the kit's fallback (a golden ticket).
 * A parent picks from the eleven; `any` is never offered. Whatever key an item
 * holds, the wall and the phone draw `shopPictureKey(key)`, so an item never
 * shows an empty box or a glyph because of its key. Both draw it through the
 * kit's KitPicture (client/src/wall/kit), from `shop/<key>`.
 */
export const SHOP_PICTURES = [
  { key: 'dice', words: 'Game' },
  { key: 'moon', words: 'Stay up late' },
  { key: 'ice-cream', words: 'Ice cream' },
  { key: 'popcorn', words: 'Movie' },
  { key: 'cupcake', words: 'Treat' },
  { key: 'paint', words: 'Paint' },
  { key: 'pizza', words: 'Pizza' },
  { key: 'fort', words: 'Fort' },
  { key: 'campfire', words: 'Campfire' },
  { key: 'gift', words: 'Surprise' },
  { key: 'kite', words: 'Park' },
] as const;

export type ShopPicture = typeof SHOP_PICTURES[number]['key'];

/** The kit's fallback picture: drawn for a stored key the kit does not hold, never offered as a choice. */
export const SHOP_PICTURE_FALLBACK = 'any';

/** A key a parent may choose: one of the eleven, never the fallback. */
export function isShopPicture(value: unknown): value is ShopPicture {
  return typeof value === 'string' && SHOP_PICTURES.some((p) => p.key === value);
}

/** The picture to draw for an item's stored key: the key itself when the kit holds it, otherwise the fallback. */
export function shopPictureKey(stored: unknown): ShopPicture | typeof SHOP_PICTURE_FALLBACK {
  return isShopPicture(stored) ? stored : SHOP_PICTURE_FALLBACK;
}

/** The most a shop item costs, and the most requests that wait at once (the table holds both too). */
export const SHOP_MOST_PRICE = 10000;
export const SHOP_MOST_WAITING = 3;
