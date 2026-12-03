import { badRequest } from '../../lib/http.ts';

/**
 * The Owlery's ink points (D7): one stroke's points, each a pair of whole
 * numbers from 0 to 1000 across and down its sheet. A letter's drawing and the
 * family's note on the kitchen wall (note.ts) are both written in it, so both
 * read their points through this one check.
 */
export function inkPoints(raw: unknown): [number, number][] {
  if (!Array.isArray(raw) || raw.length === 0) throw badRequest('the drawing is malformed');
  return raw.map((point) => {
    if (
      !Array.isArray(point) ||
      point.length !== 2 ||
      !Number.isInteger(point[0]) ||
      !Number.isInteger(point[1]) ||
      point[0] < 0 ||
      point[0] > 1000 ||
      point[1] < 0 ||
      point[1] > 1000
    ) {
      throw badRequest('drawing points must be whole numbers from 0 to 1000');
    }
    return [point[0], point[1]] as [number, number];
  });
}
