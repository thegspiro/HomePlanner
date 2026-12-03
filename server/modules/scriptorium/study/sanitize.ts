/**
 * Card HTML from a deck file, turned into a small tree of nodes (* ISC-126).
 *
 * A deck file's fields are HTML written by whoever made the deck. The Burrow
 * never shows that HTML: it keeps only text and a handful of shapes, and the
 * client renders those nodes as React elements, never through `innerHTML`.
 * Everything else is dropped here, at import, so nothing executable is ever
 * stored: no element but the ones below, no attribute at all (an `img` keeps
 * only the media id its `src` resolves to inside the same deck file), and
 * `script`, `style` and their kin are dropped together with their content.
 *
 * Kept: text, `b`, `i`, `u`, `sup`, `sub`, `br`, `div` (paragraph-like elements
 * become a `div`), `img` and `sound` by media id, and Anki's cloze markers as
 * `cloze` nodes. A `span` or `font` that sets bold, italic or underline in its
 * style becomes that shape; any other element is unwrapped, keeping its text.
 */

export type CardNode =
  | string
  | { t: 'b' | 'i' | 'u' | 'sup' | 'sub' | 'div'; c: CardNode[] }
  | { t: 'br' }
  | { t: 'img'; m: string }
  | { t: 'sound'; m: string }
  | { t: 'cloze'; n: number; c: CardNode[]; h?: string };

export type Wrap = 'b' | 'i' | 'u' | 'sup' | 'sub' | 'div';

export type Sanitized = {
  nodes: CardNode[];
  /** Media ids the nodes reference, in first-seen order. */
  media: string[];
  /** Media names the field used that the deck file does not carry. */
  missing: string[];
};

/** Elements dropped together with everything inside them. */
const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'textarea', 'title', 'noscript', 'template', 'iframe', 'xmp', 'noembed', 'noframes',
  'svg', 'math', 'object', 'applet', 'head', 'select', 'video', 'audio', 'canvas', 'frameset',
]);
const VOID = new Set(['br', 'img', 'hr', 'wbr', 'input', 'meta', 'link', 'source', 'track', 'area', 'base', 'col', 'embed', 'param']);
const SAME: Record<string, Wrap> = { b: 'b', strong: 'b', i: 'i', em: 'i', u: 'u', ins: 'u', sup: 'sup', sub: 'sub' };
const BLOCK = new Set(['div', 'p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'tr', 'pre', 'dt', 'dd', 'section', 'article', 'header', 'footer']);

// ── tokens ───────────────────────────────────────────────────────────────────

type Token =
  | { k: 'text'; v: string }
  | { k: 'open'; tag: string; attrs: Record<string, string>; selfClosing: boolean }
  | { k: 'close'; tag: string };

function tokenize(html: string): Token[] {
  const out: Token[] = [];
  let at = 0;
  let text = '';
  const flush = () => {
    if (text) out.push({ k: 'text', v: text });
    text = '';
  };
  while (at < html.length) {
    const lt = html.indexOf('<', at);
    if (lt < 0) {
      text += html.slice(at);
      break;
    }
    text += html.slice(at, lt);
    at = lt;
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 4);
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    const m = /^<(\/?)([A-Za-z][A-Za-z0-9:-]*)/.exec(html.slice(at, at + 64));
    if (!m) {
      if (html[at + 1] === '!' || html[at + 1] === '?') {
        // <!DOCTYPE …>, <?xml …?>: dropped.
        const end = html.indexOf('>', at);
        at = end < 0 ? html.length : end + 1;
        continue;
      }
      text += '<';
      at++;
      continue;
    }
    const closing = m[1] === '/';
    const tag = m[2]!.toLowerCase();
    // Find the end of the tag, honouring quoted attribute values.
    let i = at + m[0].length;
    let quote: string | null = null;
    while (i < html.length) {
      const ch = html[i]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
      i++;
    }
    const inner = html.slice(at + m[0].length, i);
    at = i + 1;
    flush();
    if (closing) {
      out.push({ k: 'close', tag });
      continue;
    }
    if (DROP_WITH_CONTENT.has(tag)) {
      // Skip to the matching close tag, whatever is inside; an unclosed one drops the rest.
      const re = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = re.exec(html.slice(at));
      at = rest ? at + rest.index + rest[0].length : html.length;
      continue;
    }
    out.push({ k: 'open', tag, attrs: parseAttrs(inner), selfClosing: /\/\s*$/.test(inner) || VOID.has(tag) });
  }
  flush();
  return out;
}

function parseAttrs(s: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const name = m[1]!.toLowerCase();
    if (!(name in attrs)) attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', middot: '·', copy: '©', reg: '®',
  trade: '™', deg: '°', times: '×', divide: '÷', bull: '•', shy: '­', zwj: '‍', zwnj: '‌',
  thinsp: ' ', ensp: ' ', emsp: ' ', sect: '§', para: '¶', iexcl: '¡', iquest: '¿',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);?/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�';
      return String.fromCodePoint(code);
    }
    const named = NAMED[body] ?? NAMED[body.toLowerCase()];
    return named ?? whole;
  });
}

function styleWraps(style: string | undefined): Wrap[] {
  if (!style) return [];
  const s = style.toLowerCase();
  const out: Wrap[] = [];
  if (/font-weight\s*:\s*(bold|bolder|[6-9]00)\b/.test(s)) out.push('b');
  if (/font-style\s*:\s*(italic|oblique)\b/.test(s)) out.push('i');
  if (/text-decoration(-line)?\s*:[^;]*\bunderline\b/.test(s)) out.push('u');
  if (/vertical-align\s*:\s*super\b/.test(s)) out.push('sup');
  if (/vertical-align\s*:\s*sub\b/.test(s)) out.push('sub');
  return out;
}

// ── the tree ─────────────────────────────────────────────────────────────────

type Frame = {
  /** The source tag this frame closes on, or '#cloze'. */
  tag: string;
  wraps: Wrap[];
  cloze?: { n: number; hint: string | null };
  children: CardNode[];
};

/**
 * Turns one field's HTML into nodes. `media` resolves a name the field uses to
 * a stored media id; a name it cannot resolve is left out and reported.
 */
export function sanitizeField(html: string, media: (name: string) => string | null): Sanitized {
  const root: Frame = { tag: '#root', wraps: [], children: [] };
  const stack: Frame[] = [root];
  const ids: string[] = [];
  const missing: string[] = [];
  const top = () => stack[stack.length - 1]!;
  const useMedia = (name: string, kind: 'img' | 'sound') => {
    const id = media(name);
    if (!id) {
      if (!missing.includes(name)) missing.push(name);
      return;
    }
    if (!ids.includes(id)) ids.push(id);
    top().children.push({ t: kind, m: id });
  };
  const pushText = (s: string) => {
    if (!s) return;
    const frame = top();
    if (frame.cloze && frame.cloze.hint !== null) {
      frame.cloze.hint += decodeEntities(s);
      return;
    }
    // [sound:name] is Anki's own marker inside field text.
    let last = 0;
    for (const m of s.matchAll(/\[sound:([^\]]+)\]/g)) {
      appendText(frame, decodeEntities(s.slice(last, m.index)));
      useMedia(decodeEntities(m[1]!).trim(), 'sound');
      last = m.index! + m[0].length;
    }
    appendText(frame, decodeEntities(s.slice(last)));
  };
  const close = (frame: Frame) => {
    const parent = top();
    let node: CardNode[] = frame.children;
    if (frame.cloze) {
      const c: CardNode = { t: 'cloze', n: frame.cloze.n, c: frame.children };
      if (frame.cloze.hint !== null && frame.cloze.hint.trim()) c.h = frame.cloze.hint.trim();
      node = [c];
    } else {
      for (const w of [...frame.wraps].reverse()) {
        if (!hasContent(node)) {
          node = [];
          break;
        }
        node = [{ t: w, c: node }];
      }
    }
    for (const n of node) appendNode(parent, n);
  };
  const popTo = (i: number) => {
    while (stack.length > i) close(stack.pop()!);
  };

  for (const tok of tokenize(html)) {
    if (tok.k === 'text') {
      // Cloze markers live in the raw text, as Anki reads them: {{cN:: opens,
      // :: starts the hint, }} closes. Entities are decoded piece by piece after.
      const text = tok.v;
      const re = /\{\{c(\d+)::|::|\}\}/g;
      let last = 0;
      for (const m of text.matchAll(re)) {
        const piece = m[0];
        const inCloze = stack.some((f) => f.cloze);
        if (piece.startsWith('{{c')) {
          pushText(text.slice(last, m.index));
          stack.push({ tag: '#cloze', wraps: [], cloze: { n: Number(m[1]), hint: null }, children: [] });
        } else if (piece === '::' && inCloze && top().cloze && top().cloze!.hint === null) {
          pushText(text.slice(last, m.index));
          top().cloze!.hint = '';
        } else if (piece === '}}' && inCloze) {
          pushText(text.slice(last, m.index));
          let i = stack.length - 1;
          while (!stack[i]!.cloze) i--;
          popTo(i);
        } else {
          pushText(text.slice(last, m.index! + piece.length));
        }
        last = m.index! + piece.length;
      }
      pushText(text.slice(last));
      continue;
    }
    if (tok.k === 'close') {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i]!.cloze) break; // an element never closes across a cloze boundary
        if (stack[i]!.tag === tok.tag) {
          popTo(i);
          break;
        }
      }
      continue;
    }
    // open
    if (top().cloze && top().cloze!.hint !== null) continue; // markup inside a hint is text only
    const { tag, attrs } = tok;
    if (tag === 'br' || tag === 'hr') {
      appendNode(top(), { t: 'br' });
      continue;
    }
    if (tag === 'img') {
      const src = attrs.src ?? '';
      // Only a file inside the same deck file: never a URL, never a path.
      if (src && !/^[a-z][a-z0-9+.-]*:/i.test(src) && !src.startsWith('//')) useMedia(src, 'img');
      continue;
    }
    if (tok.selfClosing) continue;
    const wraps: Wrap[] = SAME[tag] ? [SAME[tag]!] : BLOCK.has(tag) ? ['div'] : [];
    for (const w of styleWraps(attrs.style)) if (!wraps.includes(w)) wraps.push(w);
    stack.push({ tag, wraps, children: [] });
  }
  popTo(1);
  return { nodes: tidy(root.children), media: ids, missing };
}

function appendText(frame: Frame, s: string) {
  if (s) appendNode(frame, s);
}

function appendNode(frame: Frame, n: CardNode) {
  const prev = frame.children[frame.children.length - 1];
  if (typeof n === 'string' && typeof prev === 'string') frame.children[frame.children.length - 1] = prev + n;
  else frame.children.push(n);
}

function hasContent(nodes: CardNode[]): boolean {
  return nodes.some((n) => typeof n !== 'string' || n.length > 0);
}

/** Drops empty wrappers (an empty div included) and merges neighbouring text. */
function tidy(nodes: CardNode[]): CardNode[] {
  const out: CardNode[] = [];
  for (const n of nodes) {
    if (typeof n === 'string') {
      if (!n) continue;
      const prev = out[out.length - 1];
      if (typeof prev === 'string') out[out.length - 1] = prev + n;
      else out.push(n);
      continue;
    }
    if (n.t === 'cloze') {
      out.push({ ...n, c: tidy(n.c) });
      continue;
    }
    if ('c' in n) {
      const c = tidy(n.c);
      if (c.length === 0) continue;
      out.push({ t: n.t, c });
      continue;
    }
    out.push(n);
  }
  return out;
}

// ── checks and text ──────────────────────────────────────────────────────────

const WRAPS = new Set(['b', 'i', 'u', 'sup', 'sub', 'div']);
const MEDIA_ID = /^[0-9a-f]{64}$/;

/**
 * True when a value is a well-formed node list and nothing else: the shapes
 * above with exactly their keys. A stored note is checked with this, so a node
 * that grew an attribute or an unknown kind is caught, not rendered.
 */
export function isNodeList(v: unknown): v is CardNode[] {
  return Array.isArray(v) && v.every(isNode);
}

function isNode(n: unknown): boolean {
  if (typeof n === 'string') return true;
  if (!n || typeof n !== 'object' || Array.isArray(n)) return false;
  const o = n as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(',');
  if (o.t === 'br') return keys === 't';
  if (o.t === 'img' || o.t === 'sound') return keys === 'm,t' && typeof o.m === 'string' && MEDIA_ID.test(o.m);
  if (o.t === 'cloze') {
    const ok = keys === 'c,n,t' || (keys === 'c,h,n,t' && typeof o.h === 'string');
    return ok && Number.isInteger(o.n) && (o.n as number) >= 1 && isNodeList(o.c);
  }
  if (typeof o.t === 'string' && WRAPS.has(o.t)) return keys === 'c,t' && isNodeList(o.c);
  return false;
}

/** Plain text of nodes: a line break for `br` and around a `div`, media as `[img:id]` / `[sound:id]`. */
export function nodesText(nodes: CardNode[], cloze?: { active: number; side: 'front' | 'back' }): string {
  let s = '';
  for (const n of nodes) {
    if (typeof n === 'string') s += n;
    else if (n.t === 'br') s += '\n';
    else if (n.t === 'img') s += `[img:${n.m}]`;
    else if (n.t === 'sound') s += `[sound:${n.m}]`;
    else if (n.t === 'cloze') {
      if (cloze && n.n === cloze.active && cloze.side === 'front') s += n.h ? `[${n.h}]` : '[...]';
      else s += nodesText(n.c, cloze);
    } else if (n.t === 'div') s += `\n${nodesText(n.c, cloze)}\n`;
    else s += nodesText(n.c, cloze);
  }
  return s;
}

/** The cloze numbers a node list carries, ascending. */
export function clozeNumbers(nodes: CardNode[]): number[] {
  const seen = new Set<number>();
  const walk = (ns: CardNode[]) => {
    for (const n of ns) {
      if (typeof n === 'string') continue;
      if (n.t === 'cloze') seen.add(n.n);
      if ('c' in n) walk(n.c);
    }
  };
  walk(nodes);
  return [...seen].sort((a, b) => a - b);
}

/** Collapses every run of whitespace (no-break spaces and line breaks included) to one space. */
export function squash(s: string): string {
  return s.replace(/[\s ​]+/g, ' ').trim();
}
