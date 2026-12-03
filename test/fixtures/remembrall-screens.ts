import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mounted } from './prayer-session-harness.ts';

/**
 * The new Remembrall's Browse, Deck options, Verse order and Family screens in the hook harness
 * (P8b). With `studyHouse().signIn(person)` every request the screen's `api` calls make
 * goes to the real app as that person, so a press here is the request the family's phone would send.
 */

/** A screen mounted with its real state: `html()` renders it, `press` and `type` work its controls. */
export function screen(component: () => unknown) {
  const ui = mounted(component);
  const settle = async () => {
    ui.render();
    await ui.flush();
    for (let i = 0; i < 30; i += 1) await Bun.sleep(0);
    return ui.render();
  };
  const tree = () => expand(ui.render() as ReactNode);
  return {
    ui,
    settle,
    tree,
    html: () => renderToStaticMarkup(ui.render() as ReactElement),
    /** Presses the button or link whose text (or aria-label) is `label`; the `nth` one when several match. */
    async press(label: string, nth = 0) {
      const t = tree();
      const found = controls(t).filter((c) => labelOf(c) === label);
      const control = found[nth];
      if (!control) throw new Error(`no control "${label}" (have: ${controls(t).map(labelOf).join(' | ')})`);
      if (control.props.disabled) throw new Error(`"${label}" is disabled`);
      const e = { preventDefault() {}, currentTarget: { value: control.props.value }, target: { value: control.props.value } };
      if (control.type === 'button' && control.props.type === 'submit' && !control.props.onClick) {
        const form = formAround(t, control);
        if (!form) throw new Error(`"${label}" submits no form`);
        form.props.onSubmit(e);
      } else control.props.onClick(e);
      return settle();
    },
    /** Types `value` into the input labelled by id `id`. */
    async type(id: string, value: string) {
      const input = controls(tree()).find((c) => c.props.id === id);
      if (!input) throw new Error(`no input #${id}`);
      input.props.onChange({ target: { value, checked: value === 'on' }, currentTarget: { value } });
      return settle();
    },
  };
}

/** Function components called through, so the tree holds only host elements. */
export function expand(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expand);
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<any>;
  if (typeof el.type === 'function') return expand((el.type as (p: unknown) => ReactNode)(el.props));
  if (el.props?.children === undefined) return el;
  return { ...el, props: { ...el.props, children: Children.toArray(el.props.children).map(expand) } } as ReactElement;
}

function walk(node: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(node)) node.forEach((n) => walk(n, out));
  else if (isValidElement(node)) {
    out.push(node as ReactElement<any>);
    walk((node as ReactElement<any>).props.children, out);
  }
  return out;
}

function textIn(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textIn).join(' ');
  if (isValidElement(node)) return textIn((node as ReactElement<any>).props.children);
  return '';
}

const labelOf = (c: ReactElement<any>) => (c.props['aria-label'] as string | undefined) ?? textIn(c.props.children).replace(/\s+/g, ' ').trim();

function controls(node: ReactNode): ReactElement<any>[] {
  return walk(node).filter((e) => ['button', 'a', 'input', 'select', 'textarea'].includes(e.type as string));
}

function formAround(node: ReactNode, control: ReactElement): ReactElement<any> | null {
  return walk(node).find((e) => e.type === 'form' && walk(e.props.children).includes(control as ReactElement<any>)) ?? null;
}
