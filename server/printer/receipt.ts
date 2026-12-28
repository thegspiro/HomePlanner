/**
 * A 58mm receipt, as lines and as printer bytes (pure; no I/O).
 *
 * The Sunydog 58mm printers (and most 58mm printers) print 48mm at 203dpi:
 * 384 dots, 32 characters of the standard font. Only commands nearly every
 * ESC/POS-compatible printer honours are used: initialise, align, bold,
 * double height, line feed, feed n lines, and `GS v 0` for a picture in dots. There is no cut: these printers
 * have a tear bar. Text is plain printable ASCII, so no code page is assumed.
 */
import type { InkImage } from './ink-raster.ts';

export const RECEIPT_COLUMNS = 32;
/** The paper's printable width in dots. */
export const RECEIPT_DOTS = 384;
/** A picture goes out in bands this tall, so a printer with little memory never holds a whole one. */
const BAND_ROWS = 64;

export type ReceiptLine =
  | { kind: 'text'; text: string; align?: 'left' | 'center'; bold?: boolean; tall?: boolean }
  | { kind: 'rule'; char: '=' | '-' }
  /** A picture in dots, at most RECEIPT_DOTS across; `alt` stands in for it where only text can. */
  | { kind: 'image'; image: InkImage; alt: string }
  | { kind: 'blank' };

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

const SWAPS: [RegExp, string][] = [
  [/[‘’‚′]/g, "'"],
  [/[“”„″]/g, '"'],
  [/[–—−]/g, '-'],
  // The slash inside ½ once it is taken apart.
  [/⁄/g, '/'],
  [/…/g, '...'],
  [/[·•]/g, '-'],
  [/°/g, ''],
  [/ /g, ' '],
  [/ß/g, 'ss'],
  [/[æ]/g, 'ae'],
  [/[Æ]/g, 'AE'],
  [/[ø]/g, 'o'],
  [/[Ø]/g, 'O'],
  // An emoji's invisible parts: how it is drawn, and what joins two into one.
  [/[\u200d\ufe0e\ufe0f]/g, ''],
];

/** Printable ASCII only: accents dropped, typographic marks swapped, anything else becomes '?'. Tabs and newlines become spaces. */
export function asciiOnly(text: string): string {
  // "1½" is 1 1/2, not 11/2, and so is one put together from raised digits and a fraction slash.
  let out = text.replace(/(\d)(?=[¼-¾⅐-⅞]|[⁰¹²³⁴-⁹]+⁄)/g, '$1 ').normalize('NFKD').replace(/[̀-ͯ]/g, '');
  for (const [pattern, swap] of SWAPS) out = out.replace(pattern, swap);
  out = out.replace(/[\t\r\n]+/g, ' ');
  // Emoji and other astral characters are one '?' each, not two.
  return [...out].map((ch) => (ch >= ' ' && ch <= '~' ? ch : '?')).join('');
}

/** Whether some of a text has no letters on paper, and prints as '?'. */
export function losesLetters(text: string): boolean {
  const marks = (s: string) => s.split('?').length;
  return marks(asciiOnly(text)) > marks(text.normalize('NFKD'));
}

/**
 * Word-wrap to `width` columns. Later lines start with `indent` spaces; a word
 * longer than a line is broken. Always returns at least one line.
 */
export function wrap(text: string, width = RECEIPT_COLUMNS, indent = 0): string[] {
  const words = asciiOnly(text).trim().split(/ +/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  const room = () => width - (lines.length === 0 ? 0 : indent);
  for (let word of words) {
    while (word.length > room()) {
      if (line) { lines.push(line); line = ''; }
      lines.push(word.slice(0, room()));
      word = word.slice(room());
    }
    if (!word) continue;
    if (!line) line = word;
    else if (line.length + 1 + word.length <= room()) line += ` ${word}`;
    else { lines.push(line); line = word; }
  }
  if (line || lines.length === 0) lines.push(line);
  return lines.map((l, i) => (i === 0 ? l : ' '.repeat(indent) + l));
}

/** The receipt as plain text, exactly as it reads on paper (for previews and tests). */
export function receiptText(lines: readonly ReceiptLine[]): string {
  return lines
    .map((line) => {
      if (line.kind === 'blank') return '';
      if (line.kind === 'rule') return line.char.repeat(RECEIPT_COLUMNS);
      if (line.kind === 'image') return asciiOnly(line.alt).slice(0, RECEIPT_COLUMNS);
      const text = asciiOnly(line.text).slice(0, RECEIPT_COLUMNS);
      if (line.align !== 'center') return text;
      const pad = Math.floor((RECEIPT_COLUMNS - text.length) / 2);
      return ' '.repeat(pad) + text;
    })
    .join('\n') + '\n';
}

/** The receipt as ESC/POS bytes: initialise, the lines, then feed past the tear bar. */
export function receiptBytes(lines: readonly ReceiptLine[], feed = 4): Uint8Array<ArrayBuffer> {
  const out: number[] = [ESC, 0x40];
  const ascii = (s: string) => { for (const ch of s) out.push(ch.charCodeAt(0)); };
  for (const line of lines) {
    if (line.kind === 'blank') { out.push(LF); continue; }
    if (line.kind === 'rule') { ascii(line.char.repeat(RECEIPT_COLUMNS)); out.push(LF); continue; }
    if (line.kind === 'image') {
      const { width, height, rows } = line.image;
      const across = Math.ceil(width / 8);
      for (let y = 0; y < height; y += BAND_ROWS) {
        const tall = Math.min(BAND_ROWS, height - y);
        out.push(GS, 0x76, 0x30, 0, across & 0xff, across >> 8, tall & 0xff, tall >> 8);
        for (const byte of rows.subarray(y * across, (y + tall) * across)) out.push(byte);
      }
      continue;
    }
    const center = line.align === 'center';
    if (center) out.push(ESC, 0x61, 1);
    if (line.bold) out.push(ESC, 0x45, 1);
    if (line.tall) out.push(GS, 0x21, 0x01);
    ascii(asciiOnly(line.text).slice(0, RECEIPT_COLUMNS));
    out.push(LF);
    if (line.tall) out.push(GS, 0x21, 0x00);
    if (line.bold) out.push(ESC, 0x45, 0);
    if (center) out.push(ESC, 0x61, 0);
  }
  out.push(ESC, 0x64, Math.max(0, Math.min(255, feed)));
  return new Uint8Array(out);
}
