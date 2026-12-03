// The restore drill compares every Burrow Koin row's content (run ISA
// wall-kit F9: ISC-86, ISC-151). The drill is an independent
// reader of both databases, not the Tasks module's own export or restore, so a
// restore that changed a row's content is named by it.
//
// This file needs the drill to carry the three Koin tables (server/restore-drill.ts,
// a keeper's file): both tests fail until then, since neither can pass on lines the
// drill does not yet write.
import { afterEach, expect, test } from 'bun:test';
import { cleanupTasks, house } from './fixtures/tasks.ts';
import { koinLedger } from './fixtures/koin.ts';
import { exportTasks, restoreTasks } from '../server/modules/tasks/restore.ts';
import { KOIN_EXPORT_PATH } from '../server/modules/tasks/koin-restore.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { contentDifferences } from '../server/restore-drill.ts';
import { seedContent } from '../server/seed.ts';
import type { DB } from '../server/db.ts';
import type { ExportFile } from '../server/module.ts';

afterEach(cleanupTasks);

const restored = (files: ExportFile[]): DB => { const db = house().app.db; restoreTasks(db, files, peopleInDb(db), new TextNormalization()); return db; };
const koinLines = (lines: string[]) => lines.filter((line) => line.startsWith('tasks_koin'));
/** The full ledger, in a house that also has the decks and notes the drill's comparison insists on reading. */
const ledger = async () => { const built = await koinLedger(); seedContent(built.h.db); return built; };

/** The export with one value changed in each Koin table: a give's amount and reason, a girl's switch, an item's price. */
const edited = (files: ExportFile[]): ExportFile[] => files.map((f) => {
  if (f.path !== KOIN_EXPORT_PATH) return f;
  const data = JSON.parse(f.content!);
  const gift = data.ledger.find((r: any) => r.kind === 'give');
  gift.amount = 5; gift.reason = 'A different made-up reason';
  data.people.find((p: any) => p.earns === 1).earns = 0;
  data.items[0].price = 4;
  return { ...f, content: JSON.stringify(data) };
});

test('a faithful restore of a full ledger shows no Koin difference, read by a drill that reads all three Koin tables', async () => {
  const { h } = await ledger();
  // An empty list says nothing unless the drill reads the Koin tables at all (the Koin review's
  // finding 3: this case once passed while filtering for lines that could not exist). So first the
  // same drill must name a changed value in each of the three tables.
  const changed = koinLines(contentDifferences(h.db, restored(edited(exportTasks(h.db)))));
  for (const table of ['tasks_koin', 'tasks_koin_people', 'tasks_koin_items'])
    expect(changed.some((line) => line.startsWith(`${table} `)), `the drill reads ${table}`).toBe(true);
  expect(koinLines(contentDifferences(h.db, restored(exportTasks(h.db))))).toEqual([]);
});

test('a restore that changed a row\'s amount and reason, a girl\'s switch or an item\'s price is named by the drill', async () => {
  const { h } = await ledger();
  const lines = koinLines(contentDifferences(h.db, restored(edited(exportTasks(h.db)))));
  expect(lines.some((line) => line.startsWith('tasks_koin ') && line.includes(': amount '))).toBe(true);
  expect(lines.some((line) => line.startsWith('tasks_koin ') && line.includes(': reason '))).toBe(true);
  expect(lines.some((line) => line.startsWith('tasks_koin_people ') && line.includes(': earns '))).toBe(true);
  expect(lines.some((line) => line.startsWith('tasks_koin_items ') && line.includes(': price '))).toBe(true);
});
