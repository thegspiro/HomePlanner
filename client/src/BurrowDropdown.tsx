/**
 * THE BURROW'S OWN DROPDOWN — a cream list that opens under its button, in the
 * house style, instead of a native `<select>` (Alex, 2026-11-02: "not the iOS
 * built-in"). Built for the prayer pages' phone choosers (the GC group chooser
 * and the Family page's person-or-list chooser), and fit for any other short
 * list of choices.
 *
 * It follows the ARIA listbox pattern: a button with `aria-haspopup="listbox"`
 * and `aria-expanded`, and a `role="listbox"` list whose active option is named
 * by `aria-activedescendant`. The list is always in the markup and `hidden`
 * while closed, so its order can be read (and tested) without opening it.
 *
 * It closes on a pick, a tap outside it, Escape and Tab. Escape is stopped at
 * the dropdown, so a dropdown inside a modal sheet closes itself, not the sheet.
 * Styles live in `burrow-dropdown.css`, on design tokens only.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

export type BurrowDropdownOption = {
  /** The value handed to `onChange`. An empty string is a real value (e.g. "All groups"). */
  id: string;
  /** The words a reader sees for this choice. */
  label: string;
  /** Optional short note after the label, e.g. "3 new or updated". It is read with the label. */
  badge?: string;
  /** Optional avatar or icon drawn before the label; presentation only. */
  glyph?: ReactNode;
  /** Draw a thin rule above this option, to separate families from lists. */
  divider?: boolean;
};

export type BurrowDropdownProps = {
  /** The visible label above the button; also the list's accessible name. */
  label: ReactNode;
  options: BurrowDropdownOption[];
  /** The id of the chosen option. */
  value: string;
  onChange: (id: string) => void;
  /** Shown on the button when `value` matches no option. */
  placeholder?: string;
  disabled?: boolean;
  /** Extra class on the wrapper, for the page's own spacing. */
  className?: string;
};

export type BurrowDropdownState = { open: boolean; active: number };
export type BurrowDropdownStep = { state: BurrowDropdownState; pick?: number; handled: boolean };

/**
 * The keyboard rules, as a pure function of the state and the key. Closed:
 * ArrowDown, ArrowUp, Enter and Space open on the chosen option. Open: the
 * arrows, Home and End move; Enter and Space pick; Escape and Tab close.
 */
export function burrowDropdownKey(state: BurrowDropdownState, key: string, count: number, selected: number): BurrowDropdownStep {
  const last = count - 1;
  const start = selected >= 0 ? selected : 0;
  if (!state.open) {
    if (count === 0) return { state, handled: false };
    if (key === 'ArrowDown' || key === 'Enter' || key === ' ') return { state: { open: true, active: start }, handled: true };
    if (key === 'ArrowUp') return { state: { open: true, active: selected >= 0 ? selected : last }, handled: true };
    return { state, handled: false };
  }
  switch (key) {
    case 'ArrowDown': return { state: { open: true, active: Math.min(last, state.active + 1) }, handled: true };
    case 'ArrowUp': return { state: { open: true, active: Math.max(0, state.active - 1) }, handled: true };
    case 'Home': return { state: { open: true, active: 0 }, handled: true };
    case 'End': return { state: { open: true, active: last }, handled: true };
    case 'Enter': case ' ': return { state: { open: false, active: state.active }, pick: state.active, handled: true };
    case 'Escape': return { state: { open: false, active: state.active }, handled: true };
    // Tab closes and lets focus move on as normal.
    case 'Tab': return { state: { open: false, active: state.active }, handled: false };
    default: return { state, handled: false };
  }
}

/** A pointer that lands outside the dropdown's own box closes it. */
export function burrowDropdownOutside(root: { contains(node: unknown): boolean } | null, target: unknown): boolean {
  return !!root && !root.contains(target);
}

export function BurrowDropdown({ label, options, value, onChange, placeholder = 'Choose', disabled = false, className }: BurrowDropdownProps) {
  const id = useId();
  const labelId = `${id}-label`, buttonId = `${id}-button`, listId = `${id}-list`;
  const selected = options.findIndex(option => option.id === value);
  const [state, setState] = useState<BurrowDropdownState>({ open: false, active: Math.max(0, selected) });
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const open = state.open && !disabled;

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (burrowDropdownOutside(root.current, event.target)) setState(current => ({ ...current, open: false }));
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    list.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>(`[data-bdd-index="${state.active}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, state.active]);

  function pick(index: number) {
    const option = options[index];
    setState({ open: false, active: index });
    button.current?.focus({ preventScroll: true });
    if (option && option.id !== value) onChange(option.id);
  }

  function onKey(event: KeyboardEvent<HTMLElement>) {
    if (disabled) return;
    const step = burrowDropdownKey({ open, active: state.active }, event.key, options.length, selected);
    if (step.handled) { event.preventDefault(); event.stopPropagation(); }
    if (step.pick !== undefined) { pick(step.pick); return; }
    if (step.state.open !== open || step.state.active !== state.active) setState(step.state);
    if (open && !step.state.open && event.key === 'Escape') button.current?.focus({ preventScroll: true });
  }

  const current = selected >= 0 ? options[selected] : null;
  return <div ref={root} className={`bdd${className ? ` ${className}` : ''}`} data-open={open ? 'true' : 'false'}>
    <span className="bdd-label" id={labelId}>{label}</span>
    <button ref={button} type="button" id={buttonId} className="bdd-button" disabled={disabled}
      aria-haspopup="listbox" aria-expanded={open} aria-controls={listId} aria-labelledby={`${labelId} ${buttonId}`}
      onClick={() => setState(current => ({ open: !current.open, active: Math.max(0, selected) }))} onKeyDown={onKey}>
      {current?.glyph ? <span className="bdd-glyph" aria-hidden="true">{current.glyph}</span> : null}
      <span className="bdd-value">{current ? current.label : placeholder}{current?.badge ? <span className="bdd-badge"> · {current.badge}</span> : null}</span>
      <svg className="bdd-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
    </button>
    <ul ref={list} id={listId} className="bdd-list" role="listbox" tabIndex={-1} aria-labelledby={labelId} hidden={!open}
      aria-activedescendant={open && options[state.active] ? `${id}-option-${state.active}` : undefined} onKeyDown={onKey}>
      {options.map((option, index) => <li key={`${option.id}:${index}`} id={`${id}-option-${index}`} role="option" data-bdd-index={index}
        className={`bdd-option${option.divider ? ' bdd-divided' : ''}`} aria-selected={index === selected}
        data-active={open && index === state.active ? 'true' : undefined}
        onPointerMove={() => { if (state.active !== index) setState(current => ({ ...current, active: index })); }}
        onClick={() => pick(index)}>
        {option.glyph ? <span className="bdd-glyph" aria-hidden="true">{option.glyph}</span> : null}
        <span className="bdd-option-label">{option.label}</span>
        {option.badge ? <span className="bdd-badge"> · {option.badge}</span> : null}
      </li>)}
    </ul>
  </div>;
}
