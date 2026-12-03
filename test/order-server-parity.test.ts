import { expect, test } from 'bun:test';
import { openDb } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import { seedUsers } from '../server/seed.ts';
import { prefsFor } from '../server/modules/scriptorium/prefs.ts';
import { planVerses } from '../server/modules/scriptorium/verse-queue.ts';
import { collectExport } from '../server/export.ts';
import { DAY_ONE, ordinaryFixture } from './fixtures/order-server.ts';
import base from './fixtures/order-server-base.json';

// Intentionally passes on feature/recitation: these are the bytes and queue
// captured there before implementation, protecting the unchanged default.
test('ordinary decks retain the captured base queue and byte-identical deck export', () => {
  const db = openDb(':memory:', allMigrations());
  try {
    seedUsers(db);
    const s = ordinaryFixture(db);
    expect(planVerses(db, s.me, DAY_ONE, prefsFor(db, s.me), undefined, 200)).toEqual(base.plan);
    expect(collectExport(db).find(file => file.path === 'scriptorium/order-server-rehearsal-fixture.md')!.content)
      .toBe(base.ordinaryExport);
  } finally {
    db.close();
  }
});
