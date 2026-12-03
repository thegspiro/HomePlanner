import { useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { createDinnerCallControl, type DinnerCallState } from './map-dinner.ts';

export function DinnerCallView({ ready, state = { phase: 'idle', message: '' }, onPress }: {
  ready: boolean;
  state?: DinnerCallState;
  onPress?: () => void;
}) {
  const label = ready && state.phase === 'armed' ? 'Tap again to call dinner'
    : ready && state.phase === 'sending' ? 'Calling dinner…' : 'Call dinner';
  return (
    <section className="map-dinner" aria-label="Dinner call">
      <button type="button" className="map-spell-button" disabled={!ready || state.phase === 'sending'}
        aria-describedby="map-dinner-status" onClick={onPress}>{label}</button>
      <p id="map-dinner-status" role="status">{ready ? state.message : 'Not set up'}</p>
    </section>
  );
}

export function MapDinner({ ready }: { ready: boolean }) {
  const [state, setState] = useState<DinnerCallState>({ phase: 'idle', message: '' });
  const control = useRef<ReturnType<typeof createDinnerCallControl> | null>(null);
  useEffect(() => {
    setState({ phase: 'idle', message: '' });
    if (!ready) return;
    const active = createDinnerCallControl({ send: api.callDinner, changed: setState });
    control.current = active;
    return () => { active.dispose(); control.current = null; };
  }, [ready]);
  return <DinnerCallView ready={ready} state={state} onPress={() => { void control.current?.press(); }} />;
}
