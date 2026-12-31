/**
 * THE KEEPER'S DESK — Connections, the weather's card (approved mockup 2026-12-31).
 *
 * A parent searches for the house's town and saves it, and the wall and the slips have a real forecast with no Home
 * Assistant and no key (server/weather-place.ts). Home Assistant's own forecast still comes first when there is one.
 */
import { useRef, useState, type ReactNode } from 'react';
import { api, type AdminConnection, type AdminFoundPlace, type AdminWeather } from '../api.ts';

const failure = (error: unknown): string => (error instanceof Error ? error.message : 'The Keeper\u2019s Desk did not answer.');
const Problem = ({ problem }: { problem: string }) => <p className="cn-problem" role="alert"><b>What&apos;s wrong</b><br />{problem}</p>;

export type WeatherHomeProps = {
  weather: AdminWeather;
  demo: boolean;
  problem: string | null;
  busy: boolean;
  removing: boolean;
  onSet: () => void;
  onRemove: () => void;
  onConfirmRemove: () => void;
  onKeep: () => void;
};

export function WeatherHomeView(p: WeatherHomeProps) {
  const { place, from_house } = p.weather;
  return (
    <>
      {p.problem ? <Problem problem={p.problem} /> : null}
      <p className="cn-how">
        {place
          ? from_house
            ? 'Home Assistant\u2019s forecast is used first. This place fills in when it can\u2019t answer.'
            : 'If you connect Home Assistant later, its forecast is used first and this one fills in when it can\u2019t answer.'
          : from_house
            ? 'The forecast comes from Home Assistant. Set your town as well, and it fills in when Home Assistant can\u2019t answer.'
            : `${p.demo ? 'The weather shown now is a sample. ' : ''}Tell the planner your town or ZIP code to get a real forecast. No account, key or Home Assistant is needed.`}
      </p>
      {p.removing ? (
        <div className="cn-confirm" role="alertdialog" aria-label="Remove the location?">
          <span><b>Remove the location?</b><br />Open-Meteo is no longer asked for the weather.</span>
          <div className="cn-actions">
            <button className="btn btn-danger" type="button" disabled={p.busy} onClick={() => p.onConfirmRemove()}>Remove it</button>
            <button className="btn btn-quiet" type="button" disabled={p.busy} onClick={() => p.onKeep()}>Keep it</button>
          </div>
        </div>
      ) : (
        <div className="cn-links">
          <button className={place ? 'btn btn-quiet' : 'btn'} type="button" disabled={p.busy} onClick={() => p.onSet()}>{place ? 'Change the location' : 'Set the location'}</button>
          {place ? <button className="btn btn-quiet btn-danger" type="button" disabled={p.busy} onClick={() => p.onRemove()}>Remove</button> : null}
        </div>
      )}
      {place ? <p className="cn-aside">Weather data by <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo.com</a></p> : null}
    </>
  );
}

export type WeatherFormProps = {
  query: string;
  /** What the last search found, or null before one. */
  places: AdminFoundPlace[] | null;
  /** Which of them is chosen. */
  picked: number;
  problem: string | null;
  busy: 'find' | 'save' | null;
  onQuery: (value: string) => void;
  onFind: () => void;
  onPick: (index: number) => void;
  onSave: () => void;
  onCancel: () => void;
};

export function WeatherFormView(p: WeatherFormProps) {
  const busy = p.busy !== null;
  const canFind = p.query.trim().length >= 2;
  const found = p.places?.length ? p.places : null;
  return (
    <form className="cn-form" onSubmit={(event) => { event.preventDefault(); if (busy) return; if (found) p.onSave(); else if (canFind) p.onFind(); }}>
      <div className="cn-field">
        <label htmlFor="cn-weather-query">Town or ZIP code</label>
        <input id="cn-weather-query" className="cn-in" type="text" autoComplete="off" maxLength={120} value={p.query} disabled={busy}
          onChange={(event) => { const { value } = event.target; p.onQuery(value); }} />
        <span className="cn-help">Sent to Open-Meteo, a free weather service, to find the place.</span>
      </div>
      <div className="cn-actions">
        <button className="btn btn-secondary" type={found ? 'button' : 'submit'} disabled={busy || !canFind} onClick={found ? () => p.onFind() : undefined}>{p.busy === 'find' ? 'Looking\u2026' : 'Find'}</button>
        {found ? null : <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => p.onCancel()}>Cancel</button>}
      </div>
      {p.problem ? <Problem problem={p.problem} /> : null}
      {p.places && !found ? <p className="cn-aside" role="status">No place by that name. Try the town and state, or a nearby town.</p> : null}
      {found ? (
        <>
          <fieldset className="cn-uses" disabled={busy}>
            <legend className="cn-how">Which one is yours?</legend>
            <ul className="cn-picks">
              {found.map((place, i) => (
                <li key={`${place.name} ${place.latitude} ${place.longitude}`}>
                  <label className="cn-pick-head">
                    <input type="radio" name="cn-weather-place" checked={i === p.picked} onChange={() => p.onPick(i)} />
                    <span><b>{place.name}</b><small>{place.country}</small></span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          <div className="cn-actions">
            <button className="btn" type="submit" disabled={busy}>{p.busy === 'save' ? 'Saving\u2026' : 'Save'}</button>
            <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => p.onCancel()}>Cancel</button>
          </div>
        </>
      ) : null}
    </form>
  );
}

export function WeatherConnection({ connection, onChanged, children }: {
  connection: AdminConnection & { weather: AdminWeather };
  onChanged: () => void;
  children: (parts: { body: ReactNode }) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<AdminFoundPlace[] | null>(null);
  const [picked, setPicked] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState<'find' | 'save' | null>(null);
  // Set at the tap, so a second tap before the next draw sends nothing.
  const sending = useRef(false);

  async function run(what: 'find' | 'save', work: () => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(what);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(failure(error));
    } finally {
      sending.current = false;
      setBusy(null);
    }
  }

  if (open) {
    return children({ body: (
      <WeatherFormView query={query} places={places} picked={picked} problem={problem} busy={busy}
        onQuery={(value) => { setQuery(value); setPlaces(null); setProblem(null); }}
        onFind={() => void run('find', async () => {
          const read = await api.adminWeatherSearch(query.trim());
          if (!read.ok) { setProblem(read.problem); return; }
          setPicked(0);
          setPlaces(read.places);
        })}
        onPick={setPicked}
        onSave={() => void run('save', async () => {
          const place = places?.[picked];
          if (!place) return;
          await api.adminWeatherSave({ name: place.name, latitude: place.latitude, longitude: place.longitude, unit: place.unit });
          setOpen(false);
          onChanged();
        })}
        onCancel={() => { setProblem(null); setOpen(false); }} />
    ) });
  }
  return children({ body: (
    <WeatherHomeView weather={connection.weather} demo={connection.state === 'demo'} problem={problem ?? connection.problem} busy={busy !== null} removing={removing}
      onSet={() => { setQuery(''); setPlaces(null); setPicked(0); setProblem(null); setRemoving(false); setOpen(true); }}
      onRemove={() => setRemoving(true)}
      onKeep={() => setRemoving(false)}
      onConfirmRemove={() => void run('save', async () => { await api.adminWeatherRemove(); setRemoving(false); onChanged(); })} />
  ) });
}
