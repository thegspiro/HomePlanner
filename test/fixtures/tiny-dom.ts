/**
 * A tiny DOM, just enough for React DOM's client renderer to mount, update and
 * unmount a tree in `bun test`, and a render counter read from React's own
 * committed fibers, the way React DevTools' "highlight updates" decides what
 * drew. The repo has no DOM library and takes no new dependency, and a static
 * render cannot show what a second ticking by draws again; this can.
 *
 * Layout is not modelled: every size reads 0 and every computed style is empty,
 * so a component that measures itself sees nothing to fit and stays as drawn.
 * Events are never dispatched. Nothing here reaches a network or a file.
 *
 *   const dom = installTinyDom();
 *   const { createRoot } = await import('react-dom/client');   // after install
 *   const counts = renderCounter(dom.container);              // before the first render
 *   const root = createRoot(dom.container); act(() => root.render(...));
 *   counts.totals() -> { FrontPage: 1, ... }
 *   act(() => root.unmount()); counts.stop(); dom.restore();
 */

type Listener = { type: string; fn: unknown };

export class TinyNode {
  parentNode: TinyNode | null = null;
  childNodes: TinyNode[] = [];
  listeners: Listener[] = [];
  constructor(readonly nodeType: number, readonly nodeName: string, public ownerDocument: TinyDocument | null) {}
  get firstChild(): TinyNode | null { return this.childNodes[0] ?? null; }
  get lastChild(): TinyNode | null { return this.childNodes[this.childNodes.length - 1] ?? null; }
  get parentElement(): TinyElement | null { return this.parentNode instanceof TinyElement ? this.parentNode : null; }
  get nextSibling(): TinyNode | null {
    const siblings = this.parentNode?.childNodes;
    return siblings ? siblings[siblings.indexOf(this) + 1] ?? null : null;
  }
  get previousSibling(): TinyNode | null {
    const siblings = this.parentNode?.childNodes;
    return siblings ? siblings[siblings.indexOf(this) - 1] ?? null : null;
  }
  appendChild<T extends TinyNode>(child: T): T {
    child.parentNode?.removeChild(child);
    this.childNodes.push(child);
    child.parentNode = this;
    return child;
  }
  insertBefore<T extends TinyNode>(child: T, before: TinyNode | null): T {
    if (!before) return this.appendChild(child);
    child.parentNode?.removeChild(child);
    const at = this.childNodes.indexOf(before);
    if (at < 0) throw new Error('insertBefore: the reference node is not a child of this node');
    this.childNodes.splice(at, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild<T extends TinyNode>(child: T): T {
    const at = this.childNodes.indexOf(child);
    if (at < 0) throw new Error('removeChild: not a child of this node');
    this.childNodes.splice(at, 1);
    child.parentNode = null;
    return child;
  }
  contains(other: TinyNode | null): boolean {
    for (let node = other; node; node = node.parentNode) if (node === this) return true;
    return false;
  }
  getRootNode(): TinyNode {
    let node: TinyNode = this;
    while (node.parentNode) node = node.parentNode;
    return node;
  }
  get textContent(): string { return this.childNodes.map((child) => child.textContent).join(''); }
  set textContent(text: string) {
    for (const child of [...this.childNodes]) this.removeChild(child);
    if (text) this.appendChild(new TinyText(String(text), this.ownerDocument));
  }
  addEventListener(type: string, fn: unknown): void { this.listeners.push({ type, fn }); }
  removeEventListener(type: string, fn: unknown): void { this.listeners = this.listeners.filter((l) => l.type !== type || l.fn !== fn); }
}

export class TinyText extends TinyNode {
  constructor(public data: string, owner: TinyDocument | null) { super(3, '#text', owner); }
  get nodeValue(): string { return this.data; }
  set nodeValue(text: string) { this.data = String(text); }
  override get textContent(): string { return this.data; }
  override set textContent(text: string) { this.data = String(text); }
}

export class TinyComment extends TinyNode {
  constructor(public data: string, owner: TinyDocument | null) { super(8, '#comment', owner); }
  override get textContent(): string { return ''; }
}

function tinyStyle(): Record<string, unknown> {
  const values = new Map<string, string>();
  return {
    setProperty: (name: string, value: string) => { values.set(name, String(value)); },
    removeProperty: (name: string) => { values.delete(name); },
    getPropertyValue: (name: string) => values.get(name) ?? '',
  };
}

export class TinyElement extends TinyNode {
  readonly attributes = new Map<string, string>();
  readonly style = tinyStyle();
  readonly tagName: string;
  readonly localName: string;
  constructor(tag: string, owner: TinyDocument | null, readonly namespaceURI: string = 'http://www.w3.org/1999/xhtml') {
    super(1, tag.toUpperCase(), owner);
    this.tagName = tag.toUpperCase();
    this.localName = tag.toLowerCase();
  }
  get children(): TinyElement[] { return this.childNodes.filter((child): child is TinyElement => child instanceof TinyElement); }
  get className(): string { return this.attributes.get('class') ?? ''; }
  set className(value: string) { this.attributes.set('class', String(value)); }
  setAttribute(name: string, value: unknown): void { this.attributes.set(name, String(value)); }
  setAttributeNS(_ns: string | null, name: string, value: unknown): void { this.attributes.set(name, String(value)); }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  hasAttribute(name: string): boolean { return this.attributes.has(name); }
  removeAttribute(name: string): void { this.attributes.delete(name); }
  removeAttributeNS(_ns: string | null, name: string): void { this.attributes.delete(name); }
  // No layout: every size reads 0.
  get offsetWidth(): number { return 0; }
  get offsetHeight(): number { return 0; }
  get clientWidth(): number { return 0; }
  get clientHeight(): number { return 0; }
  get scrollWidth(): number { return 0; }
  get scrollHeight(): number { return 0; }
  getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  focus(): void {}
  blur(): void {}
  closest(): null { return null; }
  /** No canvas paints here. */
  getContext(): null { return null; }
  /** One simple selector only: a tag, `.class`, `[name]` or `[name="value"]`, alone or joined (`b.x[y="z"]`). */
  querySelectorAll(selector: string): TinyElement[] {
    const parts = /^([a-z][a-z0-9-]*)?((?:\.[\w-]+)*)((?:\[[\w-]+(?:="[^"]*")?\])*)$/i.exec(selector.trim());
    if (!parts || selector.trim() === '') throw new Error(`tiny DOM: selector not handled: ${selector}`);
    const [, tag, classes, attrs] = parts;
    const wantClasses = (classes ?? '').split('.').filter(Boolean);
    const wantAttrs = [...(attrs ?? '').matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].map((m) => [m[1]!, m[2]] as const);
    const all: TinyElement[] = [];
    const walk = (node: TinyNode) => {
      for (const child of node.childNodes) {
        if (!(child instanceof TinyElement)) continue;
        const own = child.className.split(/\s+/);
        if ((!tag || child.localName === tag.toLowerCase())
          && wantClasses.every((name) => own.includes(name))
          && wantAttrs.every(([name, value]) => (value === undefined ? child.attributes.has(name) : child.attributes.get(name) === value))) all.push(child);
        walk(child);
      }
    };
    walk(this);
    return all;
  }
  querySelector(selector: string): TinyElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  /** Every element under this one whose attribute `name` is present (and equals `value` when given). */
  findAll(name: string, value?: string): TinyElement[] {
    const found: TinyElement[] = [];
    const walk = (node: TinyNode) => {
      for (const child of node.childNodes) {
        if (!(child instanceof TinyElement)) continue;
        const has = child.attributes.get(name);
        if (has !== undefined && (value === undefined || has === value)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
}

export class TinyDocument extends TinyNode {
  readonly documentElement: TinyElement;
  readonly head: TinyElement;
  readonly body: TinyElement;
  activeElement: TinyElement | null = null;
  defaultView: unknown = null;
  constructor() {
    super(9, '#document', null);
    this.ownerDocument = null;
    this.documentElement = new TinyElement('html', this);
    this.head = new TinyElement('head', this);
    this.body = new TinyElement('body', this);
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }
  createElement(tag: string): TinyElement { return new TinyElement(tag, this); }
  createElementNS(ns: string, tag: string): TinyElement { return new TinyElement(tag, this, ns); }
  createTextNode(text: string): TinyText { return new TinyText(String(text), this); }
  createComment(text: string): TinyComment { return new TinyComment(String(text), this); }
}


export type TinyDom = { document: TinyDocument; container: TinyElement; restore: () => void };

// ---------------------------------------------------------------- what drew, commit by commit

// React's fiber flag for "this component's function ran in this render" (ReactFiberFlags PerformedWork). React
// DevTools reads the same flag to decide what drew; a fiber React skipped keeps the very object it had.
const PERFORMED_WORK = 1;

type Fiber = { type: unknown; flags: number; child: Fiber | null; sibling: Fiber | null };
type FiberRoot = { current: Fiber; containerInfo: unknown };
type CommitListener = (root: FiberRoot) => void;
type DevtoolsHook = {
  supportsFiber: true;
  renderers: Map<number, unknown>;
  listeners: Set<CommitListener>;
  inject: (internals: unknown) => number;
  onCommitFiberRoot: (id: number, root: FiberRoot) => void;
  onCommitFiberUnmount: () => void;
  onPostCommitFiberRoot: () => void;
  onScheduleFiberRoot: () => void;
  checkDCE: () => void;
};

// React DOM keeps the hook it found when it first loaded, for the life of the process, so there is exactly one,
// kept across installs: each counter adds itself to its listeners and leaves again.
const HOOK_KEY = Symbol.for('burrow.test.tiny-dom.devtools-hook');
function devtoolsHook(): DevtoolsHook {
  const g = globalThis as unknown as Record<symbol, DevtoolsHook | undefined>;
  const existing = g[HOOK_KEY];
  if (existing) return existing;
  const hook: DevtoolsHook = {
    supportsFiber: true,
    renderers: new Map(),
    listeners: new Set(),
    inject(internals) { const id = hook.renderers.size + 1; hook.renderers.set(id, internals); return id; },
    onCommitFiberRoot(_id, root) { for (const listener of hook.listeners) listener(root); },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onScheduleFiberRoot() {},
    checkDCE() {},
  };
  g[HOOK_KEY] = hook;
  return hook;
}

const GLOBALS = ['window', 'document', 'HTMLIFrameElement', 'HTMLElement', 'Element', 'Node', 'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT', '__REACT_DEVTOOLS_GLOBAL_HOOK__'] as const;

/**
 * Put the tiny DOM on globalThis (window, document and the few names React DOM reads) and the commit hook React DOM
 * reports to, with a fresh container in the body. `windowExtras` adds to the window (a test's own timers, say).
 * `restore` puts back exactly what was there. Import `react-dom/client` only after this, so React DOM sees a DOM and
 * the hook when it loads.
 */
export function installTinyDom(windowExtras: Record<string, unknown> = {}): TinyDom {
  const g = globalThis as Record<string, unknown>;
  const saved = new Map<string, { had: boolean; value: unknown }>(GLOBALS.map((name) => [name, { had: name in g, value: g[name] }]));
  const document = new TinyDocument();
  class HTMLIFrameElement {}
  const getComputedStyle = () => new Proxy({}, { get: (_target, key) => (key === 'getPropertyValue' ? () => '' : '') });
  const window: Record<string, unknown> = {
    document,
    HTMLIFrameElement,
    getComputedStyle,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    getSelection: () => null,
    event: undefined,
    ...windowExtras,
  };
  window.window = window;
  window.self = window;
  window.top = window;
  document.defaultView = window;
  g.window = window;
  g.document = document;
  g.HTMLIFrameElement = HTMLIFrameElement;
  g.HTMLElement = TinyElement;
  g.Element = TinyElement;
  g.Node = TinyNode;
  g.getComputedStyle = getComputedStyle;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  g.__REACT_DEVTOOLS_GLOBAL_HOOK__ = devtoolsHook();
  const container = document.createElement('div');
  document.body.appendChild(container);
  return {
    document,
    container,
    restore() {
      for (const [name, { had, value }] of saved) {
        if (had) g[name] = value;
        else delete g[name];
      }
    },
  };
}

function componentName(type: unknown): string | null {
  return typeof type === 'function' && type.name ? type.name : null;
}

export type RenderCounter = {
  /** How many times each function component's function ran since the counter started, by name. */
  totals: () => Readonly<Record<string, number>>;
  /** How many commits React has reported for this container since the counter started. */
  commits: () => number;
  stop: () => void;
};

/**
 * Counts, per function component name, how many times its function ran in a commit of the tree React renders into
 * `container`, from every commit React DOM reports, as React DevTools' "highlight updates" decides it: a component
 * drew in a commit when its fiber is not the very object the previous commit held (React kept the old one when it
 * skipped the whole subtree) and React flagged it as having run (a fiber cloned only to bail out on equal props and
 * context carries no flag). Start it before the first render to count the mount.
 */
export function renderCounter(container: TinyElement): RenderCounter {
  const hook = devtoolsHook();
  if (hook.renderers.size === 0) throw new Error('renderCounter: React DOM never reported to the hook; import react-dom/client only after installTinyDom');
  let last = new Set<Fiber>();
  let commits = 0;
  const totals: Record<string, number> = {};
  const listener: CommitListener = (root) => {
    if (root.containerInfo !== container) return;
    commits += 1;
    const seen = new Set<Fiber>();
    const walk = (fiber: Fiber | null) => {
      for (let node = fiber; node; node = node.sibling) {
        seen.add(node);
        const name = componentName(node.type);
        if (name && !last.has(node) && (node.flags & PERFORMED_WORK) === PERFORMED_WORK) totals[name] = (totals[name] ?? 0) + 1;
        walk(node.child);
      }
    };
    walk(root.current.child);
    last = seen;
  };
  hook.listeners.add(listener);
  return { totals: () => ({ ...totals }), commits: () => commits, stop: () => { hook.listeners.delete(listener); } };
}
