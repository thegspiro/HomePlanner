import { setSystemTime } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import type { DeckKind } from '../../server/modules/scriptorium/study/store.ts';
import { getDeck, insertCard, insertNote, type NoteKind } from '../../server/modules/scriptorium/study/store.ts';
import { sanitizeField } from '../../server/modules/scriptorium/study/sanitize.ts';
import { Study } from '../../client/src/screens/remembrall/Study.tsx';
import { makeDeck, nextStamp } from './remembrall-study.ts';
import { routeHouse, type Reply } from './remembrall-routes.ts';
import { mounted } from './prayer-session-harness.ts';

/**
 * The new Remembrall's client screens against the real server (P8a).
 *
 * `fetch` is replaced by one that hands every request the screen's own `api` call makes to the real
 * app, signed in as one person: the router, its scope check, the handler, the real database. So a
 * test sees exactly what the family's phone would. `drop` loses requests on the way: `before` never
 * reaches the server (a dead connection), `after` reaches it and the reply is lost.
 *
 * Every card text here is invented.
 */

export type Sent = { method: string; path: string; body: any; status?: number; reply?: any };
export type Drop = { match: (s: Sent) => boolean; when: 'before' | 'after'; times: number };

/** A field from card HTML, through the same sanitiser the import uses (no media). */
export const field = (html: string) => sanitizeField(html, () => null).nodes;

/** Midday in the house: the routes read the wall clock, and a learning step that crosses midnight reads `1d` (Anki's `maybe_as_days`), so a screen test pins the hour it runs at. */
export const MIDDAY = new Date('2026-11-14T18:00:00.000Z');

export function studyHouse(at: Date = MIDDAY) {
  setSystemTime(at);
  const h = routeHouse();
  const sent: Sent[] = [];
  const drops: Drop[] = [];
  const realFetch = globalThis.fetch;
  const realWindow = (globalThis as { window?: unknown }).window;
  let who = '';
  const keydown: Array<(e: KeyboardEvent) => void> = [];

  function deck(name: string, members: string[], kind: DeckKind = 'plain', options: Record<string, unknown> = {}) {
    const id = makeDeck(h.db, { name, kind, members, options });
    return { id, slug: getDeck(h.db, id)!.slug };
  }

  function note(deckId: string, kind: NoteKind, fields: unknown, place: number, cards = kind === 'basic_reversed' ? 2 : 1): string[] {
    const made = insertNote(h.db, { deckId, verseId: null, kind, fields, pileKind: null, place, origin: 'added', createdBy: null, at: nextStamp() });
    return Array.from({ length: cards }, (_, ord) => insertCard(h.db, { noteId: made.id, ord, at: nextStamp() }).id);
  }

  /** Every request the screen sends goes to the real app as `person`. */
  function signIn(person: string) {
    who = person;
    globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), 'http://burrow.local');
      const s: Sent = {
        method: (init.method ?? 'GET').toUpperCase(),
        path: url.pathname + url.search,
        body: typeof init.body === 'string' && init.body ? JSON.parse(init.body) : undefined,
      };
      sent.push(s);
      const drop = drops.find((d) => d.times > 0 && d.match(s));
      if (drop?.when === 'before') {
        drop.times -= 1;
        throw new TypeError('Load failed');
      }
      if (!s.path.startsWith('/api/m/scriptorium/')) throw new Error(`the screen asked for ${s.path}`);
      const reply: Reply = await h.call(who, s.method, s.path.slice('/api/m/scriptorium'.length), s.body);
      s.status = reply.status;
      s.reply = reply.body;
      if (drop?.when === 'after') {
        drop.times -= 1;
        throw new TypeError('Load failed');
      }
      return new Response(reply.body === null ? '' : JSON.stringify(reply.body), {
        status: reply.status,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    (globalThis as { window?: unknown }).window = {
      addEventListener: (name: string, fn: (e: KeyboardEvent) => void) => {
        if (name === 'keydown') keydown.push(fn);
      },
      removeEventListener: (name: string, fn: (e: KeyboardEvent) => void) => {
        const at = keydown.indexOf(fn);
        if (name === 'keydown' && at >= 0) keydown.splice(at, 1);
      },
      prompt: () => null,
    };
  }

  function restore() {
    setSystemTime();
    globalThis.fetch = realFetch;
    (globalThis as { window?: unknown }).window = realWindow;
  }

  /** The study screen, mounted in the hook harness: its real state and callbacks, no browser. */
  async function study(slug: string, go: (to: string) => void = () => {}) {
    const ui = mounted(() => Study({ slug, go }));
    const settle = async () => {
      ui.render();
      await ui.flush();
      for (let i = 0; i < 20; i += 1) await Bun.sleep(0);
      return ui.render();
    };
    await settle();
    return {
      ui,
      settle,
      /** The StudyView element the screen renders now, with its props. */
      view: () => ui.render() as ReactElement<any>,
      html: () => renderToStaticMarkup(ui.render() as ReactElement),
      key: async (key: string) => {
        const e = { key, target: null, defaultPrevented: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, preventDefault() {} };
        for (const fn of keydown) fn(e as unknown as KeyboardEvent);
        return settle();
      },
    };
  }

  /** The answers stored, oldest first. */
  const answers = () =>
    h.db.query<{ answer_id: string; card_id: string; rating: number }, []>('SELECT answer_id, card_id, rating FROM scriptorium_answers ORDER BY id').all();

  return { ...h, sent, drops, deck, note, signIn, restore, study, answers };
}

/** Visible text of server-rendered markup, one space between pieces. */
export function textOf(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
}

/** The controls in markup: every button, link, input, select and textarea, with its text. */
export function controlsOf(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<input\b[^>]*>|<(button|a|select|textarea)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
    out.push(m[1] ? `${m[1]}:${textOf(m[2] ?? '')}` : 'input:');
  }
  return out;
}

export { renderToStaticMarkup };
