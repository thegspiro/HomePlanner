// Isolated browser fixture. This bundle replaces every consumed API method and
// refuses fetch; it cannot reach Burrow authentication, Home Assistant or MA.
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { api, type MapControls, type MapDevice, type MapMusicItem } from '../../client/src/api.ts';
import { MapMusicModal } from '../../client/src/screens/MapMusic.tsx';
import '../../design/tokens.css';

const kitchen = 'media_player.starter_kitchen';
const bedroom = 'media_player.starter_primary_bedroom';
const tv = 'media_player.starter_living_room';
const device = (id: string, name: string, room: string): MapDevice => ({ entity_id: id, kind: 'media', display_name: name, state: 'playing', room, floor: 1, x: 10, y: 10, hero: 1, room_x: null, room_y: null, extra: { title: 'Morning in the Garden', artist: 'Fixture Orchestra', speaker: true, group_members: [id], tv_audio: id === tv } });
let payload: MapControls = {
  version: 1, server_time: new Date().toISOString(), sync: { mode: 'push', fresh: true, last_success: new Date().toISOString() },
  devices: [device(kitchen, 'Kitchen speaker', 'kitchen'), device(bedroom, 'Bedroom speaker', 'master'), device(tv, 'Living room speaker', 'living')], spells: [],
  environment: { timezone: 'America/Chicago', sun: null, weather: null },
  music: { available: true, message: null, speakers: [kitchen, bedroom, tv], topology: 'fixture-topology-1' },
};
const fixtures = Array.from({ length: 44 }, (_, index): MapMusicItem => ({ selection: `fixture-selection-${index}`, title: index === 0 ? 'Morning in the Garden' : `Family playlist ${index + 1}`, artist: 'Fixture Orchestra', type: index % 2 === 0 ? 'playlist' : 'track' }));
const commands: unknown[] = [];
const requests: string[] = [];
let sequence = 1, delay = 40, outcome: 'confirmed' | 'unknown' | 'partial' = 'confirmed';
let pageRevision = 0;
const freshItems = (items: MapMusicItem[]) => { const revision = ++pageRevision; return items.map(item => ({ ...item, selection: `${item.selection}-page-${revision}` })); };
async function wait(signal?: AbortSignal) {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener('abort', abort);
    const timer = setTimeout(() => { cleanup(); resolve(); }, delay);
    const abort = () => { clearTimeout(timer); cleanup(); reject(new DOMException('Aborted', 'AbortError')); };
    signal?.addEventListener('abort', abort, { once: true });
  });
}
api.mapControls = async signal => { requests.push('controls'); await wait(signal); return structuredClone({ ...payload, server_time: new Date().toISOString() }); };
api.mapMusicLibrary = async (offset = 0, signal) => { requests.push(`library:${offset}`); await wait(signal); return { ok: true, items: freshItems(fixtures.slice(offset, offset + 20)), next_offset: offset + 20 < fixtures.length ? offset + 20 : null }; };
api.mapMusicSearch = async (query, offset = 0, signal) => { requests.push(`search:${query}:${offset}`); await wait(signal); const items = fixtures.filter(item => `${item.title} ${item.artist}`.toLowerCase().includes(query.toLowerCase())); return { ok: true, items: freshItems(items.slice(offset, offset + 20)), next_offset: offset + 20 < items.length ? offset + 20 : null }; };
api.mapMusicPlay = async (body, signal) => {
  commands.push(structuredClone(body)); await wait(signal);
  if (body.topology !== payload.music.topology) throw Object.assign(new Error('Speaker topology changed'), { status: 409 });
  return { ok: true, outcome, affected: body.target === 'all' ? payload.music.speakers : [body.entity_id], message: outcome === 'confirmed' ? undefined : 'Fixture playback could not be fully confirmed.' };
};
api.mapMusicControl = async (body, signal) => { commands.push(structuredClone(body)); await wait(signal); return { ok: true, outcome, affected: [body.entity_id] }; };
window.fetch = (() => Promise.reject(new Error('Network fetch is disabled in the Map music fixture.'))) as unknown as typeof fetch;

const fixture = {
  commands, requests,
  topology() { payload.music.topology = `fixture-topology-${++sequence}`; },
  offline() { payload.sync.fresh = false; payload.sync.mode = 'offline'; payload.music.available = false; payload.music.message = 'The house connection is not current.'; },
  healthy() { payload.sync.fresh = true; payload.sync.mode = 'push'; payload.music.available = true; payload.music.message = null; },
  unavailable() { payload.devices[1].state = 'unavailable'; },
  grouped() { payload.devices[0].extra!.group_members = [kitchen, bedroom]; payload.devices[1].extra!.group_members = [kitchen, bedroom]; fixture.topology(); },
  result(value: typeof outcome) { outcome = value; },
  delay(ms: number) { delay = Math.max(0, Math.min(ms, 30_000)); },
};
(window as unknown as { __mapMusicFixture: typeof fixture }).__mapMusicFixture = fixture;
function Fixture() {
  const [open, setOpen] = useState(true);
  const [, repaint] = useState(0);
  useEffect(() => { const timer = setInterval(() => repaint(value => value + 1), 200); return () => clearInterval(timer); }, []);
  const tools = [
    ['Change topology', () => fixture.topology()], ['Group rooms', () => fixture.grouped()],
    ['House offline', () => fixture.offline()], ['House healthy', () => fixture.healthy()], ['Bedroom unavailable', () => fixture.unavailable()],
    ['Result partial', () => fixture.result('partial')], ['Result unknown', () => fixture.result('unknown')], ['Result confirmed', () => fixture.result('confirmed')],
    ['Slow responses', () => fixture.delay(3_000)], ['Fast responses', () => fixture.delay(40)],
  ] as const;
  return <main style={{ minHeight: '100dvh', padding: '2rem', background: 'var(--bg)', color: 'var(--on-bg)', fontFamily: 'var(--body)' }}>
    <h1>Map music fixture</h1><p>Synthetic data only. Network requests are disabled.</p>
    <button type="button" onClick={() => setOpen(true)}>Open kitchen music</button>
    {open ? <MapMusicModal device={payload.devices[0]} onClose={() => setOpen(false)} /> : null}
    <aside aria-label="Fixture controls" style={{ position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 200, padding: '.5rem', background: 'var(--surface)', color: 'var(--ink)', borderTop: '2px solid var(--line)', fontSize: '14px' }}>
      <details><summary>Fixture controls · {commands.length} commands · {requests.length} reads</summary>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.4rem' }}>{tools.map(([name, run]) => <button type="button" key={name} onClick={() => { run(); repaint(value => value + 1); }}>{name}</button>)}</div>
        <pre aria-label="Fixture trace" style={{ whiteSpace: 'pre-wrap', maxHeight: '8rem', overflow: 'auto' }}>{JSON.stringify({ command_count: commands.length, request_count: requests.length, last_command: commands.at(-1) ?? null, last_request: requests.at(-1) ?? null, topology: payload.music.topology, result: outcome }, null, 2)}</pre>
      </details>
    </aside>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
