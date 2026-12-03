import { Masthead } from './ui.tsx';

/**
 * The page head at every width for a screen that has no phone title of its
 * own: the shared Masthead, plus the page's one h1 for assistive tech. Since
 * the 2026-11-01 phone pass it is the phone's head too (`.desk-head`, shown
 * below 1100 px by app.css), so the page has exactly one head and one h1 at
 * either width. The wrapper keeps `.desk-only` because desk selectors read it
 * (prayer-session.css `.pcs-screen > :not(.desk-only)`); the name stays so the
 * pages that mount it need no other change.
 */
export function DeskMasthead({ heading, title, sub }: { heading: string; title: string; sub?: string }) {
  return (
    <div className="desk-only desk-head">
      <h1 className="pvisually-hidden">{heading}</h1>
      <Masthead title={title} sub={sub} />
    </div>
  );
}
