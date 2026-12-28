/**
 * The Faces page's small shared pieces: a person in a gold ring and the bar's back button. FacesSection.tsx and
 * LinkPicker.tsx both draw them (people linking, plan 2026-12-21, Task 3).
 */
import { useEffect, useState } from 'react';

function letterOf(name: string): string {
  return (Array.from(name.trim())[0] ?? '').toLocaleUpperCase('en-US');
}

/** A person in a gold ring: their face, or their letter. */
export function Ring({ face, name, big = false }: { face: string | null; name: string; big?: boolean }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [face]);
  return (
    <span className="wsf-ring" data-big={big ? 'true' : undefined}>
      {face && !broken ? <img src={face} alt="" onError={() => setBroken(true)} /> : <b aria-hidden="true">{letterOf(name)}</b>}
    </span>
  );
}

export function BackButton({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <button type="button" className="wsf-back" aria-label={label} onClick={onBack}>
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 5l-7 7 7 7" /></svg>
    </button>
  );
}
