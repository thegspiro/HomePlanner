import { readFileSync } from 'node:fs';
import { guestVisible, maskGuest, nameFor } from '../../lib/guests.ts';
import { join } from 'node:path';
import { audit } from '../../audit.ts';
import { agentPerson } from '../../actor.ts';
import type { Actor } from '../../auth.ts';
import type { DB } from '../../db.ts';
import { badRequest, notFound } from '../../lib/http.ts';
import { rid } from '../../lib/ids.ts';
import { byRow } from '../../../shared/letter-rows.ts';
import { getMedia } from '../../media.ts';
import { exactKeys, fileText, jsonArray, textOrNull } from '../../lib/restore.ts';
import type { BurrowModule, Ctx, ExportFile, RestorePeople, ViewCtx } from '../../module.ts';
import { dayKey } from '../scriptorium/day.ts';
import { careFor, feedOwl, preenOwl } from './care.ts';
import { inkPoints } from './ink.ts';
import { exportNote, NOTE_ROUTES, notePanelApi, noteView, restoreNote } from './note.ts';
import { exportReactions, newestReaction, newReactions, react, reactionsTo, restoreReactions, seeReactions } from './reactions.ts';
import { homeAssistantHelper } from '../../printer/schedule.ts';
import { notePeople, printLetter } from '../../printer/notes.ts';
import { notifyOwlFlight } from './sound.ts';

export type Owl = {
  user_id: string;
  portrait: number;
  name: string;
};

export type InkStroke = { p: [number, number][] };
export type LetterInk = { strokes: InkStroke[]; offset?: [number, number] };
export type LetterStamp = { g: string; slot: number };
export type LetterStamps = { placed: LetterStamp[] };
export type PositionedStamp = {
  id: string;
  type: 'stamp';
  x: number;
  y: number;
  g: string;
  rotation?: number;
};
export type PositionedText = {
  id: string;
  type: 'text';
  x: number;
  y: number;
  text: string;
};
export type LetterObject = PositionedStamp | PositionedText;
export type LetterObjects = { objects: LetterObject[] };

export type LetterRow = {
  id: string;
  sender: string;
  audience: string;
  body_text: string | null;
  ink_json: string | null;
  stamps_json: string | null;
  objects_json: string | null;
  voice_media_id: string | null;
  voice_seconds: number | null;
  sent_at: string;
  deliver_at: string;
  opened_at: string | null;
  carried_by: string;
};

export type NewLetter = {
  audience?: unknown;
  body_text?: unknown;
  ink_json?: unknown;
  stamps_json?: unknown;
  objects_json?: unknown;
  voice_media_id?: unknown;
  voice_seconds?: unknown;
};

const STAMP_GLYPHS = new Set(['★', '❤', '✿', '☀', '♕', '✦']);
const MAX_INK_BYTES = 100 * 1024;
const MAX_OBJECT_BYTES = 100 * 1024;
const MAX_OBJECT_ID_LENGTH = 64;
const MAX_POSITIONED_STAMPS = 10;
const MAX_POSITIONED_TEXTS = 8;
const MAX_POSITIONED_TEXT_LENGTH = 2_000;
const MAX_VOICE_BYTES = 5 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const allowedKeys = new Set(allowed);
  return Object.keys(value).every((key) => allowedKeys.has(key));
}

function hasKeys(value: Record<string, unknown>, required: readonly string[]): boolean {
  return required.every((key) => Object.hasOwn(value, key));
}

function validPortrait(portrait: unknown): number {
  if (!Number.isInteger(portrait) || (portrait as number) < 1 || (portrait as number) > 4) {
    throw badRequest('choose one of the four owls');
  }
  return portrait as number;
}

function validOwlName(name: unknown): string {
  if (typeof name !== 'string') throw badRequest('give her a name');
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 40) {
    throw badRequest('an owl name must be between 1 and 40 characters');
  }
  return trimmed;
}

function parseInk(input: unknown): { json: string | null; value: LetterInk | null } {
  if (input === undefined || input === null || input === '') return { json: null, value: null };
  if (typeof input !== 'string') throw badRequest('the drawing is malformed');
  if (new TextEncoder().encode(input).byteLength > MAX_INK_BYTES) {
    throw badRequest('the drawing is too large');
  }

  let raw: unknown;
  try {
    raw = JSON.parse(input);
  } catch {
    throw badRequest('the drawing is malformed');
  }
  if (
    !isRecord(raw) ||
    !hasOnlyKeys(raw, ['strokes', 'offset']) ||
    !Array.isArray(raw.strokes)
  ) {
    throw badRequest('the drawing is malformed');
  }
  if (raw.strokes.length === 0) return { json: null, value: null };

  const strokes: InkStroke[] = raw.strokes.map((stroke) => {
    if (!isRecord(stroke) || !Array.isArray(stroke.p) || stroke.p.length === 0) {
      throw badRequest('the drawing is malformed');
    }
    return { p: inkPoints(stroke.p) };
  });
  let offset: [number, number] | undefined;
  if (raw.offset !== undefined) {
    if (
      !Array.isArray(raw.offset) ||
      raw.offset.length !== 2 ||
      !Number.isInteger(raw.offset[0]) ||
      !Number.isInteger(raw.offset[1]) ||
      raw.offset[0] < -1000 ||
      raw.offset[0] > 1000 ||
      raw.offset[1] < -1000 ||
      raw.offset[1] > 1000
    ) {
      throw badRequest('the drawing offset is malformed');
    }
    const dx = raw.offset[0];
    const dy = raw.offset[1];
    if (
      strokes.some((stroke) =>
        stroke.p.some(
          ([x, y]) => x + dx < 0 || x + dx > 1000 || y + dy < 0 || y + dy > 1000,
        ),
      )
    ) {
      throw badRequest('the drawing offset is malformed');
    }
    if (dx !== 0 || dy !== 0) {
      offset = [dx, dy];
    }
  }
  const value: LetterInk = { strokes, ...(offset ? { offset } : {}) };
  return { value, json: JSON.stringify(value) };
}

function parseStamps(input: unknown): { json: string | null; value: LetterStamps | null } {
  if (input === undefined || input === null || input === '') return { json: null, value: null };
  if (typeof input !== 'string') throw badRequest('the stamps are malformed');

  let raw: unknown;
  try {
    raw = JSON.parse(input);
  } catch {
    throw badRequest('the stamps are malformed');
  }
  if (!isRecord(raw) || !Array.isArray(raw.placed)) {
    throw badRequest('the stamps are malformed');
  }
  if (raw.placed.length === 0) return { json: null, value: null };

  const slots = new Set<number>();
  const placed: LetterStamp[] = raw.placed.map((stamp) => {
    if (
      !isRecord(stamp) ||
      typeof stamp.g !== 'string' ||
      !STAMP_GLYPHS.has(stamp.g) ||
      !Number.isInteger(stamp.slot) ||
      (stamp.slot as number) < 0 ||
      (stamp.slot as number) > 3 ||
      slots.has(stamp.slot as number)
    ) {
      throw badRequest('choose one stamp for each of the four corners');
    }
    slots.add(stamp.slot as number);
    return { g: stamp.g, slot: stamp.slot as number };
  });
  const value = { placed };
  return { value, json: JSON.stringify(value) };
}

function parseObjects(input: unknown): { json: string | null; value: LetterObjects | null } {
  if (input === undefined || input === null || input === '') return { json: null, value: null };
  if (typeof input !== 'string') throw badRequest('the positioned objects are malformed');
  if (new TextEncoder().encode(input).byteLength > MAX_OBJECT_BYTES) {
    throw badRequest('the positioned objects are too large');
  }

  let raw: unknown;
  try {
    raw = JSON.parse(input);
  } catch {
    throw badRequest('the positioned objects are malformed');
  }
  if (
    !isRecord(raw) ||
    !hasKeys(raw, ['objects']) ||
    !hasOnlyKeys(raw, ['objects']) ||
    !Array.isArray(raw.objects)
  ) {
    throw badRequest('the positioned objects are malformed');
  }
  if (raw.objects.length === 0) return { json: null, value: null };

  const ids = new Set<string>();
  let stampCount = 0;
  let textCount = 0;
  const objects: LetterObject[] = raw.objects.map((object): LetterObject => {
    if (!isRecord(object)) throw badRequest('the positioned objects are malformed');
    const id = object.id;
    if (
      typeof id !== 'string' ||
      id.length < 1 ||
      id.length > MAX_OBJECT_ID_LENGTH ||
      !/^[A-Za-z0-9_-]+$/.test(id) ||
      ids.has(id)
    ) {
      throw badRequest('each positioned object needs a unique valid id');
    }
    ids.add(id);

    const x = object.x;
    const y = object.y;
    if (
      typeof x !== 'number' ||
      !Number.isFinite(x) ||
      x < 0 ||
      x > 1000 ||
      typeof y !== 'number' ||
      !Number.isFinite(y) ||
      y < 0 ||
      y > 1000
    ) {
      throw badRequest('positioned object coordinates must be from 0 to 1000');
    }

    if (object.type === 'stamp') {
      if (
        !hasKeys(object, ['id', 'type', 'x', 'y', 'g']) ||
        !hasOnlyKeys(object, ['id', 'type', 'x', 'y', 'g', 'rotation']) ||
        typeof object.g !== 'string' ||
        !STAMP_GLYPHS.has(object.g)
      ) {
        throw badRequest('the positioned stamp is malformed');
      }
      const rotation = object.rotation;
      if (
        rotation !== undefined &&
        (typeof rotation !== 'number' ||
          !Number.isFinite(rotation) ||
          rotation < -180 ||
          rotation > 180)
      ) {
        throw badRequest('the positioned stamp rotation is malformed');
      }
      stampCount++;
      if (stampCount > MAX_POSITIONED_STAMPS) {
        throw badRequest('a letter can carry at most ten positioned stamps');
      }
      return {
        id,
        type: 'stamp',
        x,
        y,
        g: object.g,
        ...(rotation === undefined ? {} : { rotation }),
      };
    }

    if (object.type === 'text') {
      if (
        !hasKeys(object, ['id', 'type', 'x', 'y', 'text']) ||
        !hasOnlyKeys(object, ['id', 'type', 'x', 'y', 'text']) ||
        typeof object.text !== 'string'
      ) {
        throw badRequest('the positioned text is malformed');
      }
      const text = object.text.trim();
      if (text.length < 1 || text.length > MAX_POSITIONED_TEXT_LENGTH) {
        throw badRequest('positioned text must be between 1 and 2000 characters');
      }
      textCount++;
      if (textCount > MAX_POSITIONED_TEXTS) {
        throw badRequest('a letter can carry at most eight positioned text boxes');
      }
      return { id, type: 'text', x, y, text };
    }

    throw badRequest('the positioned object type is unknown');
  });
  const value = { objects };
  return { value, json: JSON.stringify(value) };
}

function storedJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function claimOwl(
  db: DB,
  userId: string,
  portrait: number,
  name: string,
  at = new Date(),
): Owl {
  if (owlFor(db, userId)) throw badRequest('this person already has an owl');
  // guests: already filters guests: SQL restricts the household roster
  if (!db.query("SELECT 1 FROM users WHERE id = ? AND role <> 'guest'").get(userId)) {
    throw badRequest('choose somebody who lives here');
  }
  const chosenPortrait = validPortrait(portrait);
  const chosenName = validOwlName(name);
  db.query(
    'INSERT INTO owlery_owls (user_id, portrait, name, claimed_at) VALUES (?, ?, ?, ?)',
  ).run(userId, chosenPortrait, chosenName, at.toISOString());
  return { user_id: userId, portrait: chosenPortrait, name: chosenName };
}

export function owlFor(db: DB, userId: string): Owl | null {
  return (
    db
      .query<Owl, [string]>(
        'SELECT user_id, portrait, name FROM owlery_owls WHERE user_id = ?',
      )
      .get(userId) ?? null
  );
}

type OwlCareSummary = {
  resting: boolean;
  hungry: boolean;
  ruffled: boolean;
  flights: number;
};

export function allOwls(db: DB): Owl[];
export function allOwls(db: DB, at: Date): Array<Owl & { care: OwlCareSummary }>;
export function allOwls(db: DB, at?: Date): Owl[] | Array<Owl & { care: OwlCareSummary }> {
  const owls = db
    // guests: already filters guests: SQL restricts the household roster
    .query<Owl, []>(
      `SELECT o.user_id, o.portrait, o.name
         FROM owlery_owls o
         JOIN users u ON u.id = o.user_id
        WHERE u.role <> 'guest'
        ORDER BY u.sort, u.name`,
    )
    .all();
  if (!at) return owls;
  return owls.map((owl) => {
    const care = careFor(db, owl.user_id, at)!;
    return {
      ...owl,
      care: {
        resting: care.resting,
        hungry: care.hungry,
        ruffled: care.ruffled,
        flights: care.flights,
      },
    };
  });
}

export function owlAway(db: DB, userId: string, at = new Date()): boolean {
  return (
    db
      .query<{ away: number }, [string, string]>(
        `SELECT EXISTS(
           SELECT 1 FROM owlery_letters
            WHERE sender = ? AND deliver_at > ?
         ) AS away`,
      )
      .get(userId, at.toISOString())?.away === 1
  );
}

export function sendLetter(
  db: DB,
  sender: string,
  input: NewLetter,
  at = new Date(),
  flightSeconds?: number,
): string {
  if (!input || typeof input !== 'object') throw badRequest('say what the owl should carry');
  const owl = owlFor(db, sender);
  if (!owl) throw badRequest('choose your owl first');
  if (owlAway(db, sender, at)) {
    throw badRequest(
      `${owl.name} is still delivering your last letter. You can send another when she's back.`,
    );
  }

  const audience = input.audience;
  if (typeof audience !== 'string' || !audience) throw badRequest('choose who it is for');
  if (audience === sender) throw badRequest('send this one to somebody else');
  if (
    audience !== 'everyone' &&
    // guests: already filters guests: SQL restricts the household roster
    !db.query("SELECT 1 FROM users WHERE id = ? AND role <> 'guest'").get(audience)
  ) {
    throw badRequest('choose somebody who lives here');
  }

  let bodyText: string | null = null;
  if (input.body_text !== undefined && input.body_text !== null) {
    if (typeof input.body_text !== 'string') throw badRequest('the letter words are malformed');
    bodyText = input.body_text.trim() || null;
  }
  const ink = parseInk(input.ink_json);
  const stamps = parseStamps(input.stamps_json);
  const objects = parseObjects(input.objects_json);
  const positionedText = objects.value?.objects.filter(
    (object): object is PositionedText => object.type === 'text',
  );
  if (positionedText?.length) {
    bodyText = [...positionedText]
      .sort(byRow)
      .map((object) => object.text)
      .join('\n\n');
  }

  let voiceMediaId: string | null = null;
  let voiceSeconds: number | null = null;
  const hasVoiceId = input.voice_media_id !== undefined && input.voice_media_id !== null;
  const hasVoiceSeconds = input.voice_seconds !== undefined && input.voice_seconds !== null;
  if (hasVoiceId !== hasVoiceSeconds) {
    throw badRequest('the voice needs both its sound and its length');
  }
  if (hasVoiceId) {
    if (typeof input.voice_media_id !== 'string' || !input.voice_media_id) {
      throw badRequest('the voice is malformed');
    }
    if (
      typeof input.voice_seconds !== 'number' ||
      !Number.isFinite(input.voice_seconds) ||
      input.voice_seconds < 0
    ) {
      throw badRequest('the voice length is malformed');
    }
    if (input.voice_seconds > 60) throw badRequest('voice can be at most 60 seconds');
    const media = db
      .query<{ kind: string; bytes: number }, [string]>(
        'SELECT kind, bytes FROM media WHERE id = ?',
      )
      .get(input.voice_media_id);
    if (!media || media.kind !== 'audio') throw badRequest('the voice must be an audio file');
    if (media.bytes > MAX_VOICE_BYTES) throw badRequest('the voice is too large');
    voiceMediaId = input.voice_media_id;
    voiceSeconds = input.voice_seconds;
  }

  if (!bodyText && !ink.json && !voiceMediaId) {
    throw badRequest('a letter needs words, a drawing, or a voice');
  }

  const seconds =
    flightSeconds === undefined ? 120 + Math.floor(Math.random() * 481) : flightSeconds;
  if (!Number.isInteger(seconds) || seconds < 120 || seconds > 600) {
    throw badRequest('an owl flight must take between two and ten minutes');
  }

  const id = rid('ow');
  const sentAt = at.toISOString();
  const deliverAt = new Date(at.getTime() + seconds * 1000).toISOString();
  db.query(
    `INSERT INTO owlery_letters
       (id, sender, audience, body_text, ink_json, stamps_json, voice_media_id,
        voice_seconds, sent_at, deliver_at, opened_at, objects_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).run(
    id,
    sender,
    audience,
    bodyText,
    ink.json,
    stamps.json,
    voiceMediaId,
    voiceSeconds,
    sentAt,
    deliverAt,
    objects.json,
  );
  return id;
}

/** Put a letter just sent on its reader's next slip too, its drawing where the writer moved it. */
function printSent(db: DB, id: string, at: Date): void {
  const row = db
    .query<Pick<LetterRow, 'sender' | 'audience' | 'body_text' | 'ink_json'>, [string]>('SELECT sender, audience, body_text, ink_json FROM owlery_letters WHERE id = ?')
    .get(id)!;
  const ink = storedJson<LetterInk>(row.ink_json);
  const [dx, dy] = ink?.offset ?? [0, 0];
  const strokes = (ink?.strokes ?? []).map(({ p }) => ({ p: p.map(([x, y]): [number, number] => [x + dx, y + dy]) }));
  printLetter(db, { id, sender: row.sender, audience: row.audience, words: row.body_text, strokes }, at);
}

export function openLetter(db: DB, userId: string, letterId: string, at = new Date()): boolean {
  const row = db
    .query<{ opened_at: string | null }, [string, string, string]>(
      `SELECT opened_at FROM owlery_letters
        WHERE id = ? AND audience = ? AND deliver_at <= ?`,
    )
    .get(letterId, userId, at.toISOString());
  if (!row) throw notFound('no such letter');
  if (row.opened_at !== null) return false;
  db.query('UPDATE owlery_letters SET opened_at = ? WHERE id = ? AND opened_at IS NULL').run(
    at.toISOString(),
    letterId,
  );
  return true;
}

/**
 * The one read gate. Its `l` alias is part of the contract: every query that
 * returns letter content composes this exact clause.
 */
export function readableBy(
  db: DB,
  userId: string,
  at = new Date(),
): { clause: string; params: string[] } {
  const admin =
    // guests: returns no other person's name: identity or authorization lookup
    db.query<{ role: string }, [string]>('SELECT role FROM users WHERE id = ?').get(userId)?.role ===
    'admin';
  if (admin) return { clause: '1 = 1', params: [] };
  return {
    clause: "l.sender=? OR ((l.audience=? OR l.audience='everyone') AND l.deliver_at<=?)",
    params: [userId, userId, at.toISOString()],
  };
}

/**
 * One explicit allowlist for every letter-bearing response. The issue-batch
 * ISA amendment deliberately gives a personal letter's sender opened-state,
 * while recipients, other viewers, and broadcasts receive no such keys.
 */
export function serializeLetter(db: DB, row: LetterRow, viewer: string, at = new Date()) {
  const senderReceipt = viewer === row.sender && row.audience !== 'everyone';
  const sender = maskGuest(db, { id: row.sender, name: null }, viewer).id;
  const reactions = reactionsTo(db, row.id, viewer);
  return {
    id: row.id,
    sender,
    audience: row.audience === 'everyone'
      ? 'everyone'
      : maskGuest(db, { id: row.audience, name: null }, viewer).id,
    body_text: row.body_text,
    ink: storedJson<LetterInk>(row.ink_json),
    stamps: storedJson<LetterStamps>(row.stamps_json),
    ...(row.objects_json ? { objects: storedJson<LetterObjects>(row.objects_json) } : {}),
    voice:
      row.voice_media_id === null
        ? null
        : { media_id: row.voice_media_id, seconds: row.voice_seconds },
    sent_at: row.sent_at,
    deliver_at: row.deliver_at,
    carried_by: sender === row.sender ? row.carried_by : null,
    ...(senderReceipt
      ? {
          opened: row.opened_at !== null,
          opened_day: row.opened_at === null ? null : relativeDay(row.opened_at, at),
        }
      : {}),
    ...(reactions.length ? { reactions } : {}),
  };
}

const LETTER_SELECT = `
  SELECT l.id, l.sender, l.audience, l.body_text, l.ink_json, l.stamps_json, l.objects_json,
         l.voice_media_id, l.voice_seconds, l.sent_at, l.deliver_at, l.opened_at,
         o.name AS carried_by
    FROM owlery_letters l
    JOIN owlery_owls o ON o.user_id = l.sender`;

type ExportLetterRow = Omit<LetterRow, 'carried_by'> & {
  sender_name: string;
  audience_name: string;
  owl_name: string;
};

function exportOwlery(db: DB): ExportFile[] {
  const letters = db
    // guests: export/restore/migration: household-readable durable content preserves authors
    .query<ExportLetterRow, []>(
      `SELECT l.id, l.sender, l.audience, l.body_text, l.ink_json, l.stamps_json, l.objects_json,
              l.voice_media_id, l.voice_seconds, l.sent_at, l.deliver_at, l.opened_at,
              sender.name AS sender_name,
              CASE WHEN l.audience = 'everyone' THEN 'Everyone' ELSE recipient.name END
                AS audience_name,
              owl.name AS owl_name
         FROM owlery_letters l
         JOIN users sender ON sender.id = l.sender
         LEFT JOIN users recipient ON recipient.id = l.audience
         JOIN owlery_owls owl ON owl.user_id = l.sender
        ORDER BY l.sent_at, l.id`,
    )
    .all();
  const owls = db
    // guests: export/restore/migration: household-readable durable content preserves authors
    .query<
      { user_id: string; portrait: number; name: string; claimed_at: string },
      []
    >(
      `SELECT o.user_id, o.portrait, o.name, o.claimed_at
         FROM owlery_owls o
         JOIN users u ON u.id = o.user_id
        ORDER BY u.sort, u.name`,
    )
    .all();
  const care = db
    // guests: export/restore/migration: household-readable durable content preserves authors
    .query<
      {
        user: string;
        fed_at: string | null;
        preened_at: string | null;
        feeds: number;
        preens: number;
      },
      []
    >(
      `SELECT u.name AS user, c.fed_at, c.preened_at, c.feeds, c.preens
         FROM owlery_care c
         JOIN users u ON u.id = c.user_id
        ORDER BY u.sort, u.name`,
    )
    .all();

  const markdown = letters
    .map((letter, index) => {
      const layers = [
        letter.body_text,
        letter.ink_json ? '(a drawing)' : null,
        letter.voice_media_id ? `(her voice, ${letter.voice_seconds}s)` : null,
      ].filter((part): part is string => part !== null);
      return (
        `## Letter ${index + 1}\n\n` +
        `By ${letter.owl_name} · ${letter.sender_name} → ${letter.audience_name} · ` +
        `${dayKey(new Date(letter.sent_at))}\n\n${layers.join('\n\n')}`
      );
    })
    .join('\n\n');

  const json = letters.map((letter) => ({
    id: letter.id,
    sender: letter.sender,
    audience: letter.audience,
    body_text: letter.body_text,
    ink_json: letter.ink_json,
    stamps_json: letter.stamps_json,
    ...(letter.objects_json ? { objects_json: letter.objects_json } : {}),
    voice_media_id: letter.voice_media_id,
    voice_seconds: letter.voice_seconds,
    sent_at: letter.sent_at,
    deliver_at: letter.deliver_at,
    opened: letter.opened_at !== null,
  }));
  const files: ExportFile[] = [
    {
      path: 'owlery/letters.md',
      content: `# The Owlery\n${markdown ? `\n${markdown}\n` : ''}`,
    },
    {
      path: 'owlery/letters.json',
      content: JSON.stringify(json, null, 2) + '\n',
    },
    {
      path: 'owlery/owls.json',
      content: JSON.stringify(owls, null, 2) + '\n',
    },
    {
      path: 'owlery/care.json',
      content: JSON.stringify(care, null, 2) + '\n',
    },
  ];

  const exportedMedia = new Set<string>();
  for (const letter of letters) {
    if (!letter.voice_media_id || exportedMedia.has(letter.voice_media_id)) continue;
    const media = getMedia(db, letter.voice_media_id);
    files.push({
      path: `owlery/media/${media.row.id}.${media.row.ext}`,
      bytes: media.bytes,
    });
    exportedMedia.add(letter.voice_media_id);
  }
  return files;
}

/**
 * The Owlery's half of a restore (#126): owls, then care (which needs the
 * owls), then letters. The voice bytes are already in: the core media step
 * reads `owlery/media` as well as `media/`, so `files` holds only the text.
 * Owls and letters carry raw user ids; care names its person, who must have
 * an owl. `opened` comes back as `opened_at = deliver_at`, since an export
 * never says when a letter was read.
 */
function restoreOwlery(db: DB, files: readonly ExportFile[], people: RestorePeople): void {
  const owlsPath = 'owlery/owls.json';
  const carePath = 'owlery/care.json';
  const lettersPath = 'owlery/letters.json';
  const has = (path: string) => files.some((file) => file.path === path);
  const read = (path: string): string => {
    const content = fileText(files, path);
    if (content === undefined) throw new Error(`${path} is not a plain file`);
    return content;
  };

  if (has(owlsPath)) {
    const parsed = jsonArray(read(owlsPath), owlsPath);
    for (const [i, value] of parsed.entries()) {
      if (!value || typeof value !== 'object') {
        throw new Error(`owlery/owls.json row ${i} is malformed`);
      }
      const row = value as Record<string, unknown>;
      const expectedKeys = ['claimed_at', 'name', 'portrait', 'user_id'];
      const actualKeys = Object.keys(row).sort();
      if (
        actualKeys.length !== expectedKeys.length ||
        actualKeys.some((key, keyIndex) => key !== expectedKeys[keyIndex])
      ) {
        throw new Error(
          `owlery/owls.json row ${i} must contain exactly ${expectedKeys.join(', ')}`,
        );
      }
      if (
        typeof row.user_id !== 'string' ||
        typeof row.name !== 'string' ||
        typeof row.claimed_at !== 'string' ||
        !Number.isInteger(row.portrait)
      ) {
        throw new Error(`owlery/owls.json row ${i} is malformed`);
      }
      db.query(
        `INSERT INTO owlery_owls (user_id, portrait, name, claimed_at)
         VALUES (?, ?, ?, ?)`,
      ).run(row.user_id, row.portrait as number, row.name, row.claimed_at);
    }
  }

  if (has(carePath)) {
    db.transaction(() => {
      const parsed = jsonArray(read(carePath), carePath);
      for (const [i, value] of parsed.entries()) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          throw new Error(`owlery/care.json row ${i} is malformed`);
        }
        const row = value as Record<string, unknown>;
        const expectedKeys = ['fed_at', 'feeds', 'preened_at', 'preens', 'user'];
        if (!exactKeys(row, expectedKeys)) {
          throw new Error(
            `owlery/care.json row ${i} must contain exactly ${expectedKeys.join(', ')}`,
          );
        }
        const nullableCanonicalIso = (value: unknown): value is string | null => {
          if (value === null) return true;
          if (typeof value !== 'string') return false;
          const parsedValue = new Date(value);
          return !Number.isNaN(parsedValue.getTime()) && parsedValue.toISOString() === value;
        };
        if (
          typeof row.user !== 'string' ||
          !row.user.trim() ||
          !nullableCanonicalIso(row.fed_at) ||
          !nullableCanonicalIso(row.preened_at) ||
          !Number.isInteger(row.feeds) ||
          (row.feeds as number) < 0 ||
          !Number.isInteger(row.preens) ||
          (row.preens as number) < 0
        ) {
          throw new Error(`owlery/care.json row ${i} is malformed`);
        }
        const userId = people.byName(row.user);
        const hasOwl = userId
          ? db
              .query<{ one: number }, [string]>(
                'SELECT 1 AS one FROM owlery_owls WHERE user_id = ?',
              )
              .get(userId)
          : null;
        if (!userId || !hasOwl) {
          throw new Error(`owlery/care.json row ${i} does not name a restored person with an owl`);
        }
        db.query(
          `INSERT INTO owlery_care (user_id, fed_at, preened_at, feeds, preens)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(
          userId,
          row.fed_at as string | null,
          row.preened_at as string | null,
          row.feeds as number,
          row.preens as number,
        );
      }
    }).immediate();
  }

  if (has(lettersPath)) {
    const parsed = jsonArray(read(lettersPath), lettersPath);
    for (const [i, value] of parsed.entries()) {
      if (!value || typeof value !== 'object') {
        throw new Error(`owlery/letters.json row ${i} is malformed`);
      }
      const row = value as Record<string, unknown>;
      // `objects_json` (the Phase 12 canvas) is OPTIONAL because the exporter
      // spreads it only onto letters that carry placed objects. Its restore
      // branch was never written when the column landed; the drill refused a
      // real family export on the first objects letter — 2026-08-16, caught
      // at Phase-18 baseline, exactly the loud failure the drill exists for.
      const expectedKeys = [
        'audience',
        'body_text',
        'deliver_at',
        'id',
        'ink_json',
        'opened',
        'sender',
        'sent_at',
        'stamps_json',
        'voice_media_id',
        'voice_seconds',
      ];
      const actualKeys = Object.keys(row)
        .filter((key) => key !== 'objects_json')
        .sort();
      if (
        actualKeys.length !== expectedKeys.length ||
        actualKeys.some((key, keyIndex) => key !== expectedKeys[keyIndex])
      ) {
        throw new Error(
          `owlery/letters.json row ${i} must contain exactly ${expectedKeys.join(', ')} (plus optional objects_json)`,
        );
      }
      if (
        typeof row.id !== 'string' ||
        typeof row.sender !== 'string' ||
        typeof row.audience !== 'string' ||
        !textOrNull(row.body_text) ||
        !textOrNull(row.ink_json) ||
        !textOrNull(row.stamps_json) ||
        (row.objects_json !== undefined && typeof row.objects_json !== 'string') ||
        !textOrNull(row.voice_media_id) ||
        (row.voice_seconds !== null && typeof row.voice_seconds !== 'number') ||
        typeof row.sent_at !== 'string' ||
        typeof row.deliver_at !== 'string' ||
        typeof row.opened !== 'boolean'
      ) {
        throw new Error(`owlery/letters.json row ${i} is malformed`);
      }
      db.query(
        `INSERT INTO owlery_letters
           (id, sender, audience, body_text, ink_json, stamps_json, objects_json,
            voice_media_id, voice_seconds, sent_at, deliver_at, opened_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        row.id,
        row.sender,
        row.audience,
        row.body_text as string | null,
        row.ink_json as string | null,
        row.stamps_json as string | null,
        (row.objects_json as string | undefined) ?? null,
        row.voice_media_id as string | null,
        row.voice_seconds as number | null,
        row.sent_at,
        row.deliver_at,
        row.opened ? row.deliver_at : null,
      );
    }
  }
}

function oneLetter(db: DB, userId: string, letterId: string, at: Date): LetterRow | null {
  const gate = readableBy(db, userId, at);
  return (
    db
      .query<LetterRow, any[]>(
        `${LETTER_SELECT}
          WHERE l.id = ? AND (${gate.clause})`,
      )
      .get(letterId, ...gate.params) ?? null
  );
}

function relativeDay(iso: string, at: Date): string {
  const ordinal = (key: string) => {
    const [year, month, day] = key.split('-').map(Number);
    return Date.UTC(year!, month! - 1, day!) / 86_400_000;
  };
  const days = Math.max(0, ordinal(dayKey(at)) - ordinal(dayKey(iso)));
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

/**
 * MAY THIS ACTOR HEAR THESE VOICE BYTES? (ISC-533)
 *
 * The core content-addressed door at `/api/media/:id` promised, in its own
 * comment, "the strictest visibility of every module reference to the shared
 * hash" — and enforced only the School's. A voice letter's `voice_media_id` is
 * a media id like any other, so every actor holding `core:read` could listen to
 * any child's recorded letter, guests included, without ever touching this
 * module's routes.
 *
 * The answer is not a second opinion about who may read a letter: it is THE
 * SAME opinion. `readableBy` is the module's one read gate and this runs its
 * clause verbatim, so the voice and the words it carries can never disagree —
 * including its delivery timing (a letter still in flight is not yet the
 * recipient's) and its Keeper branch.
 *
 * Returns `null` when this module does not reference the id at all, which is
 * how a module abstains rather than voting to allow.
 */
export function mayHearVoice(db: DB, actor: Actor, mediaId: string): boolean | null {
  const carried = db
    .query<{ n: number }, [string]>(
      'SELECT COUNT(*) AS n FROM owlery_letters WHERE voice_media_id = ?',
    )
    .get(mediaId)!.n;
  if (carried === 0) return null;

  // An agent is not a person: it hears exactly what the person it is bound to
  // hears, and an unbound token hears nothing (ISC-532's rule, applied to bytes).
  const person =
    actor.kind === 'user' ? actor.user.id : actor.kind === 'agent' ? actor.user_id : null;
  if (!person) return false;

  const gate = readableBy(db, person);
  const readable = db
    .query<{ n: number }, (string | number)[]>(
      `SELECT COUNT(*) AS n FROM owlery_letters l
        WHERE l.voice_media_id = ? AND (${gate.clause})`,
    )
    .get(mediaId, ...gate.params)!.n;
  // Any one letter this person may read is enough to entitle them to the bytes
  // it carries — the same "some" this module's own mailbox uses.
  return readable > 0;
}

function mailbox(db: DB, userId: string, at: Date) {
  const atIso = at.toISOString();
  const gate = readableBy(db, userId, at);
  const owl = owlFor(db, userId);
  const away = owlAway(db, userId, at);
  const flyingPerson = away
    ? db
        // guests: filtered by helper: guest identities are visible only to their own viewer
        .query<{ id: string | null; name: string | null }, [string, string]>(
          `SELECT u.id, CASE WHEN l.audience = 'everyone' THEN 'Everyone' ELSE u.name END AS name
             FROM owlery_letters l
             LEFT JOIN users u ON u.id = l.audience
            WHERE l.sender = ? AND l.deliver_at > ?
            ORDER BY l.deliver_at
            LIMIT 1`,
        )
        .get(userId, atIso) ?? null
    : null;
  const flying = flyingPerson ? maskGuest(db, flyingPerson, userId).name : null;
  const flightsIn =
    db
      .query<{ n: number }, [string, string]>(
        `SELECT COUNT(*) AS n FROM owlery_letters
          WHERE audience = ? AND deliver_at > ?`,
      )
      .get(userId, atIso)?.n ?? 0;
  const sealed = db
    .query<LetterRow, any[]>(
      `${LETTER_SELECT}
        WHERE (${gate.clause})
          AND l.audience = ?
          AND l.deliver_at <= ?
          AND l.opened_at IS NULL
        ORDER BY l.deliver_at DESC`,
    )
    .all(...gate.params, userId, atIso)
    .map((row) => ({
      ...serializeLetter(db, row, userId, at),
      landed: relativeDay(row.deliver_at, at),
    }));
  const since = new Date(at.getTime() - 7 * 86_400_000).toISOString();
  const broadcasts = db
    .query<LetterRow, any[]>(
      `${LETTER_SELECT}
        WHERE (${gate.clause})
          AND l.audience = 'everyone'
          AND l.deliver_at <= ?
          AND l.sent_at >= ?
        ORDER BY l.deliver_at DESC`,
    )
    .all(...gate.params, atIso, since)
    .map((row) => serializeLetter(db, row, userId, at));
  const chestCount =
    db
      .query<{ n: number }, any[]>(
        `SELECT COUNT(*) AS n
           FROM owlery_letters l
          WHERE (${gate.clause})
            AND l.deliver_at <= ?
            AND (
              (l.audience = ? AND l.opened_at IS NOT NULL)
              OR l.sender = ?
              OR l.audience = 'everyone'
            )`,
      )
      .get(...gate.params, atIso, userId, userId)?.n ?? 0;

  return {
    owl,
    care: careFor(db, userId, at),
    owl_away: away,
    flying_to: flying,
    flights_in: flightsIn,
    sealed,
    broadcasts,
    chest_count: chestCount,
    reacted: newReactions(db, userId),
  };
}

function outbox(db: DB, userId: string, filter: string | null, at: Date) {
  const atIso = at.toISOString();
  const gate = readableBy(db, userId, at);
  const filterClause = filter === null ? '' : 'AND l.audience = ?';
  const filterParams = filter === null ? [] : [filter];
  const rows = db
    .query<LetterRow, any[]>(
      `${LETTER_SELECT}
        WHERE (${gate.clause})
          AND l.sender = ?
          ${filterClause}
        ORDER BY l.sent_at DESC`,
    )
    .all(...gate.params, userId, ...filterParams);
  const newest = filter === null ? newestReaction(db, userId) : null;

  return {
    letters: rows.map((row) => {
      const delivered = row.deliver_at <= atIso;
      const status =
        !delivered
          ? 'flying'
          : row.audience === 'everyone'
            ? 'everyone'
            : row.opened_at !== null
              ? 'opened'
              : 'landed';
      return {
        ...serializeLetter(db, row, userId, at),
        status,
        ...(delivered ? { landed: relativeDay(row.deliver_at, at) } : {}),
      };
    }),
    // What to send back as `through` once all of these are on screen (`POST /reactions/seen`).
    ...(newest ? { new_reactions: newest } : {}),
  };
}

function chest(db: DB, userId: string, filter: string | null, at: Date) {
  const atIso = at.toISOString();
  const gate = readableBy(db, userId, at);
  let filterClause = '';
  const filterParams: string[] = [];
  if (filter === 'sent') {
    filterClause = 'AND l.sender = ?';
    filterParams.push(userId);
  } else if (filter === 'grownups') {
    // guests: returns no other person's name: sender role predicate only
    filterClause = "AND EXISTS (SELECT 1 FROM users grownup WHERE grownup.id = l.sender AND grownup.role = 'admin')";
  } else if (filter) {
    filterClause = 'AND l.sender = ?';
    filterParams.push(filter);
  }

  const rows = db
    .query<LetterRow, any[]>(
      `${LETTER_SELECT}
        WHERE (${gate.clause})
          AND l.deliver_at <= ?
          AND (
            (l.audience = ? AND l.opened_at IS NOT NULL)
            OR l.sender = ?
            OR l.audience = 'everyone'
          )
          ${filterClause}
        ORDER BY l.deliver_at DESC`,
    )
    .all(...gate.params, atIso, userId, userId, ...filterParams);
  return { letters: rows.map((row) => serializeLetter(db, row, userId, at)) };
}

function editOwl(
  db: DB,
  userId: string,
  patch: { portrait?: unknown; name?: unknown },
): { owl: Owl; changed: { portrait: boolean; name: boolean } } {
  const existing = owlFor(db, userId);
  if (!existing) throw notFound('no such owl');
  if (patch.portrait === undefined && patch.name === undefined) {
    throw badRequest('say what should change');
  }
  const portrait =
    patch.portrait === undefined ? existing.portrait : validPortrait(patch.portrait);
  const name = patch.name === undefined ? existing.name : validOwlName(patch.name);
  db.query('UPDATE owlery_owls SET portrait = ?, name = ? WHERE user_id = ?').run(
    portrait,
    name,
    userId,
  );
  return {
    owl: { user_id: userId, portrait, name },
    changed: { portrait: portrait !== existing.portrait, name: name !== existing.name },
  };
}

function mine(ctx: Ctx): string {
  if (ctx.actor.kind === 'user') return ctx.actor.user.id;
  // ISC-532. This took `?user=` at face value, so ANY token holding
  // `owlery:read` could open ANY child's post. A bound token acts strictly as
  // its own person. (Correction, finding H: an earlier version of this comment
  // claimed the module has no Keeper branch — it does, in `readableBy`'s raw
  // role query, which is why `mayHearVoice` runs that clause verbatim. The
  // agent lane still never widens: a Keeper-bound token gets exactly the
  // Keeper's own reach, nothing more.)
  return agentPerson(ctx.db, ctx.actor, ctx.url.searchParams.get('user'));
}

function publicPanel(ctx: ViewCtx) {
  const atIso = ctx.today.toISOString();
  const flights = ctx.db
    // guests: filtered by helper: guest identities are visible only to their own viewer
    .query<{ id: string | null; to: string }, [string]>(
      `SELECT recipient.id, CASE WHEN l.audience = 'everyone' THEN 'Everyone' ELSE recipient.name END AS "to"
         FROM owlery_letters l
         LEFT JOIN users recipient ON recipient.id = l.audience
        WHERE l.deliver_at > ?
        ORDER BY l.deliver_at`,
    )
    .all(atIso)
    .filter((row) => guestVisible(ctx.db, row.id, null))
    .map(({ id, to }) => ({ to: id ? nameFor(ctx.db, id, to, null) : to }));
  const since = new Date(ctx.today.getTime() - 7 * 86_400_000).toISOString();
  const broadcasts = ctx.db
    // guests: filtered by helper: guest identities are visible only to their own viewer
    .query<
      {
        sender_id: string;
        sender: string;
        body_text: string | null;
        ink_json: string | null;
        stamps_json: string | null;
        objects_json: string | null;
        carried_by: string;
        deliver_at: string;
        id: string;
      },
      [string, string]
    >(
      `SELECT l.id, sender_user.id AS sender_id, sender_user.name AS sender, l.body_text, l.ink_json, l.stamps_json, l.objects_json,
              o.name AS carried_by, l.deliver_at
         FROM owlery_letters l
         JOIN users sender_user ON sender_user.id = l.sender
         JOIN owlery_owls o ON o.user_id = l.sender
        WHERE l.audience = 'everyone'
          AND l.deliver_at <= ?
          AND l.sent_at >= ?
        ORDER BY l.deliver_at DESC
        LIMIT 3`,
    )
    .all(atIso, since)
    .filter((row) => guestVisible(ctx.db, row.sender_id, null))
    .map((row) => ({ ...row, reactions: reactionsTo(ctx.db, row.id, null) }))
    .map((row) => ({
      sender: nameFor(ctx.db, row.sender_id, row.sender, null),
      body_text: row.body_text,
      ink: storedJson<LetterInk>(row.ink_json),
      stamps: storedJson<LetterStamps>(row.stamps_json),
      ...(row.objects_json ? { objects: storedJson<LetterObjects>(row.objects_json) } : {}),
      carried_by: row.carried_by,
      day: dayKey(new Date(row.deliver_at)),
      // Names only, like the rest of the wall: no ids.
      ...(row.reactions.length ? { reactions: row.reactions.map(({ name, reaction }) => ({ name, reaction })) } : {}),
    }));
  // The family's note board (note.ts, run ISA wall-kit F6): the home board shows it small.
  return { flights, broadcasts, note: noteView(ctx.db) };
}

export const owlery: BurrowModule = {
  id: 'owlery',
  title: 'The Owlery',
  nav: { label: 'The Owlery', glyph: '✉', href: '/owlery', order: 40 },

  migrations: [
    { name: 'owlery/001_schema.sql', sql: readFileSync(join(import.meta.dir, 'schema.sql'), 'utf8') },
    {
      name: 'owlery/002_objects.sql',
      sql: readFileSync(join(import.meta.dir, '002_objects.sql'), 'utf8'),
    },
    {
      name: 'owlery/003_care.sql',
      sql: readFileSync(join(import.meta.dir, '003_care.sql'), 'utf8'),
    },
    // The family's note board on the kitchen wall (note.ts; the name lane E holds in reserved-migrations.ts).
    {
      name: 'owlery/004_note.sql',
      sql: readFileSync(join(import.meta.dir, '004_note.sql'), 'utf8'),
    },
    // One-tap reactions to a letter (reactions.ts).
    {
      name: 'owlery/005_reactions.sql',
      sql: readFileSync(join(import.meta.dir, '005_reactions.sql'), 'utf8'),
    },
  ],

  routes: [
    {
      method: 'GET',
      path: '/mailbox',
      scope: 'owlery:read',
      handler: (ctx) => mailbox(ctx.db, mine(ctx), new Date()),
    },
    {
      method: 'GET',
      path: '/outbox',
      scope: 'owlery:read',
      handler: (ctx) =>
        outbox(ctx.db, mine(ctx), ctx.url.searchParams.get('to'), new Date()),
    },
    {
      method: 'GET',
      path: '/chest',
      scope: 'owlery:read',
      handler: (ctx) =>
        chest(ctx.db, mine(ctx), ctx.url.searchParams.get('with'), new Date()),
    },
    {
      method: 'GET',
      path: '/letters/:id',
      scope: 'owlery:read',
      handler: (ctx) => {
        const me = mine(ctx);
        const row = oneLetter(ctx.db, me, ctx.params.id!, new Date());
        if (!row) throw notFound('no such letter');
        return serializeLetter(ctx.db, row, me);
      },
    },
    {
      // When each reader's next slip prints, for the composer's "print it too". A guest has no owl and is told of nobody.
      method: 'GET',
      path: '/slips',
      scope: 'owlery:read',
      handler: async (ctx) => {
        const me = mine(ctx);
        // guests: returns no other person's name: identity or authorization lookup
        const role = ctx.db.query<{ role: string }, [string]>('SELECT role FROM users WHERE id = ?').get(me)?.role;
        if (!role || role === 'guest') return { people: [] };
        return { people: (await notePeople(ctx.db, new Date(), homeAssistantHelper)).filter((person) => person.user_id !== me) };
      },
    },
    {
      method: 'POST',
      path: '/letters',
      scope: 'owlery:write',
      handler: async (ctx) => {
        const me = mine(ctx);
        const { print, ...letter } = (await ctx.body<NewLetter & { print?: unknown }>()) ?? {};
        if (print !== undefined && typeof print !== 'boolean') throw badRequest('print is true or false');
        const at = new Date();
        const id = ctx.db.transaction(() => {
          const sent = sendLetter(ctx.db, me, letter, at);
          if (print) printSent(ctx.db, sent, at);
          audit(ctx.db, ctx.actor, 'owlery.letter.send', sent, { sender: me, ...(print ? { print: true } : {}) });
          return sent;
        }).immediate();
        notifyOwlFlight(me);
        return { id };
      },
    },
    {
      method: 'POST',
      path: '/letters/:id/open',
      scope: 'owlery:write',
      handler: (ctx) => {
        const me = mine(ctx);
        const opened = openLetter(ctx.db, me, ctx.params.id!);
        audit(ctx.db, ctx.actor, 'owlery.letter.open', ctx.params.id!, { user: me, opened });
        return { ok: true };
      },
    },
    {
      // One tap in place of writing back: `reaction` is one of shared/letter-reactions.ts, or null to take it back.
      method: 'POST',
      path: '/letters/:id/reaction',
      scope: 'owlery:write',
      handler: async (ctx) => {
        const me = mine(ctx);
        const id = ctx.params.id!;
        const reaction = (await ctx.body<{ reaction?: unknown }>())?.reaction;
        const at = new Date();
        return ctx.db.transaction(() => {
          react(ctx.db, me, id, reaction, at);
          audit(ctx.db, ctx.actor, 'owlery.letter.react', id, { user: me, reaction });
          return serializeLetter(ctx.db, oneLetter(ctx.db, me, id, at)!, me, at);
        }).immediate();
      },
    },
    {
      // The writer has been shown the reactions to their letters, so they are no longer news.
      method: 'POST',
      path: '/reactions/seen',
      scope: 'owlery:write',
      handler: async (ctx) => {
        const me = mine(ctx);
        const through = (await ctx.body<{ through?: unknown }>())?.through;
        return ctx.db.transaction(() => {
          const seen = seeReactions(ctx.db, me, through);
          audit(ctx.db, ctx.actor, 'owlery.reactions.seen', me, { seen });
          return { ok: true };
        }).immediate();
      },
    },
    {
      method: 'POST',
      path: '/owl',
      scope: 'owlery:write',
      handler: async (ctx) => {
        const me = mine(ctx);
        const body = await ctx.body<{ portrait?: unknown; name?: unknown }>();
        const owl = claimOwl(ctx.db, me, body?.portrait as number, body?.name as string);
        audit(ctx.db, ctx.actor, 'owlery.owl.claim', me, { user: me });
        return { owl };
      },
    },
    {
      method: 'PATCH',
      path: '/owl/:userId',
      scope: 'owlery:write',
      admin: true,
      handler: async (ctx) => {
        const result = editOwl(
          ctx.db,
          ctx.params.userId!,
          (await ctx.body<{ portrait?: unknown; name?: unknown }>()) ?? {},
        );
        audit(ctx.db, ctx.actor, 'owlery.owl.edit', ctx.params.userId!, result.changed);
        return { owl: result.owl };
      },
    },
    {
      method: 'POST',
      path: '/owl/feed',
      scope: 'owlery:write',
      handler: (ctx) => {
        const userId = mine(ctx);
        const at = new Date();
        return ctx.db.transaction(() => {
          const { feeds } = feedOwl(ctx.db, userId, at);
          audit(ctx.db, ctx.actor, 'owlery.owl.feed', userId, { feeds });
          return { care: careFor(ctx.db, userId, at) };
        }).immediate();
      },
    },
    {
      method: 'POST',
      path: '/owl/preen',
      scope: 'owlery:write',
      handler: (ctx) => {
        const userId = mine(ctx);
        const at = new Date();
        return ctx.db.transaction(() => {
          const { preens } = preenOwl(ctx.db, userId, at);
          audit(ctx.db, ctx.actor, 'owlery.owl.preen', userId, { preens });
          return { care: careFor(ctx.db, userId, at) };
        }).immediate();
      },
    },
    {
      method: 'GET',
      path: '/owls',
      scope: 'owlery:read',
      handler: (ctx) => {
        mine(ctx);
        const at = new Date();
        return { owls: allOwls(ctx.db, at) };
      },
    },
    // A parent's phone: the note board's last cleared note, brought back for a day (note.ts).
    ...NOTE_ROUTES,
  ],

  widget: (ctx: ViewCtx) => ({
    sealed:
      ctx.db
        .query<{ n: number }, [string, string]>(
          `SELECT COUNT(*) AS n
             FROM owlery_letters
            WHERE audience = ?
              AND deliver_at <= ?
              AND opened_at IS NULL`,
        )
        .get(ctx.userId, ctx.today.toISOString())?.n ?? 0,
  }),

  panel: publicPanel,
  // The note board's own login-free routes: read it, and the wall's writes (note.ts).
  panelApi: notePanelApi,

  exportContent: (db) => [...exportOwlery(db), exportReactions(db), ...exportNote(db)],
  restore: (db, files, people) => {
    restoreOwlery(db, files, people);
    restoreReactions(db, files, people);
    restoreNote(db, files);
  },
};
