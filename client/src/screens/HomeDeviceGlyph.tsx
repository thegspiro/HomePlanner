/**
 * The hand-drawn marks for a lock, a garage door, a fan and a thermostat, on the signed-in Map and the kitchen wall.
 * Every state is a shape, never a colour alone: an open shackle, a raised door, a turning fan's draught, and dashes
 * for anything out of reach. Ink comes from map-home-device.css.
 */
import type { ReactElement } from 'react';
import type { MapDevice } from '../api.ts';
import type { HomeKind } from './map-home-device.ts';
import './map-home-device.css';

export function HomeDeviceGlyph({ kind, state }: { kind: HomeKind; state: MapDevice['state'] }): ReactElement {
  const na = state === 'unavailable' || state === 'unknown';
  const shut = state === 'locked' || state === 'locking' || state === 'closed' || state === 'closing' || na;
  return (
    <svg className={`home-glyph${na ? ' is-na' : ''}`} viewBox="0 0 24 24" aria-hidden="true">
      {kind === 'lock' ? (
        <>
          <path d={shut ? 'M7.5 11V7.5a4.5 4.5 0 0 1 9 0V11' : 'M7.5 11V6a4.5 4.5 0 0 1 8.6-1.8'} />
          <rect className="is-body" x="4.5" y="11" width="15" height="10.5" rx="2" />
          <path d="M12 15v3" />
        </>
      ) : kind === 'garage' ? (
        <>
          <path className="is-body" d="M2.5 9.5 12 3l9.5 6.5V21.5h-19z" />
          {shut ? <path d="M6.5 21V11.5h11V21M6.5 14.7h11M6.5 17.9h11" /> : <path d="M6.5 21V11.5h11V21M6.5 13.5h11" />}
        </>
      ) : kind === 'fan' ? (
        <>
          {[0, 120, 240].map((turn) => (
            <path key={turn} className="is-body" transform={`rotate(${turn} 12 12)`} d="M12 12C8.5 9 8.6 3.4 12 3c3.4.4 3 5.6 0 9z" />
          ))}
          <circle className="is-dot" cx="12" cy="12" r="1.8" />
          {state === 'on' ? <path d="M20.5 5.5a11 11 0 0 1 2 6.5M3.5 18.5a11 11 0 0 1-2-6.5" /> : null}
        </>
      ) : (
        <>
          <path className="is-body" d="M9 13.5V5a3 3 0 0 1 6 0v8.5a5 5 0 1 1-6 0z" />
          <circle className="is-dot" cx="12" cy="17.5" r="2.4" />
          <path d="M12 16V8" />
        </>
      )}
    </svg>
  );
}
