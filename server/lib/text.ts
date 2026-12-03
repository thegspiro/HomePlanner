import { badRequest } from './http.ts';

export function hasLineBreak(text: string): boolean {
  return /[\r\n\u2028\u2029]/.test(text);
}

export function singleLine(text: string, field: string): string {
  const trimmed = text.trim();
  if (hasLineBreak(trimmed)) throw badRequest(`${field} must be a single line`);
  return trimmed;
}

export function normalizeLine(text: string): string {
  return text.replace(/[\r\n\u2028\u2029]/g, ' ');
}

/** Count source fields, not their repeated appearances in export sidecars. */
export class TextNormalization {
  private changed = new Set<string>();

  line(text: string, key: string): string {
    const normalized = normalizeLine(text);
    if (normalized !== text) this.changed.add(key);
    return normalized;
  }

  report(operation: 'export' | 'restore'): void {
    console.warn(`${operation}: normalized ${this.changed.size} single-line fields`);
  }

  /** Legacy headings end at the exporter's blank-line framing. */
  headings(markdown: string, pattern: RegExp, key: string): string {
    let index = 0;
    return markdown.replace(pattern, (_all, prefix: string, value: string) =>
      prefix + this.line(value, `${key}:${index++}`));
  }
}

/** JSON cannot contain cycles; an iterative walk also handles deeply nested input. */
export function assertWellFormedJson(value: unknown): void {
  const pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === 'string') {
      if (!item.isWellFormed()) throw badRequest('That text has a broken character.');
      if (item.includes('\0')) throw badRequest('That text contains a NUL character.');
    } else if (item && typeof item === 'object') {
      for (const [key, child] of Object.entries(item)) pending.push(key, child);
    }
  }
}
