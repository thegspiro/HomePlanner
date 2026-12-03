/**
 * The line marks the keyboard and pickers draw on their keys: Delete, Shift,
 * the two arrows and a tick. Drawn by stroke in the key's own ink
 * (`currentColor`), never a glyph, because the Pi has no emoji or symbol font
 * and a text mark centres by its font's metrics rather than its ink. Each is a
 * picture only: the key around it is the control, and says its job in words.
 */
export type KitIconName = 'delete' | 'shift' | 'earlier' | 'later' | 'tick';

const PATHS: Record<KitIconName, string[]> = {
  delete: ['M18 12h22v24H18L6 24z', 'M23 19l10 10M33 19L23 29'],
  shift: ['M24 7L7 25h9v15h16V25h9z'],
  earlier: ['M30 10L16 24l14 14'],
  later: ['M18 10l14 14-14 14'],
  tick: ['M10 25l9 9 19-20'],
};

export function KitIcon({ name }: { name: KitIconName }) {
  return (
    <svg className="wall-kit-icon" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      {PATHS[name].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}
