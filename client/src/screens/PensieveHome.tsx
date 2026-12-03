import type { PensieveWidget } from '../api.ts';
import { pensieveHomeRow } from '../pensieve.ts';
import '../pensieve.css';

/**
 * The Pensieve's row in The house card (home mockup A, C29): one line naming
 * today's memory, a strip of one photo per year with its year under it, a
 * "+N more" tile, and how many years of this day there are. The whole row is
 * one button to `/pensieve`. When there is nothing to show it is one plain
 * line (C33) — never an error, never a blank row.
 *
 * Every element here sits on the cream sheet, so every word takes `--ink*`.
 */
export function PensieveHomeRow({
  widget,
  go,
  now = new Date(),
}: {
  widget: PensieveWidget;
  go: (href: string) => void;
  now?: Date;
}) {
  const model = pensieveHomeRow(widget, now);
  return (
    <button className="home-hrow pv-hrow" type="button" data-href="/pensieve" onClick={() => go('/pensieve')}>
      <span className="home-hk">Pensieve</span>
      {model.kind === 'line' ? (
        <span className="home-hv">
          <span className="pv-hline" data-pensieve-status={widget.status}>{model.line}</span>
        </span>
      ) : (
        <span className="home-hv">
          <span className="pv-hline">{model.title}</span>
          <span className="pv-strip">
            {model.strip.map((photo) => (
              <span className="pv-strip-cell" key={photo.year}>
                <img src={photo.thumb} alt={`${photo.year}, ${photo.ago}`} loading="lazy" decoding="async" />
                <span className="pv-strip-year" aria-hidden="true">{photo.year}</span>
              </span>
            ))}
            {model.more > 0 ? (
              <span className="pv-strip-more">+{model.more}<br />more</span>
            ) : null}
          </span>
          <span className="pv-hmeta">{model.meta}</span>
        </span>
      )}
    </button>
  );
}
