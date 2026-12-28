import { byRow, letterRow, rowTop } from '../../../shared/letter-rows.ts';
import { byKids } from '../words.ts';
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  api,
  isRefusal,
  type InkStroke,
  type LetterInk,
  type Letter,
  type LetterObject,
  type LetterStamp,
  type NotePerson,
  type Mailbox,
  type Owl,
  type OwlCare,
  type OutboxLetter,
  type Person,
  type PositionedStamp,
  type PositionedText,
} from '../api.ts';
import { kept } from '../kept.ts';
import { forgetOpened, initialOpened, replaceAddress, useOpened } from '../navigation.ts';
import { saysGone } from '../read-failure.ts';
import { Masthead, SHORT_DATE } from '../ui.tsx';
import { Icon } from '../icons.tsx';
import { LetterReactions, ReactionMarks, ReactionNews } from './LetterReactions.tsx';
// The ink pad's pure rules live in one file, shared with the family's note on the kitchen wall (wall/note/).
import {
  beginInkGesture,
  moveInkGesture,
  normalizeInkPoint,
  type InkBounds,
  type PointerPosition,
} from './owlery-ink.ts';
export {
  addInkPoint,
  beginInkGesture,
  beginInkStroke,
  moveInkGesture,
  normalizeInkPoint,
  type InkGesture,
} from './owlery-ink.ts';

type OwleryView = 'mailbox' | 'compose' | 'letter' | 'chest' | 'outbox' | 'claim';
/** The letter being read, and what breaking its seal answered (null while it is still sealed). Memory only. */
type OwleryReading = { readonly letter: Letter; readonly opened: Letter | null };
/** The opened levels' identities (O01 to O04, fix7): a letter's id; a reply's recipient ('' for a new letter). */
type OwleryLetterLevel = string;
type OwleryComposeLevel = string;
type LetterLayerSource = Pick<
  Letter,
  'body_text' | 'ink' | 'stamps' | 'objects' | 'voice'
>;
type OwlCareState = Pick<OwlCare, 'resting' | 'hungry' | 'ruffled'>;

export function owlerySenderName(sender: string, roster: ReadonlyMap<string, Pick<Person, 'name'>>) {
  return roster.get(sender)?.name ?? (sender || 'Someone');
}

export function owleryAudienceName(audience: string, roster: ReadonlyMap<string, Pick<Person, 'name'>>) {
  return audience === 'everyone' ? 'everyone' : owlerySenderName(audience, roster);
}

export function owleryCarrierName(carrier: string | null) {
  return carrier ?? 'an owl';
}

export function owlRingState(
  care: OwlCareState | null,
): '' | 'hungry' | 'ruffled' | 'hungry ruffled' {
  if (!care || care.resting) return '';
  if (care.hungry && care.ruffled) return 'hungry ruffled';
  if (care.hungry) return 'hungry';
  if (care.ruffled) return 'ruffled';
  return '';
}

export function owlCornerCopy(care: OwlCareState, owlName: string) {
  const status = care.resting
    ? `${owlName} is resting`
    : care.hungry && care.ruffled
      ? `${owlName} is hungry and needs brushing`
      : care.hungry
        ? `${owlName} is hungry`
        : care.ruffled
          ? `${owlName} needs brushing`
          : `${owlName} is happy`;

  return {
    status,
    feedLabel: `Give ${owlName} a treat`,
    preenLabel: `Brush ${owlName}`,
    small:
      !care.resting && !care.hungry && !care.ruffled
        ? `You can still give ${owlName} a treat or a brush.`
        : null,
  };
}

/** One normalized view of a letter's independent layers, reusable by chest and sealed views. */
export function letterLayers(letter: LetterLayerSource) {
  return {
    text: letter.body_text,
    inkLines:
      letter.ink?.strokes.map((stroke) =>
        stroke.p.map(([x, y]) => `${x},${y}`).join(' '),
      ) ?? [],
    stamps: letter.stamps?.placed ?? [],
    voice: letter.voice,
  };
}

export function voiceLength(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

const STAMP_GLYPHS = ['★', '❤', '✿', '☀', '♕', '✦'] as const;
const MAX_POSITIONED_STAMPS = 10;
const MAX_POSITIONED_TEXTS = 8;
const MAX_POSITIONED_TEXT_LENGTH = 2_000;

type DraftVoice = { media_id: string; seconds: number };
type StampGhost = { clientX: number; clientY: number };
type CanvasObjectKind = 'stamp' | 'text';
type InkGroupBounds = { x: number; y: number; width: number; height: number };
type CanvasObjectExtent = {
  left: number;
  right: number;
  top: number;
  bottom: number;
};
type InkHandlePlacement = {
  horizontal: 'left' | 'right';
  horizontalInset: number;
  vertical: 'top' | 'bottom';
  verticalInset: number;
  width: number;
  height: number;
};

const EMPTY_CANVAS_EXTENT: CanvasObjectExtent = {
  left: 0,
  right: 0,
  top: 0,
  bottom: 0,
};

export function canvasArrowDelta(key: string): [number, number] | null {
  const moves: Record<string, [number, number]> = {
    ArrowLeft: [-25, 0],
    ArrowRight: [25, 0],
    ArrowUp: [0, -25],
    ArrowDown: [0, 25],
  };
  return moves[key] ?? null;
}

export function canvasLayer(
  kind: CanvasObjectKind | 'ink',
  order = 0,
): number {
  return kind === 'ink' ? 2 : 10 + Math.max(0, order);
}

export function positionedPixels(
  object: Pick<LetterObject, 'x' | 'y'>,
  width: number,
  height: number,
): [number, number] {
  return [(object.x / 1000) * width, (object.y / 1000) * height];
}

/** Where placed words are down the page: `top` for any browser, and `--ow-y` for the rule they sit on (owlery-canvas.css). */
function wordsTop(y: number): CSSProperties {
  return { top: `${y / 10}%`, '--ow-y': `${y / 10}%` } as CSSProperties;
}

export function movePositionedObject<T extends LetterObject>(
  object: T,
  delta: [number, number],
  extent: CanvasObjectExtent = EMPTY_CANVAS_EXTENT,
): T {
  const minX = Math.max(0, Math.min(1000, extent.left));
  const maxX = Math.max(minX, Math.min(1000, 1000 - extent.right));
  const minY = Math.max(0, Math.min(1000, extent.top));
  const maxY = Math.max(minY, Math.min(1000, 1000 - extent.bottom));
  return {
    ...object,
    x: Math.max(minX, Math.min(maxX, Math.round(object.x + delta[0]))),
    y: Math.max(minY, Math.min(maxY, Math.round(object.y + delta[1]))),
  };
}

export function renderedObjectExtent(
  parchment: InkBounds,
  rendered: InkBounds,
  object: Pick<LetterObject, 'x' | 'y'>,
): CanvasObjectExtent {
  if (parchment.width <= 0 || parchment.height <= 0) {
    return EMPTY_CANVAS_EXTENT;
  }
  const anchorX = parchment.left + (object.x / 1000) * parchment.width;
  const anchorY = parchment.top + (object.y / 1000) * parchment.height;
  return {
    left: Math.max(0, Math.round(((anchorX - rendered.left) / parchment.width) * 1000)),
    right: Math.max(
      0,
      Math.round(((rendered.left + rendered.width - anchorX) / parchment.width) * 1000),
    ),
    top: Math.max(0, Math.round(((anchorY - rendered.top) / parchment.height) * 1000)),
    bottom: Math.max(
      0,
      Math.round(((rendered.top + rendered.height - anchorY) / parchment.height) * 1000),
    ),
  };
}

export function moveInkGroup(
  ink: LetterInk,
  delta: [number, number],
): LetterInk {
  const current = ink.offset ?? [0, 0];
  const points = ink.strokes.flatMap((stroke) => stroke.p);
  if (points.length === 0) return ink;
  const minX = Math.min(...points.map(([x]) => x));
  const maxX = Math.max(...points.map(([x]) => x));
  const minY = Math.min(...points.map(([, y]) => y));
  const maxY = Math.max(...points.map(([, y]) => y));
  const offset: [number, number] = [
    Math.max(-minX, Math.min(1000 - maxX, Math.round(current[0] + delta[0]))),
    Math.max(-minY, Math.min(1000 - maxY, Math.round(current[1] + delta[1]))),
  ];
  return {
    strokes: ink.strokes,
    ...(offset[0] === 0 && offset[1] === 0 ? {} : { offset }),
  };
}

export function inkGroupBounds(
  strokes: readonly InkStroke[],
  offset: [number, number] = [0, 0],
): InkGroupBounds | null {
  const points = strokes.flatMap((stroke) => stroke.p);
  if (points.length === 0) return null;
  const xs = points.map(([x]) => x + offset[0]);
  const ys = points.map(([, y]) => y + offset[1]);
  const padding = 32;
  const left = Math.max(0, Math.min(...xs) - padding);
  const top = Math.max(0, Math.min(...ys) - padding);
  const right = Math.min(1000, Math.max(...xs) + padding);
  const bottom = Math.min(1000, Math.max(...ys) + padding);
  return {
    x: left,
    y: top,
    width: Math.max(64, right - left),
    height: Math.max(64, bottom - top),
  };
}

/** The box a drag keeps on the paper. Words draw up to a line above their stored place, so theirs is measured from it. */
export function dragBounds(
  parchment: InkBounds,
  rendered: InkBounds,
  target: { kind: CanvasObjectKind; origin: Pick<LetterObject, 'x' | 'y'> },
): InkBounds {
  if (target.kind !== 'text') return rendered;
  return {
    left: rendered.left,
    top: parchment.top + (target.origin.y / 1000) * parchment.height,
    width: rendered.width,
    height: rendered.height,
  };
}

/** One press of an arrow key: words go up or down by a whole line of the paper, or they would seem not to move. */
export function canvasKeyDelta(
  kind: CanvasObjectKind,
  delta: [number, number],
  y: number,
): [number, number] {
  if (kind !== 'text' || delta[1] === 0) return delta;
  return [delta[0], rowTop(letterRow(y) + Math.sign(delta[1])) - y];
}

export function inkHandlePlacement(bounds: InkGroupBounds): InkHandlePlacement {
  const horizontal = bounds.x + bounds.width / 2 <= 500 ? 'left' : 'right';
  const vertical = bounds.y + bounds.height / 2 <= 500 ? 'top' : 'bottom';
  return {
    horizontal,
    horizontalInset:
      horizontal === 'left'
        ? Math.max(0, bounds.x)
        : Math.max(0, 1000 - bounds.x - bounds.width),
    vertical,
    verticalInset:
      vertical === 'top'
        ? Math.max(0, bounds.y)
        : Math.max(0, 1000 - bounds.y - bounds.height),
    width: Math.min(1000, bounds.width),
    height: Math.min(1000, bounds.height),
  };
}

export function composeRecipients(
  people: readonly Person[],
  meId: string,
): { id: string; name: string; glyph: string }[] {
  return [
    ...people
      .filter((person) => person.id !== meId)
      .map(({ id, name, glyph }) => ({ id, name, glyph })),
    { id: 'everyone', name: 'Everyone', glyph: '❧' },
  ];
}

export function chestPeople(
  letters: readonly Letter[],
  people: readonly Person[],
  meId: string,
): Person[] {
  const senders = new Set(letters.map((letter) => letter.sender));
  return people.filter((person) => person.id !== meId && senders.has(person.id));
}

export function initialAudience(
  people: readonly Person[],
  meId: string,
  replyTo: string | null,
): string {
  if (!replyTo) return '';
  return composeRecipients(people, meId).some((person) => person.id === replyTo)
    ? replyTo
    : '';
}

/** A card may pre-address only a real, different member of this household. */
export function requestedRecipient(
  search: string,
  people: readonly Person[],
  meId: string,
): string | null {
  const requested = new URLSearchParams(search).get('to');
  if (!requested || requested === meId) return null;
  return people.some((person) => person.id === requested) ? requested : null;
}

export function positionedTextAcceptsGrowth(
  text: string,
  top: number,
  nextHeight: number,
  parchmentHeight: number,
): boolean {
  return (
    text.length <= MAX_POSITIONED_TEXT_LENGTH &&
    Number.isFinite(top) &&
    top >= 0 &&
    Number.isFinite(nextHeight) &&
    nextHeight > 0 &&
    Number.isFinite(parchmentHeight) &&
    parchmentHeight > 0 &&
    top + nextHeight <= parchmentHeight
  );
}

export function createPositionedTextBox(
  boxes: readonly PositionedText[],
  point: [number, number],
  id: string,
  /** How many lines each box's words take, by box id; one when not given. */
  lines: ReadonlyMap<string, number> = new Map(),
): PositionedText[] {
  if (boxes.length >= MAX_POSITIONED_TEXTS) return boxes as PositionedText[];
  // Boxes are wide enough to share part of any line, so a new one goes on the nearest free line: below, else above.
  let y = Math.max(30, Math.min(720, point[1]));
  const taken = new Set(boxes.flatMap((box) =>
    Array.from({ length: lines.get(box.id) ?? 1 }, (_, line) => letterRow(box.y) + line)));
  const tapped = letterRow(y);
  if (taken.has(tapped)) {
    const last = letterRow(720);
    const rows = [
      ...Array.from({ length: Math.max(0, last - tapped) }, (_, i) => tapped + 1 + i),
      ...Array.from({ length: tapped }, (_, i) => tapped - 1 - i),
    ];
    const free = rows.find((row) => !taken.has(row));
    if (free === undefined) return boxes as PositionedText[];
    y = Math.max(30, rowTop(free));
  }
  return [
    ...boxes,
    {
      id,
      type: 'text',
      x: Math.max(350, Math.min(650, point[0])),
      y,
      text: '',
    },
  ];
}

export function positionedTextReadingOrder(
  objects: readonly LetterObject[],
): PositionedText[] {
  return objects
    .filter((object): object is PositionedText => object.type === 'text')
    .sort(byRow);
}

export function positionedTextBodyText(boxes: readonly PositionedText[]): string {
  return positionedTextReadingOrder(boxes)
    .filter((box) => box.text.trim())
    .map((box) => box.text.trim())
    .join('\n\n');
}


export function placeStamp(stamps: readonly LetterStamp[], glyph: string): LetterStamp[] {
  if (!STAMP_GLYPHS.includes(glyph as (typeof STAMP_GLYPHS)[number])) {
    return stamps as LetterStamp[];
  }
  const occupied = new Set(stamps.map((stamp) => stamp.slot));
  const slot = [0, 1, 2, 3].find((candidate) => !occupied.has(candidate));
  return slot === undefined
    ? (stamps as LetterStamp[])
    : [...stamps, { g: glyph, slot }];
}

export function removeStamp(
  stamps: readonly LetterStamp[],
  slot: number,
): LetterStamp[] {
  return stamps.filter((stamp) => stamp.slot !== slot);
}

export function toggleCarriedStamp(
  carried: string | null,
  glyph: string,
  placedCount: number,
): string | null {
  if (
    !STAMP_GLYPHS.includes(glyph as (typeof STAMP_GLYPHS)[number]) ||
    placedCount >= MAX_POSITIONED_STAMPS
  ) {
    return null;
  }
  return carried === glyph ? null : glyph;
}

export function shouldPutDownCarriedStamp(
  targetInParchment: boolean,
  targetIsStampChoice: boolean,
): boolean {
  return !targetInParchment && !targetIsStampChoice;
}

export function placePositionedStamp(
  stamps: readonly PositionedStamp[],
  glyph: string,
  point: [number, number],
  id: string,
): PositionedStamp[] {
  if (
    stamps.length >= MAX_POSITIONED_STAMPS ||
    !STAMP_GLYPHS.includes(glyph as (typeof STAMP_GLYPHS)[number])
  ) {
    return stamps as PositionedStamp[];
  }
  return [
    ...stamps,
    { id, type: 'stamp', x: point[0], y: point[1], g: glyph, rotation: 7 },
  ];
}

export function removePositionedStamp(
  stamps: readonly PositionedStamp[],
  id: string,
): PositionedStamp[] {
  return stamps.filter((stamp) => stamp.id !== id);
}

export function canSendDraft(
  audience: string,
  text: string,
  strokes: readonly InkStroke[],
  _stamps: readonly unknown[],
  voice: DraftVoice | null,
): boolean {
  return !!audience && (!!text.trim() || strokes.length > 0 || voice !== null);
}

export function composePayload(
  audience: string,
  text: string,
  strokes: readonly InkStroke[],
  stamps: readonly LetterStamp[],
  voice: DraftVoice | null,
  objects: readonly LetterObject[] = [],
  inkOffset: [number, number] = [0, 0],
  print = false,
): Parameters<typeof api.sendLetter>[0] {
  const payload: Parameters<typeof api.sendLetter>[0] = { audience };
  const serializedObjects = objects.flatMap((object): LetterObject[] => {
    if (object.type !== 'text') return [object];
    const trimmed = object.text.trim();
    return trimmed ? [{ ...object, text: trimmed }] : [];
  });
  const objectWords = positionedTextBodyText(
    serializedObjects.filter((object): object is PositionedText => object.type === 'text'),
  );
  const words = objectWords || text.trim();
  if (words) payload.body_text = words;
  if (strokes.length > 0) {
    payload.ink_json = JSON.stringify({
      strokes,
      ...(inkOffset[0] === 0 && inkOffset[1] === 0 ? {} : { offset: inkOffset }),
    });
  }
  if (stamps.length > 0) payload.stamps_json = JSON.stringify({ placed: stamps });
  if (serializedObjects.length > 0) {
    payload.objects_json = JSON.stringify({ objects: serializedObjects });
  }
  if (voice) {
    payload.voice_media_id = voice.media_id;
    payload.voice_seconds = voice.seconds;
  }
  // A voice alone cannot be printed, however the box was left.
  if (print && canPrintDraft(words, strokes)) payload.print = true;
  return payload;
}

/** Whether a draft holds anything paper can: words or a drawing. */
export function canPrintDraft(text: string, strokes: readonly InkStroke[]): boolean {
  return !!text.trim() || strokes.length > 0;
}

/** What the slip's printer has letters for, once accents are dropped (server/printer/receipt.ts `asciiOnly`). */
const NO_PRINT = /[^\t\r\n -~\u0300-\u036f\u200d\ufe0e\ufe0f‘’‚′“”„″–—−…·•°\u00a0⁄ßæÆøØ]/u;

/** The line under "Print it too": `line` is printWords' own; the rest is what this draft would lose on paper. */
export function printHint(line: string, text: string, strokes: readonly InkStroke[], voice: DraftVoice | null): string {
  if (voice && !canPrintDraft(text, strokes)) return "A voice can't be printed. Add words or a drawing to print this letter.";
  return [
    line,
    'Anyone at the printer can read it.',
    ...(NO_PRINT.test(text.normalize('NFKD')) ? ['Emoji and some alphabets print as ?, and can be read in the Owlery.'] : []),
    ...(voice ? ['Your voice stays in the Owlery.'] : []),
  ].join(' ');
}

/** Under "Print it too": when the reader's slip prints, or what happens while it is off. Null when nobody it is for can be printed for. */
export function printWords(audience: string, slips: readonly NotePerson[]): string | null {
  if (audience === 'everyone') return slips.length ? 'A copy for each of them, on their next morning slip.' : null;
  const reader = slips.find((person) => person.user_id === audience);
  if (!reader) return null;
  if (!reader.next) return `${reader.name}'s morning slip is off, so it waits for the first one after it's turned on.`;
  if (reader.next.day === 'waiting') return `${reader.name}'s slip is waiting for the printer now, and it prints on that one.`;
  return `${reader.name}'s next one prints ${reader.next.day} at ${reader.next.time}.`;
}

export function voiceCountdown(elapsedSeconds: number): string | null {
  const elapsed = Math.max(0, Math.floor(elapsedSeconds));
  return elapsed < 50 ? null : voiceLength(Math.max(0, 60 - elapsed));
}

export type RecorderLifecycle = {
  generation: number;
  phase: 'recording' | 'stopping';
  discarded: boolean;
};

export function requestRecorderStop(
  lifecycle: RecorderLifecycle,
  discard: boolean,
): { lifecycle: RecorderLifecycle; shouldStop: boolean } {
  return {
    lifecycle: {
      ...lifecycle,
      phase: 'stopping',
      discarded: lifecycle.discarded || discard,
    },
    shouldStop: lifecycle.phase === 'recording',
  };
}

export function recorderCanStart(lifecycle: RecorderLifecycle | null): boolean {
  return lifecycle === null;
}

export function recorderCanRequest(
  requesting: boolean,
  uploading: boolean,
  lifecycle: RecorderLifecycle | null,
): boolean {
  return !requesting && !uploading && recorderCanStart(lifecycle);
}

export function recorderCompletionOwns(
  activeGeneration: number | null,
  completingGeneration: number,
): boolean {
  return activeGeneration === completingGeneration;
}

type RecordingSession = {
  lifecycle: RecorderLifecycle;
  recorder: MediaRecorder;
  stream: MediaStream;
  chunks: Blob[];
  interval: ReturnType<typeof setInterval> | null;
  hardStop: ReturnType<typeof setTimeout> | null;
  startedAt: number;
  finalized: boolean;
};

type CanvasDragTarget =
  | { kind: 'stamp'; id: string; origin: PositionedStamp }
  | { kind: 'text'; id: string; origin: PositionedText }
  | { kind: 'ink'; origin: LetterInk };

type CanvasDragSession = {
  pointerId: number;
  target: CanvasDragTarget;
  start: [number, number];
  parchmentBounds: InkBounds;
  extent: CanvasObjectExtent;
  active: boolean;
  holdTimer: ReturnType<typeof setTimeout> | null;
};

function OwlPortrait({ portrait }: { portrait: Owl['portrait'] }) {
  let drawing: ReactNode;

  if (portrait === 1) {
    drawing = (
      <>
        <path d="M16 34 q0 -22 16 -22 q16 0 16 22 q0 20 -16 20 q-16 0 -16 -20 z" />
        <path d="M32 19 q9 -2 11 7 q2 10 -11 17 q-13 -7 -11 -17 q2 -9 11 -7 z" />
        <circle cx="26" cy="30" r="1.7" fill="currentColor" stroke="none" />
        <circle cx="38" cy="30" r="1.7" fill="currentColor" stroke="none" />
        <path d="M32 33 l-1.8 3.4 h3.6 z" />
        <path d="M27 50 q2.5 2.4 5 0 M32 50 q2.5 2.4 5 0" />
      </>
    );
  } else if (portrait === 2) {
    drawing = (
      <>
        <path d="M15 35 q0 -23 17 -23 q17 0 17 23 q0 19 -17 19 q-17 0 -17 -19 z" />
        <circle cx="25" cy="29" r="6.5" />
        <circle cx="39" cy="29" r="6.5" />
        <circle cx="25" cy="29" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="39" cy="29" r="1.6" fill="currentColor" stroke="none" />
        <path d="M32 33 l-2.6 4.4 h5.2 z" />
        <path d="M24 45 q3 3 6 0 M34 45 q3 3 6 0" />
        <path d="M27 54 v4 M37 54 v4" />
      </>
    );
  } else if (portrait === 3) {
    drawing = (
      <>
        <path d="M17 35 q-2 -21 15 -23 q17 2 15 23 q2 17 -15 19 q-17 -2 -15 -19 z" />
        <path d="M21 15 l-4 -8 9 5 z M43 15 l4 -8 -9 5 z" />
        <path d="M19 25 l10 -3 M45 25 l-10 -3" />
        <circle cx="25" cy="31" r="5.5" />
        <circle cx="39" cy="31" r="5.5" />
        <circle cx="25" cy="31" r="1.5" fill="currentColor" stroke="none" />
        <circle cx="39" cy="31" r="1.5" fill="currentColor" stroke="none" />
        <path d="M32 34 l-2.4 4 h4.8 z" />
        <path d="M25 45 q3 3 6 0 M33 45 q3 3 6 0" />
      </>
    );
  } else {
    drawing = (
      <>
        <path d="M15 35 q0 -23 17 -23 q17 0 17 23 q0 19 -17 19 q-17 0 -17 -19 z" />
        <path d="M21 29 q3.5 3.5 7 0 M36 29 q3.5 3.5 7 0" />
        <path d="M32 33 l-2.4 4.2 h4.8 z" />
        <path d="M23 44 q3 3 6 0 M33 44 q3 3 6 0" />
        <path d="M27 54 v4 M37 54 v4" />
      </>
    );
  }

  return (
    <>
      <svg
        viewBox="0 0 64 64"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {drawing}
      </svg>
    </>
  );
}

export function FlyingOwl() {
  return (
    <>
    <svg
      className="ow-fly"
      viewBox="0 0 88 44"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <ellipse cx="46" cy="23" rx="13" ry="7.5" />
      <circle cx="62" cy="16" r="6.2" />
      <path d="M58 11 l-1.5 -4.5 4 2 z M65 10.5 l3 -3.8 .5 4.4 z" />
      <circle cx="63" cy="15" r="2.1" />
      <circle cx="63" cy="15" r="1" fill="currentColor" stroke="none" />
      <path d="M68.5 17.5 l4 1.2 -4 1.6" />
      <path d="M44 17 q-8 -13 -24 -11 q11 5 16 13" />
      <path d="M40 29 q-9 7 -19 7 q9 2 17 -2" />
      <rect x="50" y="30" width="11" height="8" rx="1" />
      <path d="M50 30 l5.5 4 5.5 -4" />
    </svg>
    </>
  );
}

export function postDay(value: string): string {
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value);
  if (Number.isNaN(date.getTime())) return '';
  return date
    .toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
    .replace(',', '');
}

function postHour(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const hour = date.getHours();
  if (hour === 0) return 'midnight';
  if (hour === 12) return 'noon';
  const words = [
    'twelve',
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'eight',
    'nine',
    'ten',
    'eleven',
  ];
  const clock = words[hour % 12];
  const part =
    hour < 12
      ? 'in the morning'
      : hour < 17
        ? 'in the afternoon'
        : hour < 21
          ? 'in the evening'
          : 'at night';
  return `${clock} ${part}`;
}

export function LayeredLetter({
  letter,
  from,
  className = 'ow-bcast-letter',
}: {
  letter: LetterLayerSource;
  from: string;
  className?: string;
}) {
  const layers = letterLayers(letter);
  const positioned = letter.objects?.objects ?? [];
  const inkOffset = letter.ink?.offset ?? [0, 0];
  const positionedOrder = new Map(
    positioned.map((object, index) => [object.id, index] as const),
  );
  const positionedTexts = positionedTextReadingOrder(positioned);
  const positionedStamps = positioned.filter(
    (object): object is PositionedStamp => object.type === 'stamp',
  );
  const drawsPositioned =
    positioned.length > 0 || inkOffset[0] !== 0 || inkOffset[1] !== 0;
  const hasPositionedText = positioned.some((object) => object.type === 'text');
  const hasParchment =
    layers.text !== null ||
    layers.inkLines.length > 0 ||
    layers.stamps.length > 0 ||
    positioned.length > 0;
  if (!hasParchment) return null;

  if (drawsPositioned) {
    return (
      <div className={`${className} ow-positioned-reader${hasPositionedText ? ' ow-placed-words' : ''}`}>
        {!hasPositionedText && layers.text ? (
          <p className="ow-message">{layers.text}</p>
        ) : null}
        {layers.inkLines.length > 0 ? (
          <svg
            className="ow-ink"
            viewBox="0 0 1000 1000"
            preserveAspectRatio="none"
            aria-label={`A drawing from ${from}`}
          >
            <g transform={`translate(${inkOffset[0]} ${inkOffset[1]})`}>
              {layers.inkLines.map((points, index) => (
                <polyline key={`${from}-stroke-${index}`} points={points} />
              ))}
            </g>
          </svg>
        ) : null}
        {layers.stamps.map((stamp) => (
          <span
            className={`ow-pressed ow-slot-${stamp.slot}`}
            key={`${stamp.slot}-${stamp.g}`}
            aria-hidden="true"
          >
            {stamp.g}
          </span>
        ))}
        {positionedStamps.map((stamp) => (
          <span
            className="ow-pressed ow-positioned-reader-stamp"
            key={stamp.id}
            style={{
              left: `${stamp.x / 10}%`,
              top: `${stamp.y / 10}%`,
              zIndex: canvasLayer('stamp', positionedOrder.get(stamp.id) ?? 0),
              transform: `translate(-50%, -50%) rotate(${stamp.rotation ?? 0}deg)`,
            }}
            aria-hidden="true"
          >
            {stamp.g}
          </span>
        ))}
        {positionedTexts.map((object) => (
          <p
            className="ow-positioned-reader-text"
            key={object.id}
            style={{
              left: `${object.x / 10}%`,
              ...wordsTop(object.y),
              zIndex: canvasLayer('text', positionedOrder.get(object.id) ?? 0),
            }}
          >
            {object.text}
          </p>
        ))}
      </div>
    );
  }

  return (
    <div className={className}>
      {layers.text ? <p className="ow-message">{layers.text}</p> : null}
      {layers.inkLines.length > 0 ? (
        <svg
          className="ow-ink"
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          aria-label={`A drawing from ${from}`}
        >
          {layers.inkLines.map((points, index) => (
            <polyline key={`${from}-stroke-${index}`} points={points} />
          ))}
        </svg>
      ) : null}
      {layers.stamps.map((stamp) => (
        <span
          className={`ow-pressed ow-slot-${stamp.slot}`}
          key={`${stamp.slot}-${stamp.g}`}
          aria-hidden="true"
        >
          {stamp.g}
        </span>
      ))}
    </div>
  );
}

export function VoiceBlock({
  from,
  voice,
  also = false,
  draft = false,
  onRemove,
  removeDisabled = false,
}: {
  from: string;
  voice: NonNullable<Letter['voice']>;
  also?: boolean;
  draft?: boolean;
  onRemove?: () => void;
  removeDisabled?: boolean;
}) {
  return (
    <div className={`ow-voiceblock${draft ? ' ow-voice-draft' : ''}`}>
      <span className="ow-voicepill">
        {draft ? (
          <>🎙 Your recording · {voiceLength(voice.seconds)}</>
        ) : (
          <>▶ {also ? `${from} also sent their voice` : `${from}'s voice`} ·{' '}
            {voiceLength(voice.seconds)}</>
        )}
      </span>
      <audio
        className="ow-voice"
        controls
        preload="none"
        aria-label={draft ? 'Play your recorded voice' : `Play ${from}'s voice`}
        src={`/api/media/${voice.media_id}`}
      />
      {onRemove ? (
        <button
          className="ow-voice-remove"
          type="button"
          disabled={removeDisabled}
          onClick={onRemove}
        >
          ✕ Remove voice
        </button>
      ) : null}
    </div>
  );
}

export function VoiceToolControls({
  supported,
  recording,
  elapsed,
  disabled,
  requesting,
  uploading,
  startRecording,
  stopRecording,
}: {
  supported: boolean;
  recording: boolean;
  elapsed: number;
  disabled: boolean;
  requesting: boolean;
  uploading: boolean;
  startRecording: () => void;
  stopRecording: (discard: boolean) => void;
}) {
  if (!supported) return null;
  if (recording) {
    const countdown = voiceCountdown(elapsed);
    return (
      <span className="ow-voice-recording" role="group" aria-label="Voice recording controls">
        <button
          className="ow-tool ow-voice-finish"
          type="button"
          disabled={disabled}
          onClick={() => stopRecording(false)}
        >
          ⏹ Finish
        </button>
        <output
          className={`ow-voice-timer${countdown ? ' ow-voice-countdown' : ''}`}
          aria-label={countdown ? `Recording time, ${countdown} left` : 'Recording time'}
          aria-live={countdown ? 'polite' : 'off'}
        >
          {voiceLength(elapsed)}
          {countdown ? ` · ${countdown} left` : ''}
        </output>
        <button
          className="ow-voice-discard"
          type="button"
          disabled={disabled}
          onClick={() => stopRecording(true)}
        >
          ✕ Discard
        </button>
      </span>
    );
  }
  return (
    <button
      className="ow-tool"
      type="button"
      disabled={disabled || requesting || uploading}
      onClick={startRecording}
    >
      🎙 Voice
    </button>
  );
}

function ComposeView({
  me,
  people,
  mailbox,
  replyTo,
  back,
  sent,
  beneath = null,
}: {
  me: Person;
  people: Person[];
  mailbox: Mailbox & { owl: Owl };
  replyTo: string | null;
  back: () => void;
  sent: (mailbox: Mailbox) => Promise<void>;
  /** Words about the letter this answers when its read failed or found it gone (fix8); the draft stays as it is. */
  beneath?: string | null;
}) {
  const recipients = composeRecipients(people, me.id);
  const [audience, setAudience] = useState(() =>
    initialAudience(people, me.id, replyTo),
  );
  const [textBoxes, setTextBoxes] = useState<PositionedText[]>([]);
  const [focusedTextBoxId, setFocusedTextBoxId] = useState<string | null>(null);
  const [strokes, setStrokes] = useState<InkStroke[]>([]);
  const [inkOffset, setInkOffset] = useState<[number, number]>([0, 0]);
  const [stamps, setStamps] = useState<PositionedStamp[]>([]);
  const [carriedStamp, setCarriedStamp] = useState<string | null>(null);
  const [stampGhost, setStampGhost] = useState<StampGhost | null>(null);
  const [tool, setTool] = useState<'write' | 'draw' | 'stamp'>('write');
  const [voice, setVoice] = useState<DraftVoice | null>(null);
  const [recording, setRecording] = useState(false);
  const [voiceElapsed, setVoiceElapsed] = useState(0);
  const [requestingVoice, setRequestingVoice] = useState(false);
  const [uploadingVoice, setUploadingVoice] = useState(false);
  const [sentAwaitingMailbox, setSentAwaitingMailbox] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [slips, setSlips] = useState<readonly NotePerson[]>([]);
  const [print, setPrint] = useState(false);
  // Without an answer the letter still flies; it is only not offered on paper.
  useEffect(() => {
    let here = true;
    api.owlerySlips().then((answer) => { if (here) setSlips(answer.people); }, () => {});
    return () => { here = false; };
  }, []);
  const printLine = printWords(audience, slips);
  const draftLocked = pending || sentAwaitingMailbox;
  const text = positionedTextBodyText(textBoxes);
  const [voiceSupported] = useState(
    () =>
      typeof MediaRecorder !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function',
  );

  const pointerRef = useRef<number | null>(null);
  const parchmentRef = useRef<HTMLDivElement | null>(null);
  const inkGestureAcceptedRef = useRef(false);
  const dragSessionRef = useRef<CanvasDragSession | null>(null);
  const keyboardDrawingRef = useRef(false);
  const keyboardPointRef = useRef<[number, number]>([500, 500]);
  const sessionRef = useRef<RecordingSession | null>(null);
  const startingRecordingRef = useRef(false);
  const uploadingVoiceRef = useRef(false);
  const recordingGenerationRef = useRef(0);
  const letterSentRef = useRef(false);
  const mountedRef = useRef(true);

  function clearSessionTimers(session: RecordingSession) {
    if (session.interval !== null) {
      clearInterval(session.interval);
      session.interval = null;
    }
    if (session.hardStop !== null) {
      clearTimeout(session.hardStop);
      session.hardStop = null;
    }
  }

  function releaseSessionTracks(session: RecordingSession) {
    session.stream.getTracks().forEach((track) => track.stop());
  }

  function elapsedRecordingSeconds(session: RecordingSession): number {
    return Math.min(
      60,
      Math.max(1, Math.round((Date.now() - session.startedAt) / 1000)),
    );
  }

  async function finishRecording(session: RecordingSession) {
    if (session.finalized) return;
    session.finalized = true;

    const generation = session.lifecycle.generation;
    const seconds = elapsedRecordingSeconds(session);
    const chunks = [...session.chunks];
    session.chunks = [];
    clearSessionTimers(session);
    releaseSessionTracks(session);

    const activeGeneration = sessionRef.current?.lifecycle.generation ?? null;
    const ownsActiveCapture = recorderCompletionOwns(activeGeneration, generation);
    if (ownsActiveCapture) sessionRef.current = null;
    if (mountedRef.current && ownsActiveCapture) {
      setRecording(false);
      setVoiceElapsed(seconds);
    }
    if (!ownsActiveCapture || session.lifecycle.discarded || !mountedRef.current) return;
    if (chunks.length === 0) {
      setNotice('That recording did not work. Please record it again.');
      return;
    }

    const mime =
      session.recorder.mimeType || chunks.find((chunk) => chunk.type)?.type || 'audio/webm';
    const extension = mime.includes('mp4')
      ? 'm4a'
      : mime.includes('ogg')
        ? 'ogg'
        : mime.includes('mpeg')
          ? 'mp3'
          : mime.includes('wav')
            ? 'wav'
            : 'webm';
    const file = new File(chunks, `owlery-voice.${extension}`, { type: mime });

    uploadingVoiceRef.current = true;
    setUploadingVoice(true);
    try {
      const media = await api.uploadMedia(file);
      if (
        mountedRef.current &&
        recorderCompletionOwns(recordingGenerationRef.current, generation)
      ) {
        setVoice({ media_id: media.id, seconds });
      }
    } catch (error) {
      if (
        mountedRef.current &&
        recorderCompletionOwns(recordingGenerationRef.current, generation)
      ) {
        setNotice(error instanceof Error ? error.message : 'Your recording did not upload. Please record it again.');
      }
    } finally {
      if (recorderCompletionOwns(recordingGenerationRef.current, generation)) {
        uploadingVoiceRef.current = false;
      }
      if (
        mountedRef.current &&
        recorderCompletionOwns(recordingGenerationRef.current, generation)
      ) {
        setUploadingVoice(false);
      }
    }
  }

  function stopRecording(discard: boolean) {
    if (draftLocked) return;
    const session = sessionRef.current;
    if (!session) {
      if (!discard) return;
      recordingGenerationRef.current += 1;
      uploadingVoiceRef.current = false;
      setVoice(null);
      setVoiceElapsed(0);
      setUploadingVoice(false);
      return;
    }

    const stop = requestRecorderStop(session.lifecycle, discard);
    session.lifecycle = stop.lifecycle;
    if (discard) {
      setVoice(null);
      setVoiceElapsed(0);
    }
    clearSessionTimers(session);
    if (!stop.shouldStop) return;
    if (session.recorder.state !== 'inactive') session.recorder.stop();
    else void finishRecording(session);
  }

  async function startRecording() {
    if (!voiceSupported || draftLocked || !recorderCanRequest(
      startingRecordingRef.current,
      uploadingVoiceRef.current,
      sessionRef.current?.lifecycle ?? null,
    )) {
      return;
    }
    startingRecordingRef.current = true;
    setRequestingVoice(true);
    setNotice(null);
    const generation = recordingGenerationRef.current + 1;
    recordingGenerationRef.current = generation;

    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (
        !mountedRef.current ||
        !recorderCompletionOwns(recordingGenerationRef.current, generation) ||
        !recorderCanStart(sessionRef.current?.lifecycle ?? null)
      ) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      const recorder = new MediaRecorder(stream);
      const session: RecordingSession = {
        lifecycle: { generation, phase: 'recording', discarded: false },
        recorder,
        stream,
        chunks: [],
        interval: null,
        hardStop: null,
        startedAt: Date.now(),
        finalized: false,
      };

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) session.chunks.push(event.data);
      };
      recorder.onerror = () => {
        if (mountedRef.current) {
          setNotice('That recording did not work. Please record it again.');
        }
        stopRecording(true);
      };
      recorder.onstop = () => {
        void finishRecording(session);
      };

      recorder.start();
      sessionRef.current = session;
      setVoice(null);
      setVoiceElapsed(0);
      setRecording(true);
      session.interval = setInterval(() => {
        if (mountedRef.current) setVoiceElapsed(elapsedRecordingSeconds(session));
      }, 250);
      session.hardStop = setTimeout(() => stopRecording(false), 60_000);
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      if (mountedRef.current) {
        setRecording(false);
        setNotice(byKids('your microphone did not open — please ask a grown-up to check it', 'your microphone did not open — check that this browser may use it'));
      }
    } finally {
      startingRecordingRef.current = false;
      if (mountedRef.current) setRequestingVoice(false);
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const dragSession = dragSessionRef.current;
      dragSessionRef.current = null;
      if (dragSession?.holdTimer != null) clearTimeout(dragSession.holdTimer);
      recordingGenerationRef.current += 1;
      startingRecordingRef.current = false;
      uploadingVoiceRef.current = false;
      const session = sessionRef.current;
      sessionRef.current = null;
      if (!session) return;
      session.lifecycle = requestRecorderStop(session.lifecycle, true).lifecycle;
      clearSessionTimers(session);
      if (session.recorder.state !== 'inactive') session.recorder.stop();
      releaseSessionTracks(session);
    };
  }, []);

  useEffect(() => {
    if (!carriedStamp) return;
    document.addEventListener('pointerdown', putDownCarriedStampOutsideParchment, true);
    return () => {
      document.removeEventListener('pointerdown', putDownCarriedStampOutsideParchment, true);
    };
  }, [carriedStamp]);

  function inkPoint(event: ReactPointerEvent<HTMLDivElement>): [number, number] {
    const normalized = normalizeInkPoint(event.currentTarget.getBoundingClientRect(), event);
    return [
      Math.max(0, Math.min(1000, normalized[0] - inkOffset[0])),
      Math.max(0, Math.min(1000, normalized[1] - inkOffset[1])),
    ];
  }

  function applyCanvasMovement(
    target: CanvasDragTarget,
    delta: [number, number],
    extent: CanvasObjectExtent,
  ) {
    if (target.kind === 'stamp') {
      const id = target.id;
      const origin = target.origin;
      const nextPosition = movePositionedObject(origin, delta, extent);
      setStamps((current) => {
        return current.map((stamp) => stamp.id === id ? nextPosition : stamp);
      });
      return;
    }
    if (target.kind === 'text') {
      const id = target.id;
      const origin = target.origin;
      const nextPosition = movePositionedObject(origin, delta, extent);
      setTextBoxes((current) => {
        return current.map((box) => box.id === id ? nextPosition : box);
      });
      return;
    }
    const nextInk = moveInkGroup(target.origin, delta);
    setInkOffset(nextInk.offset ?? [0, 0]);
  }

  function keyCanvasMove(
    event: ReactKeyboardEvent<HTMLElement>,
    target: CanvasDragTarget,
    dragSurface: HTMLElement | null = event.currentTarget,
  ) {
    if (draftLocked) return;
    const delta = canvasArrowDelta(event.key);
    if (!delta) return;
    const parchment = parchmentRef.current;
    if (!parchment) return;
    const currentTarget = event.currentTarget;
    const parchmentBounds = parchment.getBoundingClientRect();
    const renderedBounds = (dragSurface ?? currentTarget).getBoundingClientRect();
    const extent =
      target.kind === 'ink'
        ? EMPTY_CANVAS_EXTENT
        : renderedObjectExtent(parchmentBounds, dragBounds(parchmentBounds, renderedBounds, target), target.origin);
    event.preventDefault();
    event.stopPropagation();
    applyCanvasMovement(target, target.kind === 'ink' ? delta : canvasKeyDelta(target.kind, delta, target.origin.y), extent);
  }

  function beginCanvasDrag(
    event: ReactPointerEvent<HTMLElement>,
    target: CanvasDragTarget,
    dragSurface: HTMLElement | null = event.currentTarget,
  ) {
    if (draftLocked || event.button !== 0 || dragSessionRef.current) return;
    const parchment = parchmentRef.current;
    if (!parchment) return;
    event.stopPropagation();
    const client = { clientX: event.clientX, clientY: event.clientY };
    const currentTarget = event.currentTarget;
    const renderedBounds = (dragSurface ?? currentTarget).getBoundingClientRect();
    const parchmentBounds = parchment.getBoundingClientRect();
    const start = normalizeInkPoint(parchmentBounds, client);
    const touch = event.pointerType === 'touch';
    const session: CanvasDragSession = {
      pointerId: event.pointerId,
      target,
      start,
      parchmentBounds,
      extent:
        target.kind === 'ink'
          ? EMPTY_CANVAS_EXTENT
          : renderedObjectExtent(parchmentBounds, dragBounds(parchmentBounds, renderedBounds, target), target.origin),
      active: !touch,
      holdTimer: null,
    };
    // The rendered object's bounds are captured while the event is live.
    // Keeping this read out of an updater is deliberate: React releases its
    // synthetic event as soon as this handler returns.
    dragSessionRef.current = session;
    if (touch) {
      session.holdTimer = setTimeout(() => {
        const pendingDrag = dragSessionRef.current;
        if (pendingDrag !== session) return;
        pendingDrag.active = true;
        pendingDrag.holdTimer = null;
      }, 320);
    }
    try {
      currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Capture is a convenience. The same HTML target still receives a
      // stationary long-press even when a browser declines capture.
    }
  }

  function moveCanvasDrag(event: ReactPointerEvent<HTMLElement>) {
    const client = { clientX: event.clientX, clientY: event.clientY };
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const point = normalizeInkPoint(session.parchmentBounds, client);
    const delta: [number, number] = [
      point[0] - session.start[0],
      point[1] - session.start[1],
    ];
    if (!session.active) {
      if (Math.hypot(delta[0], delta[1]) > 24 && session.holdTimer !== null) {
        clearTimeout(session.holdTimer);
        session.holdTimer = null;
      }
      return;
    }
    event.preventDefault();
    applyCanvasMovement(session.target, delta, session.extent);
  }

  function endCanvasDrag(event: ReactPointerEvent<HTMLElement>) {
    const currentTarget = event.currentTarget;
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    if (session.holdTimer !== null) clearTimeout(session.holdTimer);
    dragSessionRef.current = null;
    if (currentTarget.hasPointerCapture(event.pointerId)) {
      currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function startInk(event: ReactPointerEvent<HTMLDivElement>) {
    if (draftLocked || tool !== 'draw') return;
    if (
      pointerRef.current !== null &&
      !event.currentTarget.hasPointerCapture(pointerRef.current)
    ) {
      // A previous gesture died without its end event — a capture call that
      // threw, or a pointer the browser abandoned. A ghost gesture must never
      // brick the pad: reclaim it and let the new stroke begin.
      pointerRef.current = null;
      inkGestureAcceptedRef.current = false;
    }
    if (pointerRef.current !== null) return;
    event.preventDefault();
    const gesture = beginInkGesture(strokes, inkPoint(event));
    inkGestureAcceptedRef.current = gesture.accepted;
    if (!gesture.accepted) return;
    pointerRef.current = event.pointerId;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Capture is an optimisation, not a requirement: touch pointers are
      // captured implicitly, and a mouse stroke merely pauses at the pad's
      // edge without it. WebKit throws on SVG capture — a throw must never
      // cost the child her stroke. (This throw uncaught is also what set the
      // ghost pointerRef above.)
    }
    setStrokes(gesture.strokes);
  }

  function moveInk(event: ReactPointerEvent<HTMLDivElement>) {
    if (
      tool !== 'draw' ||
      draftLocked ||
      pointerRef.current !== event.pointerId ||
      !inkGestureAcceptedRef.current
    ) {
      return;
    }
    event.preventDefault();
    // Read the point NOW, while the event is live: React nulls `currentTarget`
    // the moment this handler returns, and the setStrokes updater runs after
    // that. Reading it inside the updater threw on every drag move — no point
    // ever landed, and the throw inside a render-phase updater took the whole
    // tree down to a blank page. This was "drawing doesn't work", on every
    // device.
    const point = inkPoint(event);
    setStrokes((current) => {
      // `accepted` was already checked from the ref in the guard above, AT
      // EVENT TIME. It must not be read again here: this updater runs at
      // React's flush, and by then a pointerup in the same batch has already
      // set the ref false — which silently dropped every batched move and
      // left each stroke a single dot. The gesture's own verdict (the size
      // cap) is the only thing that may stop an append mid-flush.
      const gesture = moveInkGesture({ strokes: current, accepted: true }, point);
      if (!gesture.accepted) inkGestureAcceptedRef.current = false;
      return gesture.strokes;
    });
  }

  function endInk(event: ReactPointerEvent<HTMLDivElement>) {
    if (pointerRef.current !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    pointerRef.current = null;
    inkGestureAcceptedRef.current = false;
  }

  function keyInk(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (tool !== 'draw' || draftLocked) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (keyboardDrawingRef.current) {
        keyboardDrawingRef.current = false;
        inkGestureAcceptedRef.current = false;
        return;
      }
      const gesture = beginInkGesture(strokes, keyboardPointRef.current);
      keyboardDrawingRef.current = gesture.accepted;
      inkGestureAcceptedRef.current = gesture.accepted;
      if (gesture.accepted) setStrokes(gesture.strokes);
      else setNotice('This letter is full. Send it, or take something off first.');
      return;
    }
    if (event.key === 'Escape') {
      keyboardDrawingRef.current = false;
      inkGestureAcceptedRef.current = false;
      return;
    }
    if (!keyboardDrawingRef.current) return;
    const move = canvasArrowDelta(event.key);
    if (!move) return;
    event.preventDefault();
    const point: [number, number] = [
      Math.max(0, Math.min(1000, keyboardPointRef.current[0] + move[0])),
      Math.max(0, Math.min(1000, keyboardPointRef.current[1] + move[1])),
    ];
    keyboardPointRef.current = point;
    const accepted = inkGestureAcceptedRef.current;
    setStrokes((current) => {
      const gesture = moveInkGesture(
        { strokes: current, accepted },
        point,
      );
      keyboardDrawingRef.current = gesture.accepted;
      inkGestureAcceptedRef.current = gesture.accepted;
      if (!gesture.accepted) {
        setNotice('This letter is full. Send it, or take something off first.');
      }
      return gesture.strokes;
    });
  }

  function chooseTool(next: 'write' | 'draw' | 'stamp') {
    if (draftLocked) return;
    keyboardDrawingRef.current = false;
    inkGestureAcceptedRef.current = false;
    if (next !== 'stamp') {
      setCarriedStamp(null);
      setStampGhost(null);
    }
    setTool(next);
  }

  function putDownCarriedStampOutsideParchment(
    event: PointerEvent,
  ) {
    if (!carriedStamp) return;
    const target = event.target;
    const parchment = parchmentRef.current;
    const targetInParchment = target instanceof Node && parchment?.contains(target) === true;
    const targetIsStampChoice =
      target instanceof Element && target.closest('.ow-chip') !== null;
    if (!shouldPutDownCarriedStamp(targetInParchment, targetIsStampChoice)) return;
    setCarriedStamp(null);
    setStampGhost(null);
  }

  function followCarriedStamp(event: ReactPointerEvent<HTMLElement>) {
    if (!carriedStamp || event.pointerType === 'touch') return;
    const next = { clientX: event.clientX, clientY: event.clientY };
    setStampGhost(next);
  }

  function landCarriedStamp(event: ReactPointerEvent<HTMLDivElement>) {
    const glyph = carriedStamp;
    if (!glyph || draftLocked || stamps.length >= MAX_POSITIONED_STAMPS) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    const pointer = { clientX: event.clientX, clientY: event.clientY };
    const point = normalizeInkPoint(bounds, pointer);
    const id = `stamp_${crypto.randomUUID()}`;
    setStamps((current) => placePositionedStamp(current, glyph, point, id));
    setCarriedStamp(null);
    setStampGhost(null);
  }

  function handleParchmentPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (carriedStamp) {
      landCarriedStamp(event);
      return;
    }
    if (
      draftLocked ||
      tool !== 'write' ||
      event.target !== event.currentTarget
    ) {
      return;
    }
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    const pointer = { clientX: event.clientX, clientY: event.clientY };
    const point = normalizeInkPoint(bounds, pointer);
    const id = `text_${crypto.randomUUID()}`;
    // Each box's words are measured as drawn: 28px a line and 10px of padding. One line is 52px tall at least, so round down.
    const lines = new Map(Array.from(
      event.currentTarget.querySelectorAll<HTMLTextAreaElement>('.ow-positioned-text'),
      (words, index) => [textBoxes[index]?.id ?? '', Math.max(1, Math.floor((words.scrollHeight - 10) / 28))] as const,
    ));
    const next = createPositionedTextBox(textBoxes, point, id, lines);
    if (next === textBoxes) {
      setNotice('This letter is full. Send it, or take something off first.');
      return;
    }
    setTextBoxes(next);
    setFocusedTextBoxId(id);
    setNotice(null);
  }

  function keyCarriedStamp(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (
      event.target !== event.currentTarget ||
      !carriedStamp ||
      draftLocked ||
      (event.key !== 'Enter' && event.key !== ' ')
    ) {
      return;
    }
    event.preventDefault();
    const glyph = carriedStamp;
    const point: [number, number] = [500, 500];
    const id = `stamp_${crypto.randomUUID()}`;
    setStamps((current) => placePositionedStamp(current, glyph, point, id));
    setCarriedStamp(null);
    setStampGhost(null);
  }

  async function retryMailbox() {
    if (pending) return;
    setPending(true);
    setNotice(null);
    try {
      await sent(await api.mailbox());
    } catch {
      setNotice('Your letter was sent, but the Owlery did not reload.');
    } finally {
      if (mountedRef.current) setPending(false);
    }
  }

  async function giveToOwl(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      pending ||
      uploadingVoice ||
      recording ||
      requestingVoice ||
      (!letterSentRef.current &&
        (mailbox.owl_away || !canSendDraft(audience, text, strokes, stamps, voice)))
    ) {
      return;
    }

    setPending(true);
    setNotice(null);
    try {
      if (!letterSentRef.current) {
        await api.sendLetter(
          composePayload(
            audience,
            text,
            strokes,
            [],
            voice,
            [...stamps, ...textBoxes],
            inkOffset,
            print && printLine !== null,
          ),
        );
        letterSentRef.current = true;
        setSentAwaitingMailbox(true);
      }
      const refreshed = await api.mailbox();
      await sent(refreshed);
    } catch (error) {
      setNotice(
        letterSentRef.current
          ? 'Your letter was sent, but the Owlery did not reload.'
          : error instanceof Error
            ? error.message
            : 'That letter was not sent. Please try again.',
      );
    } finally {
      if (mountedRef.current) setPending(false);
    }
  }

  const drawingBounds = inkGroupBounds(strokes, inkOffset);
  const drawingHandle = drawingBounds ? inkHandlePlacement(drawingBounds) : null;
  const drawingHandleStyle: CSSProperties | null = drawingHandle
    ? {
        ...(drawingHandle.horizontal === 'left'
          ? { left: `${drawingHandle.horizontalInset / 10}%` }
          : { right: `${drawingHandle.horizontalInset / 10}%` }),
        ...(drawingHandle.vertical === 'top'
          ? { top: `${drawingHandle.verticalInset / 10}%` }
          : { bottom: `${drawingHandle.verticalInset / 10}%` }),
        width: `max(44px, ${drawingHandle.width / 10}%)`,
        height: `max(44px, ${drawingHandle.height / 10}%)`,
        maxWidth: '100%',
        maxHeight: '100%',
        zIndex: canvasLayer('ink'),
      }
    : null;
  const voiceOnly = voice !== null && !canPrintDraft(text, strokes);
  const ready =
    (sentAwaitingMailbox && !pending) ||
    (!pending &&
      !requestingVoice &&
      !uploadingVoice &&
      !recording &&
      !mailbox.owl_away &&
      canSendDraft(audience, text, strokes, stamps, voice));

  return (
    <main
      className="touch"
      aria-label={`A letter from ${me.name}`}
      onPointerMove={followCarriedStamp}
    >
      <h1 className="pvisually-hidden">Send a letter</h1>
      {carriedStamp && stampGhost ? (
        <span
          className="ow-stamp-ghost"
          style={{ left: stampGhost.clientX, top: stampGhost.clientY }}
          aria-hidden="true"
        >
          {carriedStamp}
        </span>
      ) : null}
      <Masthead title="Send a letter" />
      <div className="pad">
        <button
          className="ow-back"
          type="button"
          disabled={pending}
          onClick={() => sentAwaitingMailbox ? void retryMailbox() : back()}
        >
          {sentAwaitingMailbox ? 'Reload the Owlery' : '← back'}
        </button>
        {beneath ? <p className="ow-error" role="status">{beneath}</p> : null}
        <form className="card ow-compose" onSubmit={giveToOwl}>
          <fieldset className="ow-fieldset" disabled={draftLocked}>
            <legend className="label">Who is it for?</legend>
            <div className="ow-recipients">
              {recipients.map((person) => (
                <button
                  className="ow-recipient"
                  type="button"
                  key={person.id}
                  aria-pressed={audience === person.id}
                  onClick={() => {
                    if (draftLocked) return;
                    setAudience(person.id);
                    setNotice(null);
                  }}
                >
                  <span className="ow-recipient-glyph" aria-hidden="true">{person.glyph}</span>
                  <span>{person.name}</span>
                </button>
              ))}
            </div>
          </fieldset>

          <div
            className={`ow-parch ow-tool-${tool}${carriedStamp ? ' ow-stamp-holding' : ''}`}
            ref={parchmentRef}
            role="group"
            aria-label={carriedStamp ? `Place the carried ${carriedStamp} stamp` : 'Your letter'}
            tabIndex={carriedStamp && !draftLocked ? 0 : -1}
            onPointerDown={handleParchmentPointerDown}
            onKeyDown={keyCarriedStamp}
          >
            {textBoxes.map((box, index) => (
              <div
                className="ow-positioned-text-shell"
                key={box.id}
                style={{
                  left: `${box.x / 10}%`,
                  ...wordsTop(box.y),
                  zIndex: canvasLayer('text', stamps.length + index),
                }}
              >
                <textarea
                  className="ow-positioned-text"
                  aria-label={`Letter words ${index + 1}`}
                  value={box.text}
                  readOnly={tool !== 'write'}
                  disabled={draftLocked}
                  tabIndex={tool === 'write' && !draftLocked ? 0 : -1}
                  autoFocus={focusedTextBoxId === box.id}
                  onFocus={() => setFocusedTextBoxId(box.id)}
                  onPointerDown={(event) => event.stopPropagation()}
                  onChange={(event) => {
                    if (draftLocked) {
                      event.currentTarget.value = box.text;
                      return;
                    }
                    const element = event.currentTarget;
                    const nextText = element.value;
                    const previousHeight = element.offsetHeight;
                    element.style.height = '0';
                    const nextHeight = Math.max(52, element.scrollHeight);
                    const top = element.parentElement?.offsetTop ?? 0;
                    const parchmentHeight = parchmentRef.current?.clientHeight ?? 0;
                    if (!positionedTextAcceptsGrowth(
                      nextText,
                      top,
                      nextHeight,
                      parchmentHeight,
                    )) {
                      element.style.height = `${previousHeight}px`;
                      element.value = box.text;
                      setNotice('This letter is full. Send it, or take something off first.');
                      return;
                    }
                    element.style.height = `${nextHeight}px`;
                    setTextBoxes((current) =>
                      current.map((currentBox) =>
                        currentBox.id === box.id
                          ? { ...currentBox, text: nextText }
                          : currentBox,
                      ),
                    );
                    setNotice(null);
                  }}
                />
                <button
                  className="ow-object-drag-handle"
                  type="button"
                  aria-label={`Move letter words ${index + 1}`}
                  disabled={draftLocked}
                  onPointerDown={(event) =>
                    beginCanvasDrag(
                      event,
                      { kind: 'text', id: box.id, origin: box },
                      event.currentTarget.parentElement,
                    )
                  }
                  onPointerMove={moveCanvasDrag}
                  onPointerUp={endCanvasDrag}
                  onPointerCancel={endCanvasDrag}
                  onLostPointerCapture={endCanvasDrag}
                  onKeyDown={(event) =>
                    keyCanvasMove(
                      event,
                      { kind: 'text', id: box.id, origin: box },
                      event.currentTarget.parentElement,
                    )
                  }
                >
                  <Icon name="updown" />
                </button>
              </div>
            ))}
            <div
              className="ow-inkwrap"
              role="application"
              aria-label="Letter drawing. Press Enter to start or finish, then use arrow keys to draw."
              tabIndex={tool === 'draw' && !draftLocked ? 0 : -1}
              onPointerDown={startInk}
              onPointerMove={moveInk}
              onPointerUp={endInk}
              onPointerCancel={endInk}
              onLostPointerCapture={endInk}
              onKeyDown={keyInk}
            >
              <svg
                className="ow-ink ow-inkpad"
                viewBox="0 0 1000 1000"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <g transform={`translate(${inkOffset[0]} ${inkOffset[1]})`}>
                  {strokes.map((stroke, index) => (
                    <polyline
                      key={`draft-stroke-${index}`}
                      points={stroke.p.map(([x, y]) => `${x},${y}`).join(' ')}
                    />
                  ))}
                </g>
              </svg>
            </div>
            {drawingBounds && drawingHandleStyle ? (
              <button
                className="ow-ink-drag-handle"
                type="button"
                aria-label="Move drawing"
                disabled={draftLocked}
                style={drawingHandleStyle}
                onPointerDown={(event) =>
                  beginCanvasDrag(event, {
                    kind: 'ink',
                    origin: {
                      strokes,
                      ...(inkOffset[0] || inkOffset[1] ? { offset: inkOffset } : {}),
                    },
                  })
                }
                onPointerMove={moveCanvasDrag}
                onPointerUp={endCanvasDrag}
                onPointerCancel={endCanvasDrag}
                onLostPointerCapture={endCanvasDrag}
                onKeyDown={(event) =>
                  keyCanvasMove(event, {
                    kind: 'ink',
                    origin: {
                      strokes,
                      ...(inkOffset[0] || inkOffset[1] ? { offset: inkOffset } : {}),
                    },
                  })
                }
              />
            ) : null}
            {stamps.map((stamp, index) => (
              <div
                className="ow-positioned-stamp-shell"
                key={stamp.id}
                style={{
                  left: `${stamp.x / 10}%`,
                  top: `${stamp.y / 10}%`,
                  zIndex: canvasLayer('stamp', index),
                }}
              >
                <button
                  className="ow-pressed ow-compose-stamp ow-positioned-stamp"
                  type="button"
                  style={{ transform: `rotate(${stamp.rotation ?? 0}deg)` }}
                  aria-label={`Remove ${stamp.g} stamp`}
                  disabled={draftLocked}
                  onClick={() => {
                    if (draftLocked) return;
                    setStamps((current) => removePositionedStamp(current, stamp.id));
                  }}
                >
                  {stamp.g}
                </button>
                <button
                  className="ow-stamp-drag-handle"
                  type="button"
                  aria-label={`Move ${stamp.g} stamp`}
                  disabled={draftLocked}
                  onPointerDown={(event) =>
                    beginCanvasDrag(
                      event,
                      { kind: 'stamp', id: stamp.id, origin: stamp },
                      event.currentTarget.parentElement,
                    )
                  }
                  onPointerMove={moveCanvasDrag}
                  onPointerUp={endCanvasDrag}
                  onPointerCancel={endCanvasDrag}
                  onLostPointerCapture={endCanvasDrag}
                  onKeyDown={(event) =>
                    keyCanvasMove(
                      event,
                      { kind: 'stamp', id: stamp.id, origin: stamp },
                      event.currentTarget.parentElement,
                    )
                  }
                >
                  <Icon name="updown" />
                </button>
              </div>
            ))}
          </div>

          <div className="ow-tools">
            <button
              className="ow-tool"
              type="button"
              aria-pressed={tool === 'write'}
              disabled={draftLocked}
              onClick={() => chooseTool('write')}
            >
              ✎ Write
            </button>
            <button
              className="ow-tool"
              type="button"
              aria-pressed={tool === 'draw'}
              disabled={draftLocked}
              onClick={() => chooseTool('draw')}
            >
              ✏ Draw
            </button>
            <button
              className="ow-tool"
              type="button"
              aria-pressed={tool === 'stamp'}
              disabled={draftLocked}
              onClick={() => chooseTool('stamp')}
            >
              ✪ Stamp
            </button>
            <VoiceToolControls
              supported={voiceSupported}
              recording={recording}
              elapsed={voiceElapsed}
              disabled={draftLocked}
              requesting={requestingVoice}
              uploading={uploadingVoice}
              startRecording={() => void startRecording()}
              stopRecording={stopRecording}
            />
          </div>

          {strokes.length > 0 ? (
            <button
              className="ow-undo"
              type="button"
              disabled={draftLocked}
              onClick={() => {
                if (draftLocked) return;
                const clearsDrawing = strokes.length === 1;
                setStrokes((current) => current.slice(0, -1));
                if (clearsDrawing) setInkOffset([0, 0]);
              }}
            >
              ↶ Undo the last line
            </button>
          ) : null}

          <div className="ow-tray" aria-label="Letter stamps">
            {STAMP_GLYPHS.map((glyph) => (
              <button
                className="ow-chip"
                type="button"
                key={glyph}
                disabled={draftLocked || stamps.length >= 10}
                aria-pressed={carriedStamp === glyph}
                aria-label={carriedStamp === glyph ? `Put down ${glyph} stamp` : `Pick up ${glyph} stamp`}
                onClick={() => {
                  if (draftLocked) return;
                  const placedCount = stamps.length;
                  const willCarry = carriedStamp !== glyph;
                  setCarriedStamp((current) =>
                    toggleCarriedStamp(current, glyph, placedCount),
                  );
                  setTool('stamp');
                  setNotice(null);
                  if (willCarry) {
                    requestAnimationFrame(() => parchmentRef.current?.focus());
                  }
                }}
              >
                {glyph}
              </button>
            ))}
          </div>

          {requestingVoice ? (
            <p className="ow-voice-status" aria-live="polite">Asking for the microphone…</p>
          ) : null}

          {uploadingVoice ? (
            <p className="ow-voice-status" aria-live="polite">Adding your recording to the letter…</p>
          ) : null}
          {voice ? (
            <VoiceBlock
              from={me.name}
              voice={voice}
              draft
              onRemove={() => stopRecording(true)}
              removeDisabled={draftLocked}
            />
          ) : null}

          {printLine ? (
            <label className="ow-print">
              <input
                type="checkbox"
                checked={print && !voiceOnly}
                disabled={draftLocked || voiceOnly}
                onChange={(event) => setPrint(event.currentTarget.checked)}
              />
              <span>
                <b>Print it on their morning slip too</b>
                <small>{printHint(printLine, text, strokes, voice)}</small>
              </span>
            </label>
          ) : null}

          <p className="ow-disclosure">
            <b>{byKids('Mommy and Daddy can read every letter.', 'A Keeper can read every letter.')}</b>{' '}
            Otherwise, only the people you send it to can.
          </p>
          {notice ? <p className="ow-error" aria-live="polite">{notice}</p> : null}
          <button className="cta ow-compose-send" type="submit" disabled={!ready}>
            {sentAwaitingMailbox
              ? 'Reload the Owlery'
              : recording ? 'Finish your recording first' : `Send with ${mailbox.owl.name}`}
          </button>
        </form>
        <p className="ow-quiet">
          Delivery takes 2 to 10 minutes. You can send another letter once {mailbox.owl.name} is back.
        </p>
      </div>
    </main>
  );
}

function LetterView({
  me,
  people,
  letter,
  opened: openedBefore,
  back,
  refreshed,
  unsealed,
  sendBack,
  retry = null,
}: {
  me: Person;
  people: Person[];
  letter: Letter;
  /** What breaking the seal answered on an earlier showing of this letter (Back from a reply, Forward), else null. */
  opened: Letter | null;
  back: () => void;
  refreshed: (mailbox: Mailbox) => void;
  unsealed: (truth: Letter) => void;
  sendBack: (sender: string) => void;
  /** The letter shows the store's earlier copy and reading it again just failed (fix11): words, and this to try again. */
  retry?: (() => void) | null;
}) {
  const [openedLetter, setOpenedLetter] = useState<Letter | null>(openedBefore);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const roster = new Map(people.map((person) => [person.id, person]));
  const from = owlerySenderName(letter.sender, roster);
  const opened = openedLetter ?? letter;

  async function breakSeal() {
    if (pending) return;
    setPending(true);
    setNotice(null);
    try {
      await api.openLetter(letter.id);
      const [truth, mailbox] = await Promise.all([
        api.letter(letter.id),
        api.mailbox(),
      ]);
      setOpenedLetter(truth);
      unsealed(truth);
      refreshed(mailbox);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'That letter did not open. Please try again.');
    } finally {
      setPending(false);
    }
  }

  if (!openedLetter) {
    return (
      <main className="touch" aria-label={`A sealed letter for ${me.name}`}>
        <h1 className="pvisually-hidden">A letter</h1>
        <Masthead title="A letter" />
        <div className="pad">
          <button className="ow-back" type="button" onClick={back}>← back</button>
          <article className="ow-env">
            <div className="ow-flap">
              <svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
                <path d="M0 0 L50 28 L100 0" />
              </svg>
              <div className="ow-wax">{from.charAt(0).toUpperCase()}</div>
            </div>
            <div className="ow-address">
              <div className="ow-to">For {me.name}</div>
              <p className="ow-byline">from {from} · brought by {owleryCarrierName(letter.carried_by)}</p>
            </div>
            {notice ? <p className="ow-error" aria-live="polite">{notice}</p> : null}
            <button
              className="ow-seal-button ow-break-seal"
              type="button"
              disabled={pending}
              onClick={() => void breakSeal()}
            >
              Open the letter ❧
            </button>
          </article>
          <p className="ow-quiet">{from} will be able to see that you opened it.</p>
        </div>
      </main>
    );
  }

  return (
    <main className="touch" aria-label={`A letter from ${from}`}>
      <h1 className="pvisually-hidden">From {from}</h1>
      <Masthead title={`From ${from}`} />
      <div className="pad">
        <button className="ow-back" type="button" onClick={back}>← back</button>
        {retry ? (
          <p className="ow-error" role="status">
            This letter could not be read again just now; this is the copy from before.{' '}
            <button className="ow-back" type="button" onClick={retry}>Try again</button>
          </p>
        ) : null}
        <article className="card ow-open-letter">
          <LayeredLetter letter={opened} from={from} className="ow-open-parch" />
          {opened.voice ? <VoiceBlock from={from} voice={opened.voice} also /> : null}
          <div className="ow-postmark">
            Delivered by {owleryCarrierName(opened.carried_by)} · {postDay(opened.deliver_at)} ·{' '}
            {postHour(opened.deliver_at)}
          </div>
          <LetterReactions
            letter={opened}
            from={from}
            me={me}
            changed={(truth) => {
              setOpenedLetter(truth);
              unsealed(truth);
            }}
          />
          <button
            className="ow-seal-button ow-reply"
            type="button"
            onClick={() => sendBack(opened.sender)}
          >
            Write back ❧
          </button>
        </article>
        <p className="ow-quiet">This letter is kept in your saved letters.</p>
      </div>
    </main>
  );
}

function ChestView({
  me,
  people,
  back,
}: {
  me: Person;
  people: Person[];
  back: () => void;
}) {
  // The chest is opened by a tap, so it takes its letters from the store at the moment it opens, then reads (CONTRACT 7.1 step 5).
  const [letters, setLetters] = useState<Letter[] | null>(() => kept(() => api.chest())?.letters ?? null);
  const [allLetters, setAllLetters] = useState<Letter[] | null>(() => kept(() => api.chest())?.letters ?? null);
  const [filter, setFilter] = useState('');
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // The filter at the last render: the chest's first read answers for "All", so it fills the shown letters only while
  // "All" is chosen; a filter she chose from the kept chest keeps its own letters.
  const filterNow = useRef(filter);
  filterNow.current = filter;

  useEffect(() => {
    let active = true;
    api.chest()
      .then(({ letters: initial }) => {
        if (!active) return;
        if (filterNow.current === '') setLetters(initial);
        setAllLetters(initial);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (isRefusal(error)) {                 // a refused chest comes down; any other failure keeps it (ISC-94, ISC-36)
          setLetters(null);
          setAllLetters(null);
        }
        setNotice(error instanceof Error ? error.message : 'Your saved letters did not open. Please try again.');
      });
    return () => {
      active = false;
    };
  }, []);

  async function chooseFilter(nextFilter: string) {
    if (pending || nextFilter === filter) return;
    setPending(true);
    setNotice(null);
    try {
      const result = nextFilter ? await api.chest(nextFilter) : await api.chest();
      setLetters(result.letters);
      setFilter(nextFilter);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Those letters did not open. Please try again.');
    } finally {
      setPending(false);
    }
  }

  function reacted(truth: Letter) {
    const swap = (all: Letter[] | null) => all?.map((letter) => (letter.id === truth.id ? truth : letter)) ?? null;
    setLetters(swap);
    setAllLetters(swap);
  }

  const roster = new Map(people.map((person) => [person.id, person]));
  const senders = chestPeople(allLetters ?? [], people, me.id);
  const filters = [
    { value: '', label: 'All' },
    ...senders.map((person) => ({ value: person.id, label: `From ${person.name}` })),
    { value: 'grownups', label: byKids('From Mommy & Daddy', 'From a Keeper') },
    { value: 'sent', label: 'Sent by you' },
  ];
  const total = allLetters?.length ?? 0;

  return (
    <main className="touch wide" aria-label={`${me.name}'s saved letters`}>
      <h1 className="pvisually-hidden">Saved letters</h1>
      <Masthead title="Saved letters" sub={allLetters ? `${total} saved` : undefined} />
      <div className="pad">
        <button className="ow-back" type="button" onClick={back}>← back</button>
        <nav className="ow-filters" aria-label="Filter your saved letters">
          {filters.map((option) => (
            <button
              className="ow-filter"
              type="button"
              key={option.value || 'all'}
              aria-pressed={filter === option.value}
              disabled={pending}
              onClick={() => void chooseFilter(option.value)}
            >
              {option.label}
            </button>
          ))}
        </nav>
        {notice ? <p className="ow-error" aria-live="polite">{notice}</p> : null}
        {letters === null ? (
          <p className="ow-quiet">Loading your saved letters…</p>
        ) : (
          <div className="ow-chest">
            {letters.map((kept) => {
              const from = owlerySenderName(kept.sender, roster);
              const audience = owleryAudienceName(kept.audience, roster);
              return (
                <article className="ow-chest-card" key={kept.id}>
                  <div className="ow-chest-route">
                    {kept.sender === me.id ? `To ${audience}` : `From ${from}`}
                  </div>
                  <div className="ow-postmark">
                    By {owleryCarrierName(kept.carried_by)} · {postDay(kept.deliver_at)}
                  </div>
                  <LayeredLetter letter={kept} from={from} className="ow-chest-parch" />
                  {kept.voice ? <VoiceBlock from={from} voice={kept.voice} /> : null}
                  <LetterReactions letter={kept} from={from} me={me} changed={reacted} />
                </article>
              );
            })}
          </div>
        )}
        <p className="ow-quiet">
          {total} {total === 1 ? 'letter' : 'letters'}. They are kept for good.
        </p>
      </div>
    </main>
  );
}

function OutboxView({
  me,
  people,
  letters,
  loading,
  error,
  retry,
  back,
  stale = false,
}: {
  me: Person;
  people: Person[];
  letters: OutboxLetter[] | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
  /** The letters showing are the store's earlier copy and reading them again just failed (fix11). */
  stale?: boolean;
  back: () => void;
}) {
  const roster = new Map(people.map((person) => [person.id, person]));

  function statusCopy(letter: OutboxLetter): string {
    if (letter.status === 'flying') {
      return letter.audience === 'everyone'
        ? 'On its way to everyone…'
        : `On its way to ${owleryAudienceName(letter.audience, roster)} with ${owleryCarrierName(letter.carried_by)}`;
    }
    if (letter.status === 'landed') return `Delivered ${letter.landed}, not opened yet`;
    if (letter.status === 'opened') return `Opened ${letter.opened_day}`;
    return 'Sent to everyone';
  }

  return (
    <main className="touch wide" aria-label={`${me.name}'s sent letters`}>
      <h1 className="pvisually-hidden">Sent letters</h1>
      <Masthead title="Sent letters" sub={letters ? `${letters.length} sent` : undefined} />
      <div className="pad">
        <button className="ow-back" type="button" onClick={back}>← back</button>
        {loading ? (
          <p className="ow-quiet">Loading your sent letters…</p>
        ) : error ? (
          <div className="ow-column">
            <p className="ow-error" aria-live="polite">{error}</p>
            <button className="ow-back" type="button" onClick={retry}>Try again</button>
          </div>
        ) : stale ? (
          <div className="ow-column">
            <p className="ow-error" aria-live="polite">Sent letters could not be read again just now; these are from before.</p>
            <button className="ow-back" type="button" onClick={retry}>Try again</button>
          </div>
        ) : null}
        {loading || error ? null : letters?.length === 0 ? (
          <p className="ow-quiet">You haven't sent any letters yet.</p>
        ) : letters ? (
          <div className="ow-chest ow-outbox">
            {letters.map((letter) => {
              const audience = owleryAudienceName(letter.audience, roster);
              return (
                <article className="ow-chest-card" key={letter.id}>
                  <div className="ow-chest-route">To {audience}</div>
                  <div className="ow-outbox-status">{statusCopy(letter)}</div>
                  <LayeredLetter letter={letter} from={me.name} className="ow-chest-parch" />
                  {letter.voice ? <VoiceBlock from={me.name} voice={letter.voice} /> : null}
                  <ReactionMarks reactions={letter.reactions} />
                </article>
              );
            })}
          </div>
        ) : null}
      </div>
    </main>
  );
}

/**
 * The page the Owlery opens on, worked out from the answers the store already holds (it sends nothing), by the same
 * rule the mount effect applies to the fresh ones: an owl-less person claims one, a card's `?to=` opens the letter.
 * With nothing kept it is the mailbox, as before.
 */
function owleryOpening(meId: string): { view: OwleryView; replyTo: string | null } {
  const box = kept(() => api.mailbox());
  const roster = kept(() => api.people());
  if (!box) return { view: 'mailbox', replyTo: null };
  if (!box.owl) return { view: 'claim', replyTo: null };
  const requested = roster && typeof window !== 'undefined' ? requestedRecipient(window.location.search, roster, meId) : null;
  return requested ? { view: 'compose', replyTo: requested } : { view: 'mailbox', replyTo: null };
}

/**
 * The page a Back or Forward onto an opened entry reopens from the shell's memory (navigation.ts), before the opening
 * rule: a reply being written, then the letter, the chest, the sent letters. Null when the entry holds none of them.
 */
type OwleryReopening = { view: OwleryView; replyTo: string | null; reading: OwleryReading | null; letterWaiting: string | null };
function owleryReopening(): OwleryReopening | null {
  // The levels hold identities (fix7): a letter's id, a reply's recipient. A sealed letter opens from the mailbox the
  // store holds; any other is read again (letterWaiting). A letter can be written only while the owl is home.
  const letterId = initialOpened<OwleryLetterLevel>('owlery:letter');
  const compose = initialOpened<OwleryComposeLevel>('owlery:compose');
  const box = kept(() => api.mailbox());
  const sealed = letterId === null ? undefined : box?.sealed.find((letter) => letter.id === letterId);
  const reading = sealed ? { letter: sealed, opened: null } : null;
  const letterWaiting = letterId !== null && reading === null ? letterId : null;
  if (compose !== null && composeOpen(box ?? null)) return { view: 'compose', replyTo: compose === '' ? null : compose, reading, letterWaiting };
  if (letterId !== null) return { view: 'letter', replyTo: null, reading, letterWaiting };
  if (initialOpened<'chest'>('owlery:chest') !== null) return { view: 'chest', replyTo: null, reading: null, letterWaiting: null };
  if (initialOpened<'outbox'>('owlery:outbox') !== null) return { view: 'outbox', replyTo: null, reading: null, letterWaiting: null };
  return null;
}

/** A letter can be written (and a reply reopened) only to an owl that is home: never while the last one flies. */
function composeOpen(box: Mailbox | null): boolean {
  return !!box?.owl && !box.owl_away;
}

export function Owlery({ me }: { me: Person }) {
  const [reopened] = useState(owleryReopening);
  const [view, setView] = useState<OwleryView>(() => reopened?.view ?? owleryOpening(me.id).view);
  // The letter being read. It stays while a reply to it is written, so Back from the reply shows the letter again.
  const [reading, setReading] = useState<OwleryReading | null>(() => reopened?.reading ?? null);
  // A letter reopened from its id that is no longer sealed: read again before it shows (the mailbox shows meanwhile).
  const [letterWaiting, setLetterWaiting] = useState<string | null>(() => reopened?.letterWaiting ?? null);
  // A letter whose read failed (fix8): `gone` when the answer said so (not found, refused); otherwise it could not be
  // reached, the level stays, and "Try again" reads it again. Nothing typed in a reply over it is ever taken down.
  const [letterFailed, setLetterFailed] = useState<{ id: string; gone: boolean } | null>(null);
  const [replyTo, setReplyTo] = useState<string | null>(() => reopened ? reopened.replyTo : owleryOpening(me.id).replyTo);
  const [mailbox, setMailbox] = useState<Mailbox | null>(() => kept(() => api.mailbox()) ?? null);
  const [outbox, setOutbox] = useState<OutboxLetter[] | null>(() => kept(() => api.outbox())?.letters ?? null);
  const [outboxLoading, setOutboxLoading] = useState(false);
  const [outboxError, setOutboxError] = useState<string | null>(null);
  const [people, setPeople] = useState<Person[]>(() => kept(() => api.people()) ?? []);
  const [portrait, setPortrait] = useState<Owl['portrait']>(2);
  const [owlName, setOwlName] = useState('');
  const [pending, setPending] = useState(false);
  const [feeding, setFeeding] = useState(false);
  const [preening, setPreening] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // The page the Owlery opened on (the kept copies' reading of the opening rule, else the mailbox), and the page as it
  // stands at the last render. The fresh answers apply the opening rule only while she is still where it opened: a
  // letter, the chest or the outbox she opened from the kept mailbox is never taken away by the read behind it.
  const openedOn = useRef({ view, replyTo });
  const pageNow = useRef({ view, replyTo, reading, letterWaiting, letterFailed });
  pageNow.current = { view, replyTo, reading, letterWaiting, letterFailed };

  // A Family card's `?to=` has done its work once the letter it asked for is open: it leaves the address before that
  // letter's entry is pushed (this effect runs before the useOpened calls below), so the person's id is never in the
  // address bar of the opened entry, and nothing reopens the letter on a reload or a Back (ISC-46, ISC-89).
  useEffect(() => {
    if (view !== 'compose') return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has('to')) return;
    url.searchParams.delete('to');
    replaceAddress(`${url.pathname}${url.search}${url.hash}`);
  }, [view]);
  // Opened things (CONTRACT §8.1 O01 to O04), parent first: a reply is written above the letter it answers.
  // The letter's level is its id and the reply's is its recipient (fix7), never the letter or a draft: Forward or a
  // remount opens a sealed letter from the mailbox as it stands, reads any other again, and opens a blank reply only
  // while the owl is home, so nothing can send a sent letter again.
  useOpened<OwleryLetterLevel>('owlery:letter', (view === 'letter' || view === 'compose') ? reading?.letter.id ?? letterWaiting ?? letterFailed?.id ?? null : null, (next) => {
    if (next === null) {
      backToMailbox();
      return;
    }
    openLetterById(next);
    return true;
  });
  useOpened<OwleryComposeLevel>('owlery:compose', view === 'compose' ? replyTo ?? '' : null, (next) => {
    if (next === null) {
      closeCompose();
      return;
    }
    if (!composeOpen(mailbox)) return false;
    setReplyTo(next === '' ? null : next);
    setView('compose');
    return true;
  });
  // A remount whose letter was not in the kept mailbox reads it now; a reply whose owl is not home is forgotten.
  useEffect(() => {
    if (reopened?.letterWaiting) readLetter(reopened.letterWaiting);
    if (reopened?.view !== 'compose' && initialOpened<OwleryComposeLevel>('owlery:compose') !== null) forgetOpened('owlery:compose');
  }, []);
  useOpened<'chest'>('owlery:chest', view === 'chest' ? 'chest' : null, (next) => {
    if (next === null) backToMailbox();
    else setView('chest');
  });
  useOpened<'outbox'>('owlery:outbox', view === 'outbox' ? 'outbox' : null, (next) => {
    if (next === null) backToMailbox();
    else openOutbox();
  });

  useEffect(() => {
    Promise.all([api.mailbox(), api.people(), api.outbox()])
      .then(([box, roster, sent]) => {
        const requested = requestedRecipient(window.location.search, roster, me.id);
        setMailbox(box);
        setPeople(roster);
        setOutbox(sent.letters);
        const stayed = pageNow.current.view === openedOn.current.view && pageNow.current.replyTo === openedOn.current.replyTo;
        if (!stayed) return;
        if (!box.owl) {
          setView('claim');
        } else if (openedOn.current.view === 'compose') {
          // The letter she opened onto stays open with its recipient: no answer closes what she may be writing.
        } else if (requested) {
          setReplyTo(requested);
          setView('compose');
        } else if (openedOn.current.view === 'claim') {
          setView('mailbox');                   // the kept copy had no owl; the fresh one has: nothing to claim
        }
      })
      .catch((error: unknown) => {
        if (isRefusal(error)) {                 // a refused Owlery comes down; any other failure keeps it (ISC-94, ISC-36)
          setMailbox(null);
          setOutbox(null);
          setPeople([]);
          setReplyTo(null);
          setReading(null);
          setView('mailbox');
        }
        setNotice(error instanceof Error ? error.message : 'the Owlery did not open');
      });
  }, []);

  async function chooseOwl(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = owlName.trim();
    if (!name || pending) return;

    setPending(true);
    setNotice(null);
    try {
      await api.claimOwl(portrait, name);
      const box = await api.mailbox();
      setMailbox(box);
      const requested = requestedRecipient(window.location.search, people, me.id);
      if (requested) {
        setReplyTo(requested);
        setView('compose');
      } else {
        setView('mailbox');
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'that owl could not be chosen');
    } finally {
      setPending(false);
    }
  }

  async function feedOwnOwl() {
    if (feeding) return;
    setFeeding(true);
    setNotice(null);
    try {
      const { care } = await api.feedOwl();
      setMailbox((current) => (current ? { ...current, care } : current));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Your owl could not be fed. Please try again.');
    } finally {
      setFeeding(false);
    }
  }

  async function preenOwnOwl() {
    if (preening) return;
    setPreening(true);
    setNotice(null);
    try {
      const { care } = await api.preenOwl();
      setMailbox((current) => (current ? { ...current, care } : current));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Your owl could not be brushed. Please try again.');
    } finally {
      setPreening(false);
    }
  }

  function backToMailbox() {
    setReading(null);
    setLetterWaiting(null);
    setLetterFailed(null);
    setReplyTo(null);
    setView('mailbox');
  }

  /** A letter from its id, the way a tap opens it: sealed, from the mailbox as it stands; already opened, read again. */
  function openLetterById(id: string) {
    const sealed = mailbox?.sealed.find((letter) => letter.id === id);
    setView('letter');
    setLetterFailed(null);
    if (reading?.letter.id === id) return;     // still showing under a reply
    if (sealed) {
      setLetterWaiting(null);
      setReading({ letter: sealed, opened: null });
      return;
    }
    setReading(null);
    readLetter(id);
  }

  /** Read a letter that is no longer sealed; it shows if it is still the one waiting when the answer comes. A failed
   *  read keeps the level (fix8): the letter's page says why, and a reply being written over it stays as it is. */
  function readLetter(id: string) {
    // The store's copy shows at once if it has one (a write drops it), and the read refreshes it.
    const copy = kept(() => api.letter(id));
    setLetterFailed(null);
    setLetterWaiting(id);
    pageNow.current = { ...pageNow.current, letterWaiting: id, letterFailed: null };   // before any render: the read may answer first
    if (copy) setReading({ letter: copy, opened: copy });
    api.letter(id).then((truth) => {
      if (pageNow.current.letterWaiting !== id) return;   // Back or another letter came first: it opens nothing
      setLetterWaiting(null);
      setReading({ letter: truth, opened: truth });
    }, (error: unknown) => {
      if (pageNow.current.letterWaiting !== id) return;
      setLetterWaiting(null);
      const gone = saysGone(error);
      setLetterFailed({ id, gone });
      // An answer that says gone is over any copy the store painted (fix9): the letter comes down. A reply being
      // written over it stays, with its words; only its letter beneath is gone.
      if (gone) setReading(null);
    });
  }

  // A letter found gone while it is the page showing (not while a reply is written over it): its level is forgotten
  // and the mailbox shows. Nothing is typed on a letter's own page.
  useEffect(() => {
    const now = pageNow.current;
    if (now.view !== 'letter' || !now.letterFailed?.gone || (now.reading !== null && now.reading.letter.id !== now.letterFailed.id)) return;
    forgetOpened('owlery:letter');
    setReading(null);
    setLetterWaiting(null);
    setLetterFailed(null);
    setReplyTo(null);
    setView('mailbox');
  }, [view, reading, letterFailed]);

  /** A letter's own ← back, the same as the phone's Back: a reply returns to the letter it answers (ISC-46), even one
   *  still being read or that could not be read. */
  function closeCompose() {
    setReplyTo(null);
    setView(reading !== null || letterWaiting !== null || letterFailed !== null ? 'letter' : 'mailbox');
  }

  // Sent letters already showing stay on screen while they are asked for again (ISC-102); the waiting line is for an
  // empty page only.
  async function refreshOutbox(showing: boolean = outbox !== null) {
    if (!showing) setOutboxLoading(true);
    setOutboxError(null);
    try {
      const sent = await api.outbox();
      setOutbox(sent.letters);
      return sent;
    } catch (error) {
      if (isRefusal(error)) setOutbox(null);
      setOutboxError('Sent letters did not open. Try once more.');
      return null;
    } finally {
      setOutboxLoading(false);
    }
  }

  function openOutbox() {
    setView('outbox');
    // The sent letters come from the store at the moment the page opens, then the read below refreshes them.
    const copy = kept(() => api.outbox());
    if (copy) setOutbox(copy.letters);
    void showOutbox(copy !== undefined || outbox !== null);
  }

  // Sent letters show every reaction, so the new ones that came with them are news no longer. One given since then
  // stays new, and so do all of them if this fails.
  async function showOutbox(showing?: boolean) {
    const sent = await refreshOutbox(showing);
    if (!sent?.new_reactions || pageNow.current.view !== 'outbox') return;
    try {
      await api.reactionsSeen(sent.new_reactions);
      setMailbox(await api.mailbox());
    } catch {
      // The card stays in the mailbox, and the next visit here tries again.
    }
  }

  if (view === 'compose' && mailbox?.owl) {
    // The letter this answers could not be read, or is gone: her reply stays where it is, and words say so beside it.
    const beneath = letterFailed === null ? null : letterFailed.gone
      ? 'The letter this answers is no longer in your Owlery. Your reply is still here.'
      : 'The letter this answers could not be read just now. Your reply is still here.';
    return (
      <ComposeView
        beneath={beneath}
        me={me}
        people={people}
        mailbox={mailbox as Mailbox & { owl: Owl }}
        replyTo={replyTo}
        back={closeCompose}
        sent={async (refreshed) => {
          setMailbox(refreshed);
          await refreshOutbox();
          // The letter has flown. The page goes back to the mailbox only if the reply is still the page showing: a
          // Back or a tap that moved her elsewhere while it flew is not undone (fix9).
          if (pageNow.current.view !== 'compose') return;
          setReplyTo(null);
          setReading(null);
          setLetterFailed(null);
          setView('mailbox');
        }}
      />
    );
  }
  if (view === 'letter' && reading === null && (letterWaiting !== null || letterFailed !== null)) {
    // A letter being read again, or one that could not be: its own page, with its back, and a way to try again.
    const failed = letterFailed !== null && !letterFailed.gone ? letterFailed.id : null;
    return (
      <main className="touch" aria-label={`A letter for ${me.name}`}>
        <h1 className="pvisually-hidden">A letter</h1>
        <Masthead title="A letter" />
        <div className="pad">
          <button className="ow-back" type="button" onClick={backToMailbox}>← back</button>
          <p className={failed ? 'ow-error' : 'ow-quiet'} role="status">
            {failed ? 'This letter could not be read just now.' : 'Opening the letter…'}
          </p>
          {failed ? <button className="cta" type="button" onClick={() => readLetter(failed)}>Try again</button> : null}
        </div>
      </main>
    );
  }
  if (view === 'letter' && reading !== null) {
    const letter = reading.letter;
    return (
      <LetterView
        key={letter.id}
        me={me}
        people={people}
        letter={letter}
        opened={reading.opened}
        back={backToMailbox}
        refreshed={setMailbox}
        unsealed={(truth) => setReading((now) => (now && now.letter.id === truth.id ? { letter: now.letter, opened: truth } : now))}
        retry={letterFailed !== null && !letterFailed.gone && letterFailed.id === letter.id ? () => readLetter(letter.id) : null}
        sendBack={() => {
          setReplyTo(letter.sender);
          setView('compose');
        }}
      />
    );
  }
  if (view === 'chest') {
    return <ChestView me={me} people={people} back={backToMailbox} />;
  }
  if (view === 'outbox') {
    return (
      <OutboxView
        me={me}
        people={people}
        letters={outbox}
        loading={outboxLoading}
        error={outbox === null ? outboxError : null}
        stale={outbox !== null && outboxError !== null}
        retry={() => void showOutbox()}
        back={backToMailbox}
      />
    );
  }

  if (view === 'claim' || mailbox?.owl === null) {
    return (
      <main className="touch" aria-label={`${me.name}'s Owlery`}>
        <h1 className="pvisually-hidden">The Owlery</h1>
        <Masthead title="The Owlery" sub="first visit" />
        <div className="pad">
          <form className="card ow-claim" onSubmit={chooseOwl}>
            <fieldset className="ow-fieldset">
              <legend className="label">Choose your owl</legend>
              <div className="ow-grid">
                {([1, 2, 3, 4] as const).map((option) => (
                  <button
                    className="ow-pick"
                    type="button"
                    key={option}
                    aria-label={`Owl portrait ${option}`}
                    aria-pressed={portrait === option}
                    onClick={() => {
                      setPortrait(option);
                      setNotice(null);
                    }}
                  >
                    <span className="ow-ring">
                      <OwlPortrait portrait={option} />
                    </span>
                  </button>
                ))}
              </div>
            </fieldset>

            <label className="label ow-name-label" htmlFor="owl-name">What is her name?</label>
            <input
              id="owl-name"
              className="field"
              value={owlName}
              maxLength={40}
              autoComplete="off"
              onChange={(event) => {
                setOwlName(event.target.value);
                setNotice(null);
              }}
            />
            <p className="ow-hint">She delivers every letter you send. You can't change her later.</p>
            {notice ? <p className="ow-error" aria-live="polite">{notice}</p> : null}
            <button className="cta ow-claim-button" type="submit" disabled={!owlName.trim() || pending}>
              Choose this owl ❧
            </button>
          </form>
          <p className="ow-quiet">After this, you can write letters to anyone in the house.</p>
        </div>
      </main>
    );
  }

  if (!mailbox?.owl) {
    return (
      <main className="touch" aria-label={`${me.name}'s Owlery`}>
        <h1 className="pvisually-hidden">The Owlery</h1>
        <Masthead title="The Owlery" />
        {notice ? <p className="ow-error ow-load-error" aria-live="polite">{notice}</p> : null}
      </main>
    );
  }

  const roster = new Map(people.map((person) => [person.id, person]));
  const senderName = (letter: Letter) => owlerySenderName(letter.sender, roster);
  const cornerCopy = mailbox.care
    ? owlCornerCopy(mailbox.care, mailbox.owl.name)
    : null;

  return (
    <main className="touch wide" aria-label={`${me.name}'s Owlery`}>
      <h1 className="pvisually-hidden">The Owlery</h1>
      <Masthead title="The Owlery" sub={SHORT_DATE(new Date())} />
      <div className="pad ow-mailbox">
        <div className="ow-column">
          <ReactionNews reacted={mailbox.reacted} open={openOutbox} />

          <section className="ow-owlrow" aria-label={`${mailbox.owl.name}'s delivery status`}>
            <span className="ow-ring" data-care={owlRingState(mailbox.care)}>
              <OwlPortrait portrait={mailbox.owl.portrait} />
              {mailbox.care?.hungry || mailbox.care?.ruffled ? (
                <span className="ow-care-badge" aria-hidden="true">
                  {mailbox.care.hungry ? '🍖' : null}
                  {mailbox.care.ruffled ? '🪮' : null}
                </span>
              ) : null}
            </span>
            <div>
              <div className="ow-name">{mailbox.owl.name}</div>
              <div className="ow-status">
                {mailbox.owl_away ? (
                  <><b>Away</b>, taking your letter to {mailbox.flying_to}.</>
                ) : (
                  <><b>Home.</b> Ready to take a letter.</>
                )}
              </div>
            </div>
          </section>

          {mailbox.care && cornerCopy ? (
            <section className="ow-care card" aria-label={`${mailbox.owl.name}'s corner`}>
              <p className="ow-care-status" aria-live="polite" aria-atomic="true">
                {cornerCopy.status}
              </p>
              <div className="ow-care-actions">
                <button
                  className="cta"
                  type="button"
                  aria-label={cornerCopy.feedLabel}
                  aria-busy={feeding}
                  disabled={feeding}
                  onClick={() => void feedOwnOwl()}
                >
                  {feeding ? 'Feeding…' : 'Feed'}
                </button>
                <button
                  className="cta"
                  type="button"
                  aria-label={cornerCopy.preenLabel}
                  aria-busy={preening}
                  disabled={preening}
                  onClick={() => void preenOwnOwl()}
                >
                  {preening ? 'Brushing…' : 'Brush'}
                </button>
              </div>
              {notice ? <p className="ow-error" aria-live="polite">{notice}</p> : null}
              {cornerCopy.small ? <p className="ow-care-note">{cornerCopy.small}</p> : null}
              <p className="ow-care-jar">🫙 Treats never run out.</p>
              <div className="ow-care-shelf">
                <p className="label">Trinkets earned by sending letters</p>
                {mailbox.care.trinkets.earned.length > 0 ? (
                  <ul
                    className="ow-trinkets"
                    aria-label={`${mailbox.owl.name}'s trinket shelf`}
                  >
                    {mailbox.care.trinkets.earned.map((trinket) => (
                      <li key={trinket.key}>
                        <span aria-hidden="true">{trinket.glyph}</span>
                        <span className="ow-trinket-label">
                          {trinket.label}
                          <small>at {trinket.at} letters</small>
                        </span>
                      </li>
                    ))}
                    {mailbox.care.trinkets.next ? (
                      <li className="ow-trinket-next">
                        <span aria-hidden="true">{mailbox.care.trinkets.next.trinket.glyph}</span>
                        <span className="ow-trinket-label">
                          {mailbox.care.trinkets.next.trinket.label} ·{' '}
                          {mailbox.care.trinkets.next.needs} more{' '}
                          {mailbox.care.trinkets.next.needs === 1 ? 'letter' : 'letters'}
                        </span>
                      </li>
                    ) : null}
                  </ul>
                ) : (
                  <p className="ow-care-first">Her first trinket comes after 5 letters.</p>
                )}
              </div>
              <p className="ow-care-flights">
                {mailbox.owl.name} has delivered {mailbox.care.flights}{' '}
                {mailbox.care.flights === 1 ? 'letter' : 'letters'}
              </p>
            </section>
          ) : null}

          {mailbox.owl_away ? (
            <>
              <section className="ow-flight ow-outbound-flight" aria-label="Your letter is on its way">
                <FlyingOwl />
              </section>
              <p className="ow-quiet">
                She'll be home when the letter is delivered.<br />
                You can send your next one then.
              </p>
            </>
          ) : null}

          {mailbox.flights_in > 0 ? (
            <section className="ow-flight">
              <FlyingOwl />
              <div>
                A letter is on its way to you…
                <span>You'll see who it's from when it arrives.</span>
              </div>
            </section>
          ) : null}

          <section className={mailbox.sealed.length === 0 ? 'card ow-inbox-empty' : undefined}>
            <p className="label">New letters</p>
            {mailbox.sealed.length === 0 ? <p className="meta">No new letters.</p> : null}
            <div className="ow-column">
              {mailbox.sealed.map((letter) => {
                const from = senderName(letter);
                return (
                  <article className="ow-post" key={letter.id}>
                    <div className="ow-wax">{from.charAt(0).toUpperCase()}</div>
                    <div className="ow-from">
                      <div className="ow-name">From {from}</div>
                      <div className="ow-when">
                        arrived {letter.landed} · brought by {owleryCarrierName(letter.carried_by)}
                      </div>
                    </div>
                    <button
                      className="ow-seal-button"
                      type="button"
                      onClick={() => {
                        setLetterWaiting(null);
                        setReading({ letter, opened: null });
                        setView('letter');
                      }}
                    >
                      Open the letter
                    </button>
                  </article>
                );
              })}
            </div>
          </section>
        </div>

        <div className="ow-column">
          {mailbox.broadcasts.length > 0 ? (
            <section>
              <p className="label">To everyone</p>
              <div className="ow-column">
                {mailbox.broadcasts.map((letter) => {
                  const from = senderName(letter);
                  const layers = letterLayers(letter);
                  const hasParchment =
                    layers.text !== null ||
                    layers.inkLines.length > 0 ||
                    layers.stamps.length > 0 ||
                    (letter.objects?.objects.length ?? 0) > 0;
                  return (
                    <article className="card ow-bcast" key={letter.id}>
                      <div className="ow-bcast-seal">❧ To everyone · from {from} ❧</div>
                      {hasParchment ? (
                        <LayeredLetter letter={letter} from={from} />
                      ) : null}
                      {layers.voice ? (
                        <div className="ow-voiceblock">
                          <span className="ow-voicepill">
                            ▶ {from}'s voice · {voiceLength(layers.voice.seconds)}
                          </span>
                          <audio
                            className="ow-voice"
                            controls
                            preload="none"
                            aria-label={`Play ${from}'s voice`}
                            src={`/api/media/${layers.voice.media_id}`}
                          />
                        </div>
                      ) : null}
                      <div className="ow-postmark">
                        By {owleryCarrierName(letter.carried_by)} · {postDay(letter.deliver_at)}
                      </div>
                      <LetterReactions
                        letter={letter}
                        from={from}
                        me={me}
                        changed={(truth) => setMailbox((now) => now && {
                          ...now,
                          broadcasts: now.broadcasts.map((one) => (one.id === truth.id ? truth : one)),
                        })}
                      />
                    </article>
                  );
                })}
              </div>
            </section>
          ) : null}

          <div className="ow-actions">
            <button
              className="cta ow-send"
              type="button"
              disabled={mailbox.owl_away}
              onClick={() => {
                setReplyTo(null);
                setView('compose');
              }}
            >
              ✒ Send a letter
            </button>
            {mailbox.owl_away ? (
              <p className="ow-quiet">
                You can send another letter once {mailbox.owl.name} is back.
              </p>
            ) : null}
            <div className="ow-secondary-actions">
              <button className="cta ow-chest-button" type="button" onClick={() => setView('chest')}>
                Saved letters · {mailbox.chest_count}
              </button>
              <button className="cta ow-chest-button" type="button" onClick={openOutbox}>
                Sent letters · {outbox === null ? '…' : outbox.length}
              </button>
            </div>
            {outboxError ? <p className="ow-error" aria-live="polite">{outboxError}</p> : null}
          </div>
        </div>
      </div>
    </main>
  );
}
