import { defaultDbPath, openDb, type DB } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import { ankiMark } from '../server/modules/scriptorium/anki-state.ts';
import {
  fitParameters,
  type FitResult,
} from '../server/modules/scriptorium/optimize.ts';

type Arguments = {
  userId: string | null;
  dryRun: boolean;
};

type Person = {
  id: string;
  name: string;
};

type DisplayRow = {
  person: string;
  reviews: string;
  items: string;
  stock: string;
  fitted: string;
  adopted: string;
  why: string;
};

function parseArguments(args: string[]): Arguments {
  let userId: string | null = null;
  let dryRun = false;

  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (argument === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (argument === '--user') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('--user needs a person id');
      }
      userId = value;
      index++;
      continue;
    }
    throw new Error(`unknown argument: ${argument}`);
  }

  return { userId, dryRun };
}

function peopleWithHistory(db: DB, userId: string | null): Person[] {
  if (userId) {
    return db
      .query<Person, [string]>(
        `SELECT u.id, u.name
         FROM users u
         WHERE u.id = ?
           AND EXISTS (
             SELECT 1 FROM reviews r
             WHERE r.user_id = u.id AND r.undone_at IS NULL
           )
         ORDER BY u.sort, u.name`,
      )
      .all(userId);
  }

  return db
    .query<Person, []>(
      `SELECT u.id, u.name
       FROM users u
       WHERE EXISTS (
         SELECT 1 FROM reviews r
         WHERE r.user_id = u.id AND r.undone_at IS NULL
       )
       ORDER BY u.sort, u.name`,
    )
    .all();
}

function loss(value: number | null): string {
  return value === null ? '—' : value.toFixed(5);
}

function displayRow(person: Person, result: FitResult): DisplayRow {
  return {
    person: person.name,
    reviews: String(result.reviewCount),
    items: String(result.itemCount),
    stock: loss(result.logLossStock),
    fitted: loss(result.logLoss),
    adopted: result.adopted ? 'yes' : 'no',
    why: result.reason,
  };
}

function printTable(rows: DisplayRow[]): void {
  const headings: DisplayRow = {
    person: 'person',
    reviews: 'reviews',
    items: 'items',
    stock: 'stock loss',
    fitted: 'fitted loss',
    adopted: 'adopted',
    why: 'why',
  };
  const keys: (keyof DisplayRow)[] = [
    'person',
    'reviews',
    'items',
    'stock',
    'fitted',
    'adopted',
    'why',
  ];
  const widths = Object.fromEntries(
    keys.map((key) => [
      key,
      Math.max(headings[key].length, ...rows.map((row) => row[key].length)),
    ]),
  ) as Record<keyof DisplayRow, number>;
  const line = (row: DisplayRow): string =>
    keys.map((key) => row[key].padEnd(widths[key])).join('  ');

  console.log(line(headings));
  console.log(keys.map((key) => '-'.repeat(widths[key])).join('  '));
  for (const row of rows) console.log(line(row));
}

async function main(): Promise<void> {
  const args = parseArguments(Bun.argv.slice(2));
  const db = openDb(defaultDbPath(), allMigrations());

  try {
    const people = peopleWithHistory(db, args.userId);
    if (people.length === 0) {
      console.log('No review history yet.');
      return;
    }

    const rows: DisplayRow[] = [];
    for (const person of people) {
      const mark = ankiMark(db, person.id);
      if (mark !== 'off') {
        rows.push({ person: person.name, reviews: '—', items: '—', stock: '—', fitted: '—', adopted: 'no', why: `Skipped: verses are in Anki (${mark}).` });
        continue;
      }
      const result = await fitParameters(db, person.id, { dryRun: args.dryRun });
      rows.push(displayRow(person, result));
    }
    printTable(rows);
  } finally {
    db.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Optimisation failed: ${message}`);
  process.exitCode = 1;
});
