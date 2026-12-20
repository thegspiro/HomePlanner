/**
 * THE KEEPER'S DESK — Connections (spec docs/superpowers/specs/2026-12-20-connections-tab-design.md; approved mockup
 * var/mockup-draft.html, revised 2026-12-14).
 *
 * One card per connection: whether it is live, in demo mode, not set up or has a problem, its address, what the
 * house knows about it, and links to the screens that already change it. Keys and tokens are only ever named with
 * set or not set; the server never sends a value. Check again reads the tab afresh and asks Immich again. Print my
 * day queues the signed-in person's own slip through the existing test print.
 */
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { api, isRefusal, type AdminConnection, type AdminConnectionId, type AdminConnections } from '../api.ts';
import { kept } from '../kept.ts';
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
  music: <><path d="M9 18V6l11-2v12" /><circle cx="6.5" cy="18" r="2.5" /><circle cx="17.5" cy="16" r="2.5" /></>,
  printer: <><path d="M7 9V3.5h10V9" /><rect x="3.5" y="9" width="17" height="7.5" rx="1.5" /><path d="M7 14h10v6.5H7z" /><path d="M9.5 17h5" /></>,
  tasks: <><path d="M19 3l-7 9" /><path d="M12 12c-3 0-6 2-7 8 4 0 8-1 10-4z" /></>,
};

const DEMO = 'Running on built-in demo data, so nothing is lost. To connect, set the variables below in the server\u2019s .env and restart The Burrow.';
const OFF = 'Not set up. Set the variables below in the server\u2019s .env and restart The Burrow.';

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
      demo: `${DEMO} The setup guide walks through Google Cloud step by step.`,
      off: 'Not connected to Google. The calendar still keeps its own events. The setup guide walks through connecting it.',
      problem: 'Open the Calendar desk to see each feed and reconnect the one that stopped.',
    },
  },
  immich: {
    name: 'Immich photos',
    powers: 'Pensieve, The Daily Burrow, face rings',
    links: [{ label: 'Faces', href: '/wall-settings/faces' }, { label: 'Setup guide', href: `${GUIDE}DEPLOY.md` }],
    how: {
      demo: DEMO,
      off: OFF,
      problem: 'Check the address and the API key in the server\u2019s .env (a new read-only key is made in Immich under Account Settings, API Keys), then restart The Burrow.',
    },
  },
  'home-assistant': {
    name: 'Home Assistant',
    powers: 'The Map, lights, weather, zone mode',
    links: [{ label: 'Map devices', href: '/admin#map', area: 'map', main: true }, { label: 'Setup guide', href: `${GUIDE}DEPLOY.md` }],
    how: {
      demo: DEMO,
      off: OFF,
      problem: 'Check that Home Assistant is running and that the long-lived token in BURROW_HASS_TOKEN still exists in your Home Assistant profile.',
    },
  },
  music: {
    name: 'Music Assistant',
    powers: 'Music, speakers, household favourites',
    links: [{ label: 'Music speakers', href: '/admin#music', area: 'music' }, { label: 'Setup guide', href: `${GUIDE}DEPLOY.md` }],
    how: {
      demo: `${DEMO} Speaker control also needs Home Assistant.`,
      off: `${OFF} Speaker control also needs Home Assistant.`,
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
};

const PILL: Record<AdminConnection['state'], string> = {
  live: 'Live', demo: 'Demo', off: 'Not set up', problem: 'Problem', waiting: 'Slip waiting', house: 'In the app',
};
function pillWords(connection: AdminConnection): string {
  return connection.id === 'printer' && connection.state === 'live' ? 'Printing' : PILL[connection.state];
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
};

export function ConnectionCardView({ connection, me, busy, note, onOpenArea, onPrintMine }: ConnectionCardViewProps) {
  const copy = COPY[connection.id];
  const how = copy.how[connection.state];
  const printer = connection.id === 'printer';
  const headingId = `cn-${connection.id}`;
  const links = copy.links.map((link) => (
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
    <section className="card cn-card" data-connection={connection.id} data-state={connection.state} aria-labelledby={headingId}>
      <div className="cn-top">
        <span className="cn-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" focusable="false">{ICON[connection.id]}</svg>
        </span>
        <div className="cn-title">
          <h2 id={headingId}>{copy.name}</h2>
          <p>{copy.powers}</p>
        </div>
        <span className="cn-pill" data-state={connection.state}>{pillWords(connection)}</span>
      </div>
      {connection.facts.length ? (
        <dl className="cn-facts">
          {connection.facts.map((fact) => (
            <div key={fact.label}>
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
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
      <div className="cn-links">{links}</div>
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
        </div>
      </div>
      <div className="cn-summary">
        <span role="status">{read ? connectionsSummary(read.connections) : 'Reading the connections…'}</span>
        {read ? <span className="cn-checked">{checkedWords(read.checked_at)}</span> : null}
        <button className="btn cn-again" type="button" disabled={checking} onClick={() => { setNote(null); load(true); }}>
          {checking ? 'Checking…' : 'Check again'}
        </button>
      </div>
      {notice ? <p className="kd-notice" role="status">{notice}</p> : null}
      {read ? (
        <div className="cn-grid">
          {read.connections.map((connection) => (
            <ConnectionCardView
              key={connection.id}
              connection={connection}
              me={read.me}
              busy={printing}
              note={note}
              onOpenArea={onOpenArea}
              onPrintMine={() => void printMine()}
            />
          ))}
        </div>
      ) : null}
      <p className="cn-foot">Keys and tokens live only in the server&apos;s .env. This page shows whether each one is set, never what it is.</p>
    </section>
  );
}
