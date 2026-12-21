import { useEffect } from 'react';
import type { SeasonPayload } from '../../shared/christmas.ts';

/** Put a season's look on the document: every colour and drawing hangs from <html data-theme>. */
export function paintSeason(season: SeasonPayload, root: { dataset: DOMStringMap }): void {
  if (root.dataset.theme !== season.theme) root.dataset.theme = season.theme;
}

/** Repaint the document whenever the season's look changes; null leaves the look the server stamped. */
export function usePaintedSeason(season: SeasonPayload | null): void {
  useEffect(() => {
    if (!season || typeof document === 'undefined') return;
    paintSeason(season, document.documentElement);
  }, [season?.theme]);
}
