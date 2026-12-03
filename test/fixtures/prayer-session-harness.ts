import * as React from 'react';
import { Children, isValidElement, type ReactElement } from 'react';

// Exercises the production component's state and event callbacks without a server or DOM dependency.
export function mounted<T>(component: () => T) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots: any[] = [], effects: Array<() => void> = [], cleanups: Array<() => void> = [];
  let cursor = 0;
  const dispatcher = {
    useState(initial: unknown) {
      const at = cursor++;
      if (!(at in slots)) slots[at] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [slots[at], (value: any) => { slots[at] = typeof value === 'function' ? value(slots[at]) : value; }];
    },
    useRef(initial: unknown) { const at = cursor++; if (!(at in slots)) slots[at] = { current: initial }; return slots[at]; },
    useEffect(effect: () => void | (() => void), deps?: unknown[]) {
      const at = cursor++, previous = slots[at];
      if (!previous || !deps || deps.some((value, index) => value !== previous[index])) {
        slots[at] = deps;
        effects.push(() => { const cleanup = effect(); if (cleanup) cleanups.push(cleanup); });
      }
    },
  };
  return {
    render() { cursor = 0; const previous = internals.H; internals.H = dispatcher; try { return component(); } finally { internals.H = previous; } },
    async flush() { for (const effect of effects.splice(0)) effect(); await Bun.sleep(0); },
    close() { for (const cleanup of cleanups.reverse()) cleanup(); },
  };
}

export function element(node: unknown, matches: (child: ReactElement<any>) => boolean): ReactElement<any> | null {
  if (!isValidElement(node)) return null;
  const child = node as ReactElement<any>;
  if (matches(child)) return child;
  for (const item of Children.toArray(child.props.children)) { const found = element(item, matches); if (found) return found; }
  return null;
}
