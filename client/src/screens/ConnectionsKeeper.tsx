/**
 * THE KEEPER'S DESK — Connections (spec docs/superpowers/specs/2026-12-20-connections-tab-design.md; approved mockup
 * var/mockup-draft.html, revised 2026-12-14).
 *
 * One card per connection: whether it is live, in demo mode, not set up or has a problem, its address, what the
 * house knows about it, and links to the screens that already change it. Keys and tokens are only ever named with
 * set or not set; the server never sends a value. Check again reads the tab afresh and asks Immich again. Print my
 * day queues the signed-in person's own slip through the existing test print.
 *
 * Immich has one card per server (approved mockup var/mockup-multi-server.html, Connections frames A to F): the
 * `.env` one, named and changed in `.env`, and up to three a parent adds here with a key that is sealed on the server
 * and never sent back. Add, Edit, Test, Replace and Remove all live on the cards.
 *
 * Vikunja has one card per adult (VikunjaConnection.tsx), and the AI helper and the weather set
 * themselves up on their own (AiHelperConnection.tsx, WeatherConnection.tsx).
 */
import { Fragment, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import {
  api, isRefusal, type AdminConnection, type AdminConnectionId, type AdminConnections, type AdminImmichSetup, type AdminImmichTest,
} from '../api.ts';
import { kept } from '../kept.ts';
import { words as houseWords } from '../words.ts';
import { AiHelperConnection } from './AiHelperConnection.tsx';
import { CalendarConnection } from './CalendarConnection.tsx';
import { VikunjaConnection } from './VikunjaConnection.tsx';
import { WeatherConnection } from './WeatherConnection.tsx';
import './connections-keeper.css';

/** The Keeper's Desk tabs a card can switch to in place. */
export type DeskArea = 'map' | 'music' | 'tasks' | 'printer';
type CardLink = { label: string; href: string; area?: DeskArea; main?: boolean };

/** The repository's docs on GitHub: the app does not serve docs/. */
const GUIDE = 'https://github.com/thegspiro/HomePlanner/blob/main/docs/';

const ICON: Record<AdminConnectionId, ReactNode> = {
  calendar: <><rect x="3.5" y="5" width="17" height="15" rx="1.5" /><path d="M3.5 9.5h17M8 3v4M16 3v4" /></>,
  immich: <><path d="M3 10h18c0 5-4 8-9 8s-9-3-9-8z" /><path d="M8 7c1-2 3-2 4 0s3 2 4 0" /></>,
  'home-assistant': <><path d="M3 11l9-7 9 7" /><path d="M5.5 9.5V20h13V9.5" /><path d="M10 20v-5h4v5" /></>,
  weather: <><circle cx="9" cy="9" r="3.5" /><path d="M9 2.5v1.5M2.5 9H4M4.4 4.4l1 1M13.6 4.4l-1 1M4.4 13.6l1-1" /><path d="M9.5 19.5h8a3.2 3.2 0 0 0 .3-6.4 4.6 4.6 0 0 0-8.7 1 2.8 2.8 0 0 0 .4 5.4z" /></>,
  music: <><path d="M9 18V6l11-2v12" /><circle cx="6.5" cy="18" r="2.5" /><circle cx="17.5" cy="16" r="2.5" /></>,
  printer: <><path d="M7 9V3.5h10V9" /><rect x="3.5" y="9" width="17" height="7.5" rx="1.5" /><path d="M7 14h10v6.5H7z" /><path d="M9.5 17h5" /></>,
  ai: <><path d="M10 4l1.8 4.7L16.5 10.5l-4.7 1.8L10 17l-1.8-4.7L3.5 10.5l4.7-1.8z" /><path d="M18 15l.8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8z" /></>,
  tasks: <><path d="M19 3l-7 9" /><path d="M12 12c-3 0-6 2-7 8 4 0 8-1 10-4z" /></>,
  vikunja: <><path d="M4 7l1.5 1.5L8.5 5M4 16l1.5 1.5L8.5 14" /><path d="M12 7h8M12 16h8" /></>,
};

const demoLine = () => `Running on built-in demo data, so nothing is lost. To connect, set the variables below in the server\u2019s .env and restart ${houseWords().house.name}.`;
const offLine = () => `Not set up. Set the variables below in the server\u2019s .env and restart ${houseWords().house.name}.`;

const COPY: Record<AdminConnectionId, { name: string; powers: string; links: CardLink[]; how: Partial<Record<AdminConnection['state'], string>> }> = {
  calendar: {
    name: 'Google Calendar',
    powers: 'The Calendar, Today, wall event adds',
    links: [
      { label: 'Calendar desk', href: '/calendar/keeper', main: true },
      { label: 'Wall event adds', href: '/wall-settings/calendar' },
      { label: 'Setup guide', href: `${GUIDE}CALENDAR-SETUP.md` },
    ],
    how: {
      get demo() { return `${demoLine()} The setup guide walks through Google Cloud step by step.`; },
      off: 'Not connected to Google. The calendar still keeps its own events. The setup guide walks through connecting it.',
      problem: 'Open the Calendar desk to see each feed and reconnect the one that stopped.',
    },
  },
  immich: {
    name: 'Immich photos',
    get powers() { return `Pensieve, ${houseWords().dailyTitle}, face rings`; },
    links: [{ label: 'Faces', href: '/wall-settings/faces' }, { label: 'Setup guide', href: `${GUIDE}DEPLOY.md` }],
    how: {
      get demo() { return demoLine(); },
      get off() { return offLine(); },
      get problem() { return `Check the address and the API key in the server\u2019s .env (a new read-only key is made in Immich under Account Settings, API Keys), then restart ${houseWords().house.name}.`; },
    },
  },
  'home-assistant': {
    name: 'Home Assistant',
    powers: 'The Map, lights, weather, zone mode',
    links: [{ label: 'Map devices', href: '/admin#map', area: 'map', main: true }, { label: 'Setup guide', href: `${GUIDE}DEPLOY.md` }],
    how: {
      get demo() { return demoLine(); },
      get off() { return offLine(); },
      problem: 'Check that Home Assistant is running and that the long-lived token in BURROW_HASS_TOKEN still exists in your Home Assistant profile.',
    },
  },
  music: {
    name: 'Music Assistant',
    powers: 'Music, speakers, household favourites',
    links: [{ label: 'Music speakers', href: '/admin#music', area: 'music' }, { label: 'Setup guide', href: `${GUIDE}DEPLOY.md` }],
    how: {
      get demo() { return `${demoLine()} Speaker control also needs Home Assistant.`; },
      get off() { return `${offLine()} Speaker control also needs Home Assistant.`; },
      problem: 'Music plays through Home Assistant. Once Home Assistant answers again, music comes back by itself.',
    },
  },
  printer: {
    name: 'Receipt printer',
    powers: 'Daily printout slips, the wall Print button',
    links: [{ label: 'Daily printout settings', href: '/admin#printer', area: 'printer', main: true }, { label: 'Setup guide', href: `${GUIDE}DEPLOY.md` }],
    how: {
      off: 'Nothing has printed in the last 2 days. If there is no printer yet, plug a 58 mm receipt printer into the wall Pi and run setup-kiosk.sh --printer, then turn on each person\u2019s daily slip.',
      waiting: 'Nothing has collected this slip yet. The printer may be off or unplugged, or the print agent on the wall Pi may have stopped. It prints by itself once the printer is back.',
    },
  },
  tasks: {
    name: 'Tasks & Burrow Koin',
    powers: 'Chores, the coin ledger, the shop',
    links: [
      { label: 'Tasks', href: '/admin#tasks', area: 'tasks', main: true },
      { label: 'Family lists', href: '/tasks/family' },
      { label: 'Koin rules', href: '/wall-settings/pay' },
    ],
    how: {},
  },
  // Its card has steps of its own, in place of links and how (WeatherConnection.tsx).
  weather: { name: 'Weather', powers: 'The wall, the morning slips', links: [], how: {} },
  // Its card has steps of its own, in place of links and how (AiHelperConnection.tsx).
  ai: { name: 'AI helper', powers: 'Study questions, the morning summary', links: [], how: {} },
  // Its card has steps of its own, in place of links and how (VikunjaConnection.tsx).
  vikunja: { name: 'Vikunja', powers: 'Tasks, both ways', links: [], how: {} },
};

const PILL: Record<AdminConnection['state'], string> = {
  live: 'Live', demo: 'Demo', off: 'Not set up', problem: 'Problem', waiting: 'Slip waiting', house: 'In the app',
};
function pillWords(connection: AdminConnection): string {
  const server = connection.server;
  if (server?.problem || server?.trouble === 'refused') return 'Needs a key';
  if (server?.trouble === 'offline') return 'Offline';
  return connection.id === 'printer' && connection.state === 'live' ? 'Printing' : PILL[connection.state];
}

/** What a page server's card can ask for. */
export type ServerAction = 'edit' | 'key' | 'remove' | 'test';

/** Test's answer, as the form and the card say it. */
export function testWords(result: AdminImmichTest): string {
  if (!result.ok) return result.problem;
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const albums = n(result.albums, 'album', 'albums');
  const people = n(result.people, 'person', 'people');
  const reach = result.tags === null ? `${albums} and ${people} (this Immich has no tags)` : `${albums}, ${n(result.tags, 'tag', 'tags')} and ${people}`;
  return `Immich ${result.version} answered with this key and can see ${reach}.`;
}

export function TestResultView({ result }: { result: AdminImmichTest | string }) {
  if (typeof result === 'string') return <p className="cn-problem" role="status"><b>What&apos;s wrong</b><br />{result}</p>;
  return result.ok
    ? <p className="cn-sent" role="status"><b>Test passed.</b> {testWords(result)}</p>
    : <p className="cn-problem" role="status"><b>Test failed.</b><br />{result.problem}</p>;
}

export function RemoveConfirmView({ name, busy, onRemove, onKeep }: { name: string; busy: boolean; onRemove: () => void; onKeep: () => void }) {
  return (
    <div className="cn-confirm" role="alertdialog" aria-label={`Remove ${name}?`}>
      <span>
        <b>Remove {name}?</b><br />
        Its photos leave the house&apos;s screens. Its face links and wall picks are deleted. The photos in Immich itself are not touched.
      </span>
      <div className="cn-actions">
        <button className="btn btn-danger" type="button" disabled={busy} onClick={() => onRemove()}>Remove {name}</button>
        <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => onKeep()}>Keep it</button>
      </div>
    </div>
  );
}

/**
 * On Home Assistant's card: the sample house's devices an earlier version saved on the Map as real ones. The
 * confirm names each, and only those named are cleared.
 */
export function SampleDevicesView({ samples, confirming, busy, note, onAsk, onClear, onKeep }: {
  samples: readonly { entity_id: string; name: string }[];
  confirming: boolean;
  busy: boolean;
  note: string | null;
  onAsk: () => void;
  onClear: () => void;
  onKeep: () => void;
}) {
  const many = samples.length === 1 ? '1 sample device' : `${samples.length} sample devices`;
  return (
    <>
      {note ? <p className="cn-sent" role="status">{note}</p> : null}
      {samples.length === 0 ? null : confirming ? (
        <div className="cn-confirm" role="alertdialog" aria-label={`Clear ${many}?`}>
          <span>
            <b>Clear {many}?</b><br />
            They leave the Map for good. Home Assistant does not know any of them, and your own devices stay where you put them.
          </span>
          <details>
            <summary>See which ones</summary>
            <p>{samples.map((sample) => sample.name).join(', ')}</p>
          </details>
          <div className="cn-actions">
            <button className="btn btn-danger" type="button" disabled={busy} data-samples="clear" onClick={() => onClear()}>Clear {many}</button>
            <button className="btn btn-quiet" type="button" disabled={busy} data-samples="keep" onClick={() => onKeep()}>Keep them</button>
          </div>
        </div>
      ) : (
        <div className="cn-ask">
          <span><b>{many} on the Map</b><br />Left from before Home Assistant was connected.</span>
          <button className="btn btn-secondary" type="button" data-samples="ask" onClick={() => onAsk()}>Clear the sample devices</button>
        </div>
      )}
    </>
  );
}

/** The line beside Add an Immich server when it is off, or null when a server can be added. */
export function addWhy(setup: AdminImmichSetup): string | null {
  if (!setup.secretsReady) {
    return setup.secretKeySet
      ? 'BURROW_SECRET_KEY is set but not valid: it must be at least 32 bytes, base64 or hex.'
      : 'Set BURROW_SECRET_KEY in .env to add servers here.';
  }
  return setup.canAdd ? null : 'Four servers is the most; remove one to add another.';
}

export type ImmichFormViewProps = {
  /** Null to add a server; the card's server to edit it. */
  editing: { id: string; name: string } | null;
  name: string;
  url: string;
  /** The key typed so far (`key` is React's own prop name). */
  keyValue: string;
  /** Editing: the key field is open to a new key (Replace, or Enter the key again). */
  replacing: boolean;
  result: AdminImmichTest | string | null;
  busy: boolean;
  confirming: boolean;
  onField: (field: 'name' | 'url' | 'key', value: string) => void;
  onReplace: () => void;
  onTest: () => void;
  onSave: () => void;
  onCancel: () => void;
  onRemove: () => void;
  onConfirmRemove: () => void;
  onKeep: () => void;
};

/** The Add / Edit form inside a card: Name, Address, Key (never filled in; editing says Key is set, with Replace). */
export function ImmichFormView(p: ImmichFormViewProps) {
  const prefix = `cn-f-${p.editing?.id ?? 'new'}`;
  const keyOpen = !p.editing || p.replacing;
  return (
    <form className="cn-form" onSubmit={(event) => { event.preventDefault(); p.onSave(); }}>
      <div className="cn-field">
        <label htmlFor={`${prefix}-name`}>Name</label>
        <input id={`${prefix}-name`} className="cn-in" type="text" maxLength={40} autoComplete="off" value={p.name}
          onChange={(event) => { const value = event.target.value; p.onField('name', value); }} />
      </div>
      <div className="cn-field">
        <label htmlFor={`${prefix}-url`}>Address</label>
        <input id={`${prefix}-url`} className="cn-in" type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="http://host:port" value={p.url}
          onChange={(event) => { const value = event.target.value; p.onField('url', value); }} />
      </div>
      <div className="cn-field">
        <label htmlFor={`${prefix}-key`}>Key</label>
        {keyOpen ? (
          <>
            <input id={`${prefix}-key`} className="cn-in cn-dots" type="password" autoComplete="new-password" spellCheck={false} value={p.keyValue}
              onChange={(event) => { const value = event.target.value; p.onField('key', value); }} />
            <span className="cn-help">Never shown again after you save.</span>
          </>
        ) : (
          <div className="cn-in" id={`${prefix}-key`}>
            <span className="cn-keyset">Key is set</span>
            <button className="cn-replace" type="button" onClick={() => p.onReplace()}>Replace</button>
          </div>
        )}
      </div>
      {p.result ? <TestResultView result={p.result} /> : null}
      <div className="cn-actions">
        <button className="btn btn-secondary" type="button" disabled={p.busy} onClick={() => p.onTest()}>Test</button>
        <button className="btn btn-quiet" type="submit" disabled={p.busy}>Save</button>
        <button className="btn btn-quiet" type="button" disabled={p.busy} onClick={() => p.onCancel()}>Cancel</button>
        {p.editing ? <button className="btn btn-quiet btn-danger" type="button" disabled={p.busy} onClick={() => p.onRemove()}>Remove</button> : null}
      </div>
      {p.editing && p.confirming ? <RemoveConfirmView name={p.editing.name} busy={p.busy} onRemove={p.onConfirmRemove} onKeep={p.onKeep} /> : null}
    </form>
  );
}

/** The line above the cards: how many are live, in demo mode, need attention and are not set up. */
export function connectionsSummary(list: readonly AdminConnection[]): string {
  const count = (...states: AdminConnection['state'][]) => list.filter((c) => states.includes(c.state)).length;
  const attention = count('problem', 'waiting');
  const parts = [
    count('live') ? `${count('live')} live` : '',
    count('demo') ? `${count('demo')} in demo mode` : '',
    attention ? `${attention} ${attention === 1 ? 'needs' : 'need'} attention` : '',
    count('off') ? `${count('off')} not set up` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Nothing to connect';
}

export type ConnectionCardViewProps = {
  connection: AdminConnection;
  me: AdminConnections['me'];
  /** Print my day is on its way. */
  busy: boolean;
  /** What became of the last Print my day, on the printer card. */
  note: string | null;
  onOpenArea: (area: DeskArea) => void;
  onPrintMine: () => void;
  /** A page server's Edit, Enter the key again, Remove and Test. */
  onServer?: (action: ServerAction) => void;
  /** In place of the card's buttons: the open form. */
  form?: ReactNode;
  /** Under the facts: a Test answer or the Remove confirm. */
  aside?: ReactNode;
  /** The pill's words, for a card that is not saved yet. */
  pill?: string;
  /** The Google Calendar card's own steps, in place of everything under the facts (CalendarConnection.tsx). */
  body?: ReactNode;
};

function serverButtons(connection: AdminConnection, onServer: (action: ServerAction) => void): ReactNode[] {
  const button = (action: ServerAction, label: string, className: string) => (
    <button key={action} className={className} type="button" data-server-action={action} onClick={() => onServer(action)}>{label}</button>
  );
  const remove = button('remove', 'Remove', 'btn btn-quiet btn-danger');
  if (connection.server?.problem) return [button('key', 'Enter the key again', 'btn'), remove];
  // A refused key is fixed with a new one; anything else wrong can be tested again or edited.
  if (connection.server?.trouble === 'refused') return [button('key', 'Enter the key again', 'btn'), button('edit', 'Edit', 'btn btn-quiet'), remove];
  if (connection.state === 'problem') return [button('test', 'Test', 'btn btn-secondary'), button('edit', 'Edit', 'btn btn-quiet'), remove];
  return [button('edit', 'Edit', 'btn btn-quiet'), remove];
}

export function ConnectionCardView({ connection, me, busy, note, onOpenArea, onPrintMine, onServer, form, aside, pill, body }: ConnectionCardViewProps) {
  const copy = COPY[connection.id];
  const server = connection.server;
  const page = server?.source === 'page';
  // A page server's card never points at .env: it is set up here.
  const how = page ? undefined : copy.how[connection.state];
  const printer = connection.id === 'printer';
  const whose = connection.vikunja;
  const headingId = server ? `cn-immich-${server.id}` : whose ? `cn-vikunja-${whose.user_id}` : `cn-${connection.id}`;
  const links = page ? [] : copy.links.map((link) => (
    <a
      key={link.label}
      className={link.main ? 'btn' : 'btn btn-quiet'}
      href={link.href}
      onClick={link.area ? (event: Pick<MouseEvent, 'preventDefault' | 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>) => {
        // A modified or middle click is the browser's (a new tab or window); a plain click switches the tab in place.
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onOpenArea(link.area!);
      } : undefined}
      {...(link.href.startsWith('https://') ? { target: '_blank', rel: 'noreferrer' } : {})}
    >
      {link.label}
    </a>
  ));
  if (printer && me) {
    links.splice(1, 0, (
      <button key="print-mine" className="btn btn-quiet" type="button" data-print-mine="" disabled={busy} onClick={() => onPrintMine()}>
        Print my day
      </button>
    ));
  }
  return (
    <section className="card cn-card" data-connection={connection.id} data-server={server?.id} data-state={connection.state} aria-labelledby={headingId}>
      <div className="cn-top">
        <span className="cn-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" focusable="false">{ICON[connection.id]}</svg>
        </span>
        <div className="cn-title">
          <h2 id={headingId}>{server ? `Immich \u00b7 ${server.name}` : whose ? `${copy.name} \u00b7 ${whose.name}` : copy.name}</h2>
          <p>{server ? 'Photos and faces' : copy.powers}</p>
        </div>
        <span className="cn-pill" data-state={connection.state}>{pill ?? pillWords(connection)}</span>
      </div>
      {connection.facts.length || server?.source === 'env' ? (
        <dl className="cn-facts">
          {connection.facts.map((fact) => (
            <div key={fact.label}>
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
          {server?.source === 'env' ? (
            <div>
              <dt>Source</dt>
              <dd><span className="cn-pill" data-state="env">Set in .env</span></dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      {body ?? <>
      {connection.problem ? <p className="cn-problem"><b>What&apos;s wrong</b><br />{connection.problem}</p> : null}
      {printer && note ? <p className="cn-sent" role="status">{note}</p> : null}
      {how ? <p className="cn-how">{how}</p> : null}
      {connection.vars.length ? (
        <ul className="cn-vars" aria-label="Settings in .env">
          {connection.vars.map((v) => (
            <li key={v.name} data-set={v.set ? 'true' : 'false'}>
              <code>{v.name}</code>
              <span>{v.set ? '✓ set' : '— not set'}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {printer && connection.state === 'waiting' ? (
        <p className="cn-aside">The server can&apos;t see the printer itself. Check again only re-reads the queue.</p>
      ) : null}
      {connection.page?.env.length ? (
        <p className="cn-aside">
          The house calendar is set in .env ({connection.page.env.map((name, i) => <Fragment key={name}>{i ? ', ' : ''}<code>{name}</code></Fragment>)}).
          To sign in and choose calendars here instead, remove those lines and restart {houseWords().house.name}.
        </p>
      ) : null}
      {server?.settings?.length ? (
        <p className="cn-aside">
          Set in .env. Rename or remove it there ({server.settings.map((name, i) => <Fragment key={name}>{i ? ', ' : ''}<code>{name}</code></Fragment>)}).
        </p>
      ) : null}
      {aside}
      {form ?? (page && onServer ? <div className="cn-links">{serverButtons(connection, onServer)}</div> : links.length ? <div className="cn-links">{links}</div> : null)}
      </>}
    </section>
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'The Keeper\'s Desk did not answer.';
}

function checkedWords(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : `Checked at ${at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

/** Add an Immich server, off with its reason when keys cannot be sealed here or the house has its four (frames D, F). */
export function AddServerRow({ setup, adding, onAdd }: { setup: AdminImmichSetup; adding: boolean; onAdd: () => void }) {
  const why = addWhy(setup);
  return (
    <div className="cn-addrow">
      <button className="btn btn-add" type="button" disabled={why !== null || adding} onClick={() => onAdd()}>Add an Immich server</button>
      {why ? <span className="cn-why">{why}</span> : null}
    </div>
  );
}

/** A card's open form: `null` id adds a server. */
type Open = { id: string | null; replacing: boolean; confirming: boolean };

/**
 * The form's state and its calls. Save sends only what changed (a new name or address, and a key only when one was
 * entered); Test sends the values entered, and the stored key when none was.
 */
function ImmichEditor({ connection, open, onDone, onCancel }: {
  connection: AdminConnection | null;
  open: Open;
  onDone: () => void;
  onCancel: () => void;
}) {
  const server = connection?.server ?? null;
  const [name, setName] = useState(server?.name ?? '');
  const [url, setUrl] = useState(connection?.address ?? '');
  const [key, setKey] = useState('');
  const [replacing, setReplacing] = useState(open.replacing);
  const [confirming, setConfirming] = useState(open.confirming);
  const [result, setResult] = useState<AdminImmichTest | string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);

  async function run(work: () => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      setResult(message(error));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const keyEntered = (!server || replacing) && key.trim() !== '';
  const editing = server ? { id: server.id, name: server.name } : null;

  return (
    <ImmichFormView
      editing={editing} name={name} url={url} keyValue={key} replacing={replacing} result={result} busy={busy} confirming={confirming}
      onField={(field, value) => { if (field === 'name') setName(value); else if (field === 'url') setUrl(value); else setKey(value); setResult(null); }}
      onReplace={() => setReplacing(true)}
      onTest={() => void run(async () => {
        const answer = await api.adminImmichTest(keyEntered ? { url: url.trim(), key: key.trim() } : { url: url.trim(), ...(server ? { server: server.id } : { key: key.trim() }) });
        setResult(answer);
      })}
      onSave={() => void run(async () => {
        if (!server) {
          await api.adminImmichAdd({ name: name.trim(), url: url.trim(), key: key.trim() });
        } else {
          // One change: a new name, address and key go together, so a new address never keeps the old key.
          const patch: { name?: string; url?: string; key?: string } = {};
          if (name.trim() !== server.name) patch.name = name.trim();
          if (url.trim() !== (connection?.address ?? '')) patch.url = url.trim();
          if (patch.name !== undefined || patch.url !== undefined) {
            if (keyEntered) patch.key = key.trim();
            await api.adminImmichEdit(server.id, patch);
          } else if (keyEntered) {
            await api.adminImmichKey(server.id, key.trim());
          }
        }
        onDone();
      })}
      onCancel={() => onCancel()}
      onRemove={() => setConfirming(true)}
      onConfirmRemove={() => void run(async () => {
        if (!server) return;
        await api.adminImmichRemove(server.id);
        onDone();
      })}
      onKeep={() => setConfirming(false)}
    />
  );
}

/** The card a new server is set up in, before it is saved (frame B). */
const NEW_SERVER: AdminConnection = {
  id: 'immich', state: 'waiting', address: null, problem: null, vars: [],
  facts: [{ label: 'Address', value: '\u2014' }, { label: 'Last sync', value: 'Never' }],
  server: { id: 'new', name: 'New server', source: 'page', problem: null },
};

/**
 * The tab itself: reads the desk the first time the tab is shown (the desk keeps every tab mounted, so this waits for
 * `active` rather than asking Immich and Home Assistant on every visit to /admin), again on Check again, and after
 * Print my day.
 */
export function ConnectionsKeeperArea({ active, onOpenArea }: { active: boolean; onOpenArea: (area: DeskArea) => void }) {
  const [read, setRead] = useState<AdminConnections | null>(() => kept(() => api.adminConnections()) ?? null);
  const [notice, setNotice] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // Set at the tap, so a second tap before the next draw sends nothing.
  const sending = useRef(false);
  const loaded = useRef(false);
  // Immich servers: the open form (a null id adds one), a card's Remove confirm, and a card's Test answer.
  const [open, setOpen] = useState<Open | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [checked, setChecked] = useState<{ id: string; result: AdminImmichTest | string } | null>(null);
  const [serverBusy, setServerBusy] = useState(false);
  const serverSending = useRef(false);
  // The sample devices saved on the Map: the confirm, the call on its way, and what became of it.
  const [clearingSamples, setClearingSamples] = useState(false);
  const [samplesBusy, setSamplesBusy] = useState(false);
  const [samplesNote, setSamplesNote] = useState<string | null>(null);
  const samplesSending = useRef(false);

  async function serverCall(work: () => Promise<void>, id: string) {
    if (serverSending.current) return;
    serverSending.current = true;
    setServerBusy(true);
    try {
      await work();
    } catch (error) {
      setChecked({ id, result: message(error) });
    } finally {
      serverSending.current = false;
      setServerBusy(false);
    }
  }

  function serverAction(connection: AdminConnection, action: ServerAction) {
    const id = connection.server!.id;
    setChecked(null);
    setRemoving(null);
    if (action === 'edit' || action === 'key') { setOpen({ id, replacing: action === 'key', confirming: false }); return; }
    if (action === 'remove') { setOpen(null); setRemoving(id); return; }
    void serverCall(async () => {
      const result = await api.adminImmichTest({ url: connection.address ?? '', server: id });
      setChecked({ id, result });
    }, id);
  }

  function serverSaved() {
    setOpen(null);
    setRemoving(null);
    setChecked(null);
    load(false);
  }

  async function clearSamples(samples: readonly { entity_id: string }[]) {
    if (samplesSending.current) return;
    samplesSending.current = true;
    setSamplesBusy(true);
    try {
      const { cleared } = await api.mapSamplesClear(samples.map((sample) => sample.entity_id));
      setSamplesNote(cleared === 1 ? '1 sample device cleared from the Map.' : `${cleared} sample devices cleared from the Map.`);
      setClearingSamples(false);
      load(false);
    } catch (error) {
      setSamplesNote(message(error));
    } finally {
      samplesSending.current = false;
      setSamplesBusy(false);
    }
  }

  function load(fresh: boolean) {
    setChecking(true);
    api.adminConnections(fresh)
      .then((next) => { setRead(next); setNotice(null); })
      .catch((error: unknown) => {
        if (isRefusal(error)) setRead(null);
        setNotice(message(error));
      })
      .finally(() => setChecking(false));
  }

  useEffect(() => {
    if (!active || loaded.current) return;
    loaded.current = true;
    load(false);
  }, [active]);

  async function printMine() {
    const me = read?.me;
    if (!me || sending.current) return;
    sending.current = true;
    setPrinting(true);
    try {
      await api.adminPrinterTest(me.user_id);
      setNote('Your day is in the queue. It prints as soon as the print agent collects it.');
      load(false);
    } catch (error) {
      setNote(message(error));
    } finally {
      sending.current = false;
      setPrinting(false);
    }
  }

  return (
    <section className="kd-section cn-section" aria-labelledby="cn-heading">
      <div className="kd-section-head">
        <div>
          <p className="label">Connections</p>
          <h1 id="cn-heading">What the house is connected to</h1>
          <p className="cn-lede">Keys you enter here are stored encrypted and never shown again.</p>
        </div>
      </div>
      <div className="cn-summary">
        <span role="status">{read ? connectionsSummary(read.connections) : 'Reading the connections…'}</span>
        {read ? <span className="cn-checked">{checkedWords(read.checked_at)}</span> : null}
        <button className="btn cn-again" type="button" disabled={checking} onClick={() => { setNote(null); setSamplesNote(null); load(true); }}>
          {checking ? 'Checking…' : 'Check again'}
        </button>
      </div>
      {notice ? <p className="kd-notice" role="status">{notice}</p> : null}
      {read ? (
        <div className="cn-grid">
          {read.connections.flatMap((connection, i) => {
            const server = connection.server;
            const id = server?.id;
            const { page } = connection;
            if (page && page.env.length === 0) {
              return [(
                <CalendarConnection key={connection.id} connection={{ ...connection, page }} onChanged={() => load(false)}>
                  {(parts) => (
                    <ConnectionCardView connection={parts.state ? { ...connection, state: parts.state } : connection} me={read.me} busy={false} note={null}
                      onOpenArea={onOpenArea} onPrintMine={() => {}} pill={parts.pill} body={parts.body} />
                  )}
                </CalendarConnection>
              )];
            }
            if (connection.ai && read.immichSetup) {
              return [(
                <AiHelperConnection key={connection.id} connection={{ ...connection, ai: connection.ai }} secrets={read.immichSetup} onChanged={() => load(false)}>
                  {(parts) => (
                    <ConnectionCardView connection={parts.facts ? { ...connection, facts: parts.facts } : connection} me={read.me} busy={false} note={null}
                      onOpenArea={onOpenArea} onPrintMine={() => {}} pill={parts.pill} body={parts.body} />
                  )}
                </AiHelperConnection>
              )];
            }
            if (connection.weather) {
              return [(
                <WeatherConnection key={connection.id} connection={{ ...connection, weather: connection.weather }} onChanged={() => load(false)}>
                  {(parts) => (
                    <ConnectionCardView connection={connection} me={read.me} busy={false} note={null} onOpenArea={onOpenArea} onPrintMine={() => {}} body={parts.body} />
                  )}
                </WeatherConnection>
              )];
            }
            if (connection.vikunja && read.immichSetup) {
              return [(
                <VikunjaConnection key={`vikunja-${connection.vikunja.user_id}`} connection={{ ...connection, vikunja: connection.vikunja }}
                  secrets={read.immichSetup} onChanged={() => load(false)}>
                  {(parts) => (
                    <ConnectionCardView connection={parts.state ? { ...connection, state: parts.state, facts: parts.facts ?? connection.facts } : connection} me={read.me} busy={false} note={null}
                      onOpenArea={onOpenArea} onPrintMine={() => {}} pill={parts.pill} body={parts.body} />
                  )}
                </VikunjaConnection>
              )];
            }
            const cards = [(
              <ConnectionCardView
                key={id ? `immich-${id}` : connection.id}
                connection={connection}
                me={read.me}
                busy={printing}
                note={note}
                onOpenArea={onOpenArea}
                onPrintMine={() => void printMine()}
                onServer={server?.source === 'page' ? (action) => serverAction(connection, action) : undefined}
                form={id && open?.id === id ? (
                  <ImmichEditor key={`edit-${id}`} connection={connection} open={open} onDone={serverSaved} onCancel={() => setOpen(null)} />
                ) : undefined}
                aside={id && removing === id ? (
                  <RemoveConfirmView name={server!.name} busy={serverBusy}
                    onRemove={() => void serverCall(async () => { await api.adminImmichRemove(id); serverSaved(); }, id)}
                    onKeep={() => setRemoving(null)} />
                ) : id && checked?.id === id ? <TestResultView result={checked.result} />
                  : connection.id === 'home-assistant' && (connection.samples?.length || samplesNote) ? (
                    <SampleDevicesView samples={connection.samples ?? []} confirming={clearingSamples} busy={samplesBusy} note={samplesNote}
                      onAsk={() => { setSamplesNote(null); setClearingSamples(true); }}
                      onClear={() => void clearSamples(connection.samples ?? [])}
                      onKeep={() => setClearingSamples(false)} />
                  ) : undefined}
              />
            )];
            // The new server's card follows the last Immich card.
            const lastImmich = connection.id === 'immich' && read.connections[i + 1]?.id !== 'immich';
            if (lastImmich && open && open.id === null) {
              cards.push(
                <ConnectionCardView key="immich-new" connection={NEW_SERVER} me={read.me} busy={false} note={null} pill="Not saved"
                  onOpenArea={onOpenArea} onPrintMine={() => {}}
                  form={<ImmichEditor key="edit-new" connection={null} open={open} onDone={serverSaved} onCancel={() => setOpen(null)} />} />,
              );
            }
            return cards;
          })}
        </div>
      ) : null}
      {read?.immichSetup ? <AddServerRow setup={read.immichSetup} adding={open?.id === null}
        onAdd={() => { setRemoving(null); setChecked(null); setOpen({ id: null, replacing: false, confirming: false }); }} /> : null}
      <p className="cn-foot">Keys in .env stay in .env. Keys added on this page are encrypted with BURROW_SECRET_KEY and never shown again.</p>
    </section>
  );
}
