import { goTo, REMEMBRALL_PATHS } from './paths.ts';

/** Edit. A stub until P8c builds it ; dormant, like every screen in this folder. */
export function CardEditor({ go }: { note: string; deck: string | null; go: (to: string) => void }) {
  return (
    <section className="ak-stub" aria-label="Edit">
      <p className="ak-empty">Edit is not built yet.</p>
      <a className="ak-link" href={REMEMBRALL_PATHS.decks()} onClick={goTo(go, REMEMBRALL_PATHS.decks())}>Decks</a>
    </section>
  );
}
