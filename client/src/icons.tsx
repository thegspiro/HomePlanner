/**
 * THE DRAWN ICONS — one family of line glyphs, taken from the approved home
 * mockup (`design/home-mockup.html`, 2026-09-26).
 *
 * They replace emoji on the home page, the menu and the phone bar. Every icon
 * is stroked in `currentColor`, so it takes whichever ink scale the element
 * around it uses: a cream card's `--ink*`, the ground's `--on-*`. No icon here
 * carries a colour of its own.
 *
 * Presentation only. An icon is always `aria-hidden`; the word beside it is
 * what a screen reader (and a colourblind reader) goes by.
 */

const PATHS = {
  music: <><path d="M10 18V5l10-2v13M10 8l10-2" /><ellipse cx="7" cy="18" rx="3" ry="2" /><ellipse cx="17" cy="16" rx="3" ry="2" /></>,
  book: (
    <>
      <path d="M3 5.5c3-1.5 6-1.5 9 .5 3-2 6-2 9-.5V19c-3-1.5-6-1.5-9 .5-3-2-6-2-9-.5z" />
      <path d="M12 6v13.5" />
    </>
  ),
  orb: (
    <>
      <circle cx="12" cy="11" r="7" />
      <path d="M8.6 9.6a3.8 3.8 0 0 1 2.9-2.5" />
      <path d="M8 20.5h8" />
    </>
  ),
  candle: (
    <>
      <path d="M8.5 21h7" />
      <rect x="9.5" y="10" width="5" height="11" rx="1" />
      <path d="M12 3c1.7 2 1.7 3.5 0 5-1.7-1.5-1.7-3 0-5z" />
    </>
  ),
  letter: (
    <>
      <rect x="3" y="6" width="18" height="13" rx="1.5" />
      <path d="M3.5 7l8.5 6.5L20.5 7" />
    </>
  ),
  door: (
    <>
      <path d="M6 21V4h12v17" />
      <path d="M3.5 21h17" />
      <path d="M14.5 12.5h.01" />
    </>
  ),
  quill: (
    <>
      <path d="M20 4C13 5 9 10 7 17" />
      <path d="M20 4c-1 6-5 10-11 11" />
      <path d="M4 20l3-3" />
    </>
  ),
  school: (
    <>
      <path d="M2 9l10-4 10 4-10 4z" />
      <path d="M6 11v5c3 2 9 2 12 0v-5" />
      <path d="M22 9v5" />
    </>
  ),
  tv: (
    <>
      <rect x="3" y="5" width="18" height="12" rx="1.5" />
      <path d="M8 21h8M12 17v4" />
    </>
  ),
  video: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M10 9l5 3-5 3z" />
    </>
  ),
  cal: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="1.5" />
      <path d="M3.5 9.5h17M8 3v4M16 3v4" />
    </>
  ),
  home: (
    <>
      <path d="M4 11l8-7 8 7" />
      <path d="M6 9.5V20h12V9.5" />
    </>
  ),
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  gear: (
    <>
      <path d="M10 2h4l.5 2.1 1.6.7 1.9-1.1 2.8 2.8-1.1 1.9.7 1.6L22 10v4l-2.1.5-.7 1.6 1.1 1.9-2.8 2.8-1.9-1.1-1.6.7L14 22h-4l-.5-2.1-1.6-.7-1.9 1.1-2.8-2.8 1.1-1.9-.7-1.6L2 14v-4l2.1-.5.7-1.6-1.1-1.9 2.8-2.8 1.9 1.1 1.6-.7z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  dots: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3" strokeLinecap="round" />,
  close: <path d="M5 5l14 14M19 5L5 19" />,
  keys: (
    <>
      <rect x="2.5" y="6" width="19" height="12" rx="1.5" />
      <path d="M6 10h1M9.5 10h1M13 10h1M16.5 10h1M7 14h10" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="12" r="4" />
      <path d="M12 12h9M18 12v3M21 12v2" />
    </>
  ),
  map: (
    <>
      <path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z" />
      <path d="M9 4v14M15 6v14" />
    </>
  ),
  basket: (
    <>
      <path d="M3 10h18l-2 10H5z" />
      <path d="M8 10l4-6 4 6" />
    </>
  ),
  note: (
    <>
      <path d="M5 4h10l4 4v12H5z" />
      <path d="M8 11h8M8 15h5" />
    </>
  ),
  lift: <path d="M6 8v8M18 8v8M3 10v4M21 10v4M6 12h12" />,
  arcade: (
    <>
      <rect x="3" y="8" width="18" height="10" rx="4" />
      <path d="M8 11v4M6 13h4" />
      <path d="M16 12h.01M17.5 14.5h.01" />
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="8" r="3" />
      <circle cx="17" cy="9" r="2.3" />
      <path d="M3.5 20c.5-4 3-6 5.5-6s5 2 5.5 6" />
      <path d="M15 14.5c2.5 0 4.5 1.8 5 5" />
    </>
  ),
  broom: (
    <>
      <path d="M14 3l-4 10" />
      <path d="M6 13h8l2 8H4z" />
    </>
  ),
  chev: <path d="M9 6l6 6-6 6" />,
  chevLeft: <path d="M15 6l-6 6 6 6" />,
  /** Gringotts: a columned bank vault. */
  vault: (
    <>
      <path d="M3 10l9-6 9 6" />
      <path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8" />
      <path d="M3 20h18" />
    </>
  ),
  /** The Pensieve: a stone basin on two feet, memory rising out of it. */
  basin: (
    <>
      <path d="M4 10h16c0 4.5-3.2 8-8 8s-8-3.5-8-8z" />
      <path d="M8 18l-1.5 2.5M16 18l1.5 2.5" />
      <path d="M6.5 10c1.5-2.2 3.4-3.3 5.5-3.3s4 1.1 5.5 3.3" />
      <path d="M9.5 7.5l1-2M14.5 7.5l-1-2" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  play: <path d="M8 5.5v13l10-6.5z" />,
  cake: (
    <>
      <path d="M4 20h16v-7H4z" />
      <path d="M4 16c2 1.5 4-1.5 6 0s4-1.5 6 0 4-1.5 4 0" />
      <path d="M12 13V9" />
      <path d="M12 4.5c.9 1 .9 2 0 2.6-.9-.6-.9-1.6 0-2.6z" />
    </>
  ),
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  arrowLeft: <path d="M19 12H5M11 6l-6 6 6 6" />,
  pause: <path d="M9 6v12M15 6v12" />,
  /** Up and down: a drag handle that moves a thing on the page. */
  updown: <path d="M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4" />,
  owl: (
    <>
      <path d="M6 9c0-3 2.7-5 6-5s6 2 6 5v5c0 3.6-2.7 6-6 6s-6-2.4-6-6z" />
      <circle cx="9.6" cy="10.5" r="1.7" />
      <circle cx="14.4" cy="10.5" r="1.7" />
      <path d="M11 13.6l1 1.2 1-1.2" />
      <path d="M6.5 5l1.8 1.8M17.5 5l-1.8 1.8" />
    </>
  ),
  /** The quiet fallback for a place the menu has not been taught a drawing for. */
  // The Christmas door (2026-11-10): a small fir, in the same line weight as every other door.
  tree: (
    <>
      <path d="M12 3l-5 7h3l-4 6h12l-4-6h3z" />
      <path d="M12 16v4" />
    </>
  ),
  dot: <circle cx="12" cy="12" r="4" />,
  // tracked issue: the urgent mark (always with the word "Urgent"), a tick for Prayed, a clock for the last day.
  flag: <><path d="M5 21V4" /><path d="M5 4.5h12l-2.5 4 2.5 4H5" /></>,
  check: <path d="M20 6L9 17l-5-5" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  // tracked issue (design/prayer-folders-mockup.html): a folder on each folder tab, a lock on who can see it.
  folder: <path d="M3 7.5V18a1.5 1.5 0 0 0 1.5 1.5h15A1.5 1.5 0 0 0 21 18V9a1.5 1.5 0 0 0-1.5-1.5h-7L10 5H4.5A1.5 1.5 0 0 0 3 6.5z" />,
  lock: <><rect x="5" y="10.5" width="14" height="9.5" rx="1.5" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" /></>,
} as const;

export type IconName = keyof typeof PATHS;

export const ICON_NAMES = Object.keys(PATHS) as IconName[];

export function Icon({ name, className = 'i' }: { name: IconName; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}

/**
 * The gold seal a finished thing wears. It is a SHAPE — a filled disc with a
 * tick through it — and it never travels without the word "Done" or "read"
 * beside it: Alex is colourblind, so no state on this page rides on colour.
 */
export function Seal({ className = 'seal' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 26 26" aria-hidden="true" focusable="false">
      <circle cx="13" cy="13" r="12" />
      <path d="M8 13.4l3.4 3.3L18.2 9.6" />
    </svg>
  );
}
