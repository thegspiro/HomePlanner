import type { DB } from '../../db.ts';
import { badRequest } from '../../lib/http.ts';

export type OwlCareState = {
  resting: boolean;
  hungry: boolean;
  ruffled: boolean;
};

export type Trinket = {
  key: string;
  label: string;
  glyph: string;
  at: number;
};

export type CareRow = {
  user_id: string;
  fed_at: string | null;
  preened_at: string | null;
  feeds: number;
  preens: number;
};

export type OwlCare = OwlCareState &
  Omit<CareRow, 'user_id'> & {
    flights: number;
    trinkets: ReturnType<typeof trinkets>;
  };

export const TRINKET_LADDER: readonly Trinket[] = [
  { key: 'ribbon', label: 'a ribbon', glyph: '🎀', at: 5 },
  { key: 'feather', label: 'a feather', glyph: '🪶', at: 10 },
  { key: 'bell', label: 'a little bell', glyph: '🔔', at: 25 },
  { key: 'golden-feather', label: 'a golden feather', glyph: '✨', at: 50 },
];

export function owlState({
  lastHomeAt,
  fedAt,
  preenedAt,
}: {
  lastHomeAt: string | null;
  fedAt: string | null;
  preenedAt: string | null;
}): OwlCareState {
  const resting = lastHomeAt === null;
  return {
    resting,
    hungry: !resting && (fedAt === null || fedAt < lastHomeAt),
    ruffled: !resting && (preenedAt === null || preenedAt < lastHomeAt),
  };
}

export function trinkets(flights: number): {
  earned: Trinket[];
  next: { trinket: Trinket; needs: number } | null;
} {
  const earned = TRINKET_LADDER.filter((trinket) => trinket.at <= flights);
  const next = TRINKET_LADDER.find((trinket) => trinket.at > flights);
  return {
    earned,
    next: next ? { trinket: next, needs: next.at - flights } : null,
  };
}

export function careWords(state: OwlCareState, owlName: string): string {
  if (state.resting) return `${owlName} is resting`;
  if (state.hungry && state.ruffled) return `${owlName} came home hungry and ruffled`;
  if (state.hungry) return `${owlName} came home hungry`;
  if (state.ruffled) return `${owlName} is ruffled`;
  return `${owlName} is content`;
}

export function lastFlightHome(db: DB, userId: string, at: Date): string | null {
  return (
    db
      .query<{ last_home_at: string | null }, [string, string]>(
        `SELECT MAX(deliver_at) AS last_home_at
           FROM owlery_letters
          WHERE sender = ? AND deliver_at <= ?`,
      )
      .get(userId, at.toISOString())?.last_home_at ?? null
  );
}

export function flightsFlown(db: DB, userId: string, at: Date): number {
  return db
    .query<{ flights: number }, [string, string]>(
      `SELECT COUNT(*) AS flights
         FROM owlery_letters
        WHERE sender = ? AND deliver_at <= ?`,
    )
    .get(userId, at.toISOString())!.flights;
}

export function careRow(db: DB, userId: string): CareRow | null {
  return (
    db
      .query<CareRow, [string]>(
        `SELECT user_id, fed_at, preened_at, feeds, preens
           FROM owlery_care
          WHERE user_id = ?`,
      )
      .get(userId) ?? null
  );
}

export function careFor(db: DB, userId: string, at = new Date()): OwlCare | null {
  if (!db.query('SELECT 1 FROM owlery_owls WHERE user_id = ?').get(userId)) return null;

  const row = careRow(db, userId);
  const lastHomeAt = lastFlightHome(db, userId, at);
  const flights = flightsFlown(db, userId, at);
  return {
    ...owlState({
      lastHomeAt,
      fedAt: row?.fed_at ?? null,
      preenedAt: row?.preened_at ?? null,
    }),
    fed_at: row?.fed_at ?? null,
    preened_at: row?.preened_at ?? null,
    feeds: row?.feeds ?? 0,
    preens: row?.preens ?? 0,
    flights,
    trinkets: trinkets(flights),
  };
}

function requireOwl(db: DB, userId: string): void {
  if (!db.query('SELECT 1 FROM owlery_owls WHERE user_id = ?').get(userId)) {
    throw badRequest('claim an owl first');
  }
}

export function feedOwl(db: DB, userId: string, at = new Date()): CareRow {
  requireOwl(db, userId);
  db.query(
    `INSERT INTO owlery_care (user_id, fed_at, feeds)
     VALUES (?, ?, 1)
     ON CONFLICT(user_id) DO UPDATE SET
       fed_at = excluded.fed_at,
       feeds = owlery_care.feeds + 1`,
  ).run(userId, at.toISOString());
  return careRow(db, userId)!;
}

export function preenOwl(db: DB, userId: string, at = new Date()): CareRow {
  requireOwl(db, userId);
  db.query(
    `INSERT INTO owlery_care (user_id, preened_at, preens)
     VALUES (?, ?, 1)
     ON CONFLICT(user_id) DO UPDATE SET
       preened_at = excluded.preened_at,
       preens = owlery_care.preens + 1`,
  ).run(userId, at.toISOString());
  return careRow(db, userId)!;
}
