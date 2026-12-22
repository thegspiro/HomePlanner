import { describe, expect, test } from 'bun:test';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { MAP_PLAN } from '../server/modules/map/plan.ts';

const PUBLIC = join(import.meta.dir, '..', 'client/public');

describe('the painted floors', () => {
  // The first exports lost every stroked line, so the house had no walls: a bare
  // sheet of that size encodes to about 9 KB, a drawn one to about 30 KB.
  test('both floors carry their drawn walls, not a bare sheet', () => {
    for (const floor of [1, 2] as const) {
      const { image } = MAP_PLAN.floors[floor];
      expect(statSync(join(PUBLIC, image)).size, image).toBeGreaterThan(15_000);
    }
  });
});
