/** Browser-only fixture: bundle to a local HTML file, no server or live data. */
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReviewCard, ReviewMasthead, reviewSub } from '../../client/src/screens/Review.tsx';
import { CLOZE_CARD, READ_CARD } from './remembrall-review-cards.ts';
import {
  measureReviewGeometry,
  reviewGeometryFailures,
} from './remembrall-review-geometry.ts';
import '../../client/src/app.css';
import '../../client/src/family-shell.css';

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'base';

const answers: number[] = [];

/** The work surface exactly as `Review` assembles it, for one rung. */
function screen(rung: 'read' | 'cloze', shown: boolean) {
  const card = rung === 'cloze' ? CLOZE_CARD : READ_CARD;
  return (
    <div className="app">
      <div className="weave" />
      <div className="inner touch">
        <ReviewMasthead onLeave={() => undefined} sub={reviewSub(card, 0, 11)} />
        <div style={{ height: 16 }} />
        <div className="pad">
          <ReviewCard
            card={card}
            shown={shown}
            busy={false}
            scrambleOrder={[]}
            scrambleFocus={null}
            onScrambleAction={() => undefined}
            onReveal={() => undefined}
            onAnswer={(rating) => answers.push(rating)}
          />
          {/* The tray is ground furniture, reproduced so it is measured too. */}
          <div className="tray">
            <button className="quietly" type="button">↶ Undo</button>
            <span className="grow" />
            <button className="quietly" type="button">⋯ More</button>
          </div>
        </div>
      </div>
    </div>
  );
}

const rung = params.get('rung') === 'cloze' ? 'cloze' : 'read';
// A cloze rung is only interesting once the grades are on screen — the four
// answer buttons are the widest row the work surface ever has to fit.
createRoot(document.getElementById('root')!).render(
  screen(rung, rung === 'cloze' && !params.has('hidden')),
);

Object.assign(globalThis, { burrowAnswers: () => answers });

/**
 * `?measure=1` — the real-engine geometry pass.
 *
 * Each viewport is a `srcdoc` iframe sized to an exact pixel width, so the
 * app's own media queries evaluate against a genuine viewport rather than a
 * container. A srcdoc iframe inherits its parent's origin, which is what lets
 * the parent read `contentDocument` from a `file://` page; a `<base>` element
 * gives its relative stylesheet href something to resolve against.
 *
 * The result is written into the DOM rather than returned, so it can be read
 * with a plain text read and needs no script injection.
 */
if (params.has('measure')) {
  const href = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"]')?.href;
  const out = document.createElement('pre');
  out.id = 'fixture-geometry';
  out.style.cssText =
    'white-space:pre-wrap;overflow-wrap:anywhere;font:12px monospace;margin:0;padding:8px;background:#fff;color:#000';
  out.textContent = href ? 'measuring…' : 'no stylesheet link found; nothing measured';
  document.body.prepend(out);

  const rows: unknown[] = [];
  let pending = 0;
  if (href) {
    for (const which of ['read', 'cloze'] as const) {
      for (const width of [390, 820] as const) {
        const frame = document.createElement('iframe');
        frame.style.cssText = `width:${width}px;height:1400px;border:0;display:block`;
        frame.srcdoc =
          '<!doctype html><html><head><meta charset="utf-8">' +
          `<base href="${location.href}"><link rel="stylesheet" href="${href}">` +
          `</head><body style="margin:0">${renderToStaticMarkup(
            screen(which, which === 'cloze'),
          )}</body></html>`;
        pending += 1;
        frame.addEventListener('load', () => {
          const doc = frame.contentDocument!;
          const geometry = measureReviewGeometry(doc, which);
          rows.push({ geometry, failures: reviewGeometryFailures(geometry) });
          pending -= 1;
          if (pending === 0) out.textContent = JSON.stringify(rows, null, 1);
        });
        document.body.append(frame);
      }
    }
  }
}
