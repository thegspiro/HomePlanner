/**
 * THE KEEPER'S DESK — Connections, the Google Calendar card (design
 * docs/superpowers/specs/2026-12-21-google-calendar-connections-design.md; approved mockup 2026-12-21).
 *
 * A parent signs in once as the house's Google account, then ticks the calendars to show, names each, says whose it
 * is, and picks which one is the house calendar. A second sign-in, only if they want it, lets the wall add events there. Google sends the sign-in back to an address on the parent's own
 * device that does not load, so the parent copies that address and pastes it here. The server never sends a token or
 * a code back, and the pasted address leaves this page as soon as it is sent.
 */
import { useRef, useState, type ReactNode } from 'react';
import {
  api, CALENDAR_COLORS, type AdminCalendarChoices, type AdminCalendarPage, type AdminCalendarPick, type AdminCalendarSignIn, type AdminConnection,
  type CalendarColor,
} from '../api.ts';
import { words as houseWords } from '../words.ts';

const GUIDE = 'https://github.com/thegspiro/HomePlanner/blob/main/docs/CALENDAR-SETUP.md';
const NAME_MAX = 40;

/** What the card holds under its heading and facts. `pill` stands in for the state's own word. */
export type CalendarParts = { body: ReactNode; pill?: string; state?: AdminConnection['state'] };

type Trouble = { title: string; problem: string };
const said = (title: string, error: unknown): Trouble => ({ title, problem: error instanceof Error ? error.message : 'The Keeper\u2019s Desk did not answer.' });

function Problem({ title, problem }: Trouble) {
  return <p className="cn-problem" role="alert"><b>{title}</b><br />{problem}</p>;
}
function Swatch({ color }: { color: CalendarColor }) {
  return <span className="cn-swatch" data-color={color} aria-hidden="true" />;
}
const Guide = () => <a className="btn btn-quiet" href={GUIDE} target="_blank" rel="noreferrer">Setup guide</a>;

// ── before, and once connected ──────────────────────────────────────────────

export type CalendarHomeProps = {
  page: AdminCalendarPage;
  problem: string | null;
  busy: boolean;
  trouble: Trouble | null;
  onConnect: () => void;
  onAllowWall: () => void;
  onChoose: () => void;
  onDisconnect: () => void;
};

/** Adding events at the wall: a second sign-in that a parent asks for, and what it can do. */
function WallAdds({ wall, house, busy, onAllowWall }: { wall: NonNullable<AdminCalendarPage['wall']>; house: string; busy: boolean; onAllowWall: () => void }) {
  if (wall.state === 'on') return <p className="cn-aside">The wall can add events to {house}. Turn that off in <a href="/wall-settings">Wall settings</a>.</p>;
  if (wall.state === 'paused') return <p className="cn-aside">Adding events at the wall is turned off in <a href="/wall-settings">Wall settings</a>.</p>;
  const broken = wall.state === 'trouble';
  return (
    <div className="cn-ask">
      <b>{broken ? 'The wall can\u2019t add events' : 'Let the wall add events'}</b>
      <span>{broken ? wall.problem : `Sign in a second time as the house account. The wall can then add to ${house}, and to nothing else.`}</span>
      <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => onAllowWall()}>{broken ? 'Sign in again for the wall' : 'Allow wall adds'}</button>
    </div>
  );
}

const whose = (people: readonly string[]) => (people.length ? people.join(', ') : 'Whole house');

export function CalendarHomeView({ page, problem, busy, trouble, onConnect, onAllowWall, onChoose, onDisconnect }: CalendarHomeProps) {
  const notes = <>
    {problem ? <p className="cn-problem"><b>What&apos;s wrong</b><br />{problem}</p> : null}
    {trouble ? <Problem {...trouble} /> : null}
  </>;
  if (!page.signed_in) {
    return (
      <>
        {notes}
        <p className="cn-how">
          {page.blocked
            ? 'Three settings go in the server\u2019s .env first. After that, everything happens on this page.'
            : 'Sign in once with the house\u2019s own Google account. Share your other calendars with that account and they will appear here to choose from.'}
        </p>
        {page.blocked ? (
          <>
            <ul className="cn-vars" aria-label="Settings in .env">
              {page.needs.map((v) => (
                <li key={v.name} data-set={v.set ? 'true' : 'false'}><code>{v.name}</code><span>{v.set ? '✓ set' : '— not set'}</span></li>
              ))}
            </ul>
            <p className="cn-problem"><b>Still needed</b><br />{page.blocked} Restart {houseWords().house.name} after you add it.</p>
          </>
        ) : <p className="cn-aside">{houseWords().house.name} asks only to see calendars. It keeps its own events until you connect.</p>}
        <div className="cn-links">
          <button className="btn" type="button" disabled={busy || page.blocked !== null} onClick={() => onConnect()}>Connect the house account</button>
          <Guide />
        </div>
      </>
    );
  }
  const disconnect = <button className="btn btn-quiet btn-danger" type="button" disabled={busy} onClick={() => onDisconnect()}>Disconnect</button>;
  if (page.sign_in_trouble) {
    return (
      <>
        {notes}
        <p className="cn-how">If it stopped a week after you connected, the Google app is still in &ldquo;Testing&rdquo;. Publish it, then sign in again.</p>
        <p className="cn-aside">Your calendar choices are kept.</p>
        <div className="cn-links">
          <button className="btn" type="button" disabled={busy || page.blocked !== null} onClick={() => onConnect()}>Sign in again</button>
          <Guide />
          {disconnect}
        </div>
      </>
    );
  }
  return (
    <>
      {notes}
      {page.calendars.length ? (
        <ul className="cn-cals">
          {page.calendars.map((one) => (
            <li key={one.id}>
              <Swatch color={one.color} />
              <b>{one.name}</b>
              {one.house ? <span className="cn-pill" data-state="env">House calendar</span> : null}
              <small>{one.paused ? `${whose(one.people)} · paused` : one.trouble ?? `${whose(one.people)} · ${one.synced ? `synced ${one.synced}` : 'reading it now'}`}</small>
            </li>
          ))}
        </ul>
      ) : <p className="cn-how">Signed in. Now choose which calendars to show.</p>}
      {page.wall ? <WallAdds wall={page.wall} house={page.calendars.find((one) => one.house)?.name ?? 'the house calendar'} busy={busy} onAllowWall={onAllowWall} /> : null}
      <div className="cn-links">
        <button className="btn" type="button" disabled={busy} onClick={() => onChoose()}>Choose calendars</button>
        {page.calendars.length ? <a className="btn btn-quiet" href="/calendar/keeper">Calendar desk</a>
          : <button className="btn btn-quiet" type="button" disabled={busy || page.blocked !== null} onClick={() => onConnect()}>Sign in again</button>}
        {disconnect}
      </div>
    </>
  );
}

// ── signing in ──────────────────────────────────────────────────────────────

export type SigningInProps = {
  url: string;
  address: string;
  busy: boolean;
  trouble: Trouble | null;
  /** The link is spent: only a new one helps. */
  spent: boolean;
  /** The second sign-in, for adding events at the wall. */
  wall: boolean;
  onAddress: (value: string) => void;
  onContinue: () => void;
  onRestart: () => void;
  onCancel: () => void;
};

export function SigningInView({ url, address, busy, trouble, spent, wall, onAddress, onContinue, onRestart, onCancel }: SigningInProps) {
  const cancel = <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => onCancel()}>Cancel</button>;
  if (spent) {
    return (
      <>
        {trouble ? <Problem {...trouble} /> : null}
        <div className="cn-actions">
          <button className="btn" type="button" disabled={busy} onClick={() => onRestart()}>Start again</button>
          {cancel}
        </div>
      </>
    );
  }
  return (
    <form className="cn-signin" onSubmit={(event) => { event.preventDefault(); onContinue(); }}>
      <ol className="cn-steps">
        <li>
          <b>Sign in to Google as the house account</b>
          <span>Opens in a new tab. If Google says it hasn&rsquo;t verified the app, choose Advanced, then continue.{wall ? ' This time it asks to see and change events.' : ''}</span>
          <a className="btn" href={url} target="_blank" rel="noreferrer">Open Google sign-in</a>
        </li>
        <li>
          <b>Copy the address of the page that won&rsquo;t load</b>
          <span>After you approve, the browser shows an error page. That is expected. Copy its whole address, which starts with http://127.0.0.1</span>
        </li>
        <li>
          <b>Paste it here</b>
          <div className="cn-field">
            <label htmlFor="cn-cal-address">Address from the browser</label>
            <input id="cn-cal-address" className="cn-in" type="text" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false}
              placeholder="http://127.0.0.1:8788/?state=…" value={address} onChange={(event) => { const { value } = event.target; onAddress(value); }} />
          </div>
          <span>Works once, within 10 minutes. It is never shown again.</span>
        </li>
      </ol>
      {trouble ? <Problem {...trouble} /> : null}
      <div className="cn-actions">
        <button className="btn" type="submit" disabled={busy || address.trim() === ''}>{busy ? 'Signing in…' : 'Continue'}</button>
        {cancel}
      </div>
    </form>
  );
}

export function OtherAccountView({ account, was, busy, trouble, onReplace, onKeep }: {
  account: string; was: string; busy: boolean; trouble: Trouble | null; onReplace: () => void; onKeep: () => void;
}) {
  return (
    <div className="cn-confirm" role="alertdialog" aria-label="Use a different account?">
      <span>
        <b>Use a different account?</b><br />
        You signed in as {account}. The house uses {was}. Changing accounts removes your calendar choices, and you choose again. Nothing in Google changes.
      </span>
      {trouble ? <Problem {...trouble} /> : null}
      <div className="cn-actions">
        <button className="btn" type="button" disabled={busy} onClick={() => onReplace()}>Use {account}</button>
        <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => onKeep()}>Keep {was}</button>
      </div>
    </div>
  );
}

// ── choosing calendars ──────────────────────────────────────────────────────

/** What is ticked and filled in, by Google id; an unticked calendar keeps what was typed until the card closes. */
export type Draft = { house: string | null; picks: Record<string, Omit<AdminCalendarPick, 'google_id'> & { on: boolean }> };

const ticked = (draft: Draft): string[] => Object.keys(draft.picks).filter((id) => draft.picks[id]!.on);

export function draftFrom(choices: AdminCalendarChoices): Draft {
  const usable = new Set(choices.offers.filter((offer) => offer.how !== 'busy').map((offer) => offer.google_id));
  const picks: Draft['picks'] = {};
  for (const { google_id, ...pick } of choices.chosen) if (usable.has(google_id)) picks[google_id] = { ...pick, on: true };
  return { house: choices.house && usable.has(choices.house) ? choices.house : null, picks };
}

/** The draft against a list just read again: a calendar the account can no longer read is unticked, and the house calendar stays a ticked one. */
export function refreshed(draft: Draft, choices: AdminCalendarChoices): Draft {
  const usable = new Set(choices.offers.filter((offer) => offer.how !== 'busy').map((offer) => offer.google_id));
  const picks = Object.fromEntries(Object.entries(draft.picks).map(([id, pick]) => [id, usable.has(id) ? pick : { ...pick, on: false }]));
  const on = ticked({ house: null, picks });
  return { house: draft.house && on.includes(draft.house) ? draft.house : on[0] ?? null, picks };
}

/** Tick or untick one. A first tick takes Google's name and a color not in use; the house calendar is never an unticked one. */
export function toggled(draft: Draft, offer: AdminCalendarChoices['offers'][number]): Draft {
  const held = draft.picks[offer.google_id];
  const used = new Set(ticked(draft).map((id) => draft.picks[id]!.color));
  const next: Draft = {
    house: draft.house,
    picks: {
      ...draft.picks,
      [offer.google_id]: held ? { ...held, on: !held.on } : {
        on: true, name: [...offer.name].slice(0, NAME_MAX).join('').trim(), people: [], color: CALENDAR_COLORS.find((color) => !used.has(color)) ?? CALENDAR_COLORS[0]!,
      },
    },
  };
  const on = ticked(next);
  return next.house && on.includes(next.house) ? next : { ...next, house: on[0] ?? null };
}

/** The save's body, or null while nothing is ticked. */
export function saveBody(draft: Draft, choices: AdminCalendarChoices): { house: string; calendars: AdminCalendarPick[] } | null {
  const calendars = choices.offers.filter((offer) => draft.picks[offer.google_id]?.on).map(({ google_id }) => {
    const { name, color, people } = draft.picks[google_id]!;
    return { google_id, name: name.trim(), color, people };
  });
  return draft.house && calendars.length ? { house: draft.house, calendars } : null;
}

const HOW: Record<AdminCalendarChoices['offers'][number]['how'], string> = {
  owned: 'Owned by the house account', shared: 'Shared with the house account', google: 'Added from Google', busy: 'Shared as free/busy only',
};

export type ChoosingProps = {
  choices: AdminCalendarChoices;
  draft: Draft;
  busy: boolean;
  trouble: Trouble | null;
  onDraft: (next: Draft) => void;
  onSave: () => void;
  onRefresh: () => void;
  onCancel: () => void;
};

export function ChoosingView({ choices, draft, busy, trouble, onDraft, onSave, onRefresh, onCancel }: ChoosingProps) {
  const count = ticked(draft).length;
  const full = count >= choices.max;
  const usable = new Set(choices.offers.filter((offer) => offer.how !== 'busy').map((offer) => offer.google_id));
  const lost = choices.chosen.filter((pick) => !usable.has(pick.google_id));
  const edit = (id: string, change: Partial<Draft['picks'][string]>) => onDraft({ ...draft, picks: { ...draft.picks, [id]: { ...draft.picks[id]!, ...change } } });
  return (
    <form className="cn-choose" onSubmit={(event) => { event.preventDefault(); onSave(); }}>
      {choices.offers.length === 0 ? <p className="cn-how">This account has no calendars yet.</p> : null}
      <ul className="cn-picks">
        {choices.offers.map((offer, i) => {
          const id = offer.google_id;
          const pick = draft.picks[id];
          const on = pick?.on === true;
          const shut = offer.how === 'busy' || (!on && full);
          return (
            <li key={id}>
              <label className="cn-pick-head">
                <input type="checkbox" checked={on} disabled={busy || shut} onChange={() => onDraft(toggled(draft, offer))} />
                <span><b>{offer.name}</b><small>{HOW[offer.how]}</small></span>
              </label>
              {offer.how === 'busy' ? <p className="cn-aside">Google hides the event names. Share it again with &ldquo;See event details&rdquo; to use it.</p> : null}
              {on ? (
                <div className="cn-pick-body">
                  <div className="cn-field">
                    <label htmlFor={`cn-cal-name-${i}`}>Name in {houseWords().house.name}</label>
                    <input id={`cn-cal-name-${i}`} className="cn-in" type="text" required maxLength={NAME_MAX} autoComplete="off" value={pick.name}
                      onChange={(event) => { const { value } = event.target; edit(id, { name: value }); }} />
                  </div>
                  <div className="cn-field" role="group" aria-labelledby={`cn-cal-color-${i}`}>
                    <span className="cn-label" id={`cn-cal-color-${i}`}>Color</span>
                    <div className="cn-swatches">
                      {CALENDAR_COLORS.map((color) => (
                        <button key={color} className="cn-swatch-btn" type="button" aria-label={color} aria-pressed={pick.color === color} onClick={() => edit(id, { color })}>
                          <Swatch color={color} />
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="cn-field cn-wide" role="group" aria-labelledby={`cn-cal-whose-${i}`}>
                    <span className="cn-label" id={`cn-cal-whose-${i}`}>Whose is it?</span>
                    <div className="cn-swatches">
                      <button className="cn-chip" type="button" aria-pressed={pick.people.length === 0} onClick={() => edit(id, { people: [] })}>Whole house</button>
                      {choices.people.filter(({ only }) => !only || only.includes(id)).map((person) => {
                        const theirs = pick.people.includes(person.id);
                        return (
                          <button key={person.id} className="cn-chip" type="button" aria-pressed={theirs}
                            onClick={() => edit(id, { people: theirs ? pick.people.filter((one) => one !== person.id) : [...pick.people, person.id] })}>
                            {person.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <label className="cn-house cn-wide">
                    <input type="radio" name="cn-cal-house" checked={draft.house === id} onChange={() => onDraft({ ...draft, house: id })} />
                    <span>This is the house calendar. If you let the wall add events, they go here.</span>
                  </label>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {full ? <p className="cn-aside">{choices.max} calendars is the most. Untick one to show another.</p> : null}
      {lost.map((pick) => (
        <p key={pick.google_id} className="cn-aside">{pick.name} is no longer shared with the house account, so saving removes it here.</p>
      ))}
      {choices.house && draft.house && draft.house !== choices.house ? (
        <p className="cn-problem" role="status"><b>A different house calendar</b><br />Events the wall added to the old one stay in Google, but the wall can no longer change them.</p>
      ) : null}
      <p className="cn-help">
        Missing one? Share it with {choices.account ?? 'the house account'}, open the email Google sends that account and accept, then press Refresh list.
      </p>
      {trouble ? <Problem {...trouble} /> : null}
      <div className="cn-actions">
        <button className="btn" type="submit" disabled={busy || count === 0}>{busy ? 'Working…' : 'Save'}</button>
        <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => onRefresh()}>Refresh list</button>
        <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => onCancel()}>Cancel</button>
      </div>
    </form>
  );
}

export function DisconnectView({ busy, trouble, onDisconnect, onKeep }: { busy: boolean; trouble: Trouble | null; onDisconnect: () => void; onKeep: () => void }) {
  return (
    <div className="cn-confirm" role="alertdialog" aria-label="Disconnect Google Calendar?">
      <span>
        <b>Disconnect Google Calendar?</b><br />
        The copied events leave the house&rsquo;s screens and your calendar choices are deleted, and the wall can&rsquo;t add to Google. Nothing in Google changes. To end the permission too, remove the app on{' '}
        <a href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">Google&rsquo;s connections page</a>.
      </span>
      {trouble ? <Problem {...trouble} /> : null}
      <div className="cn-actions">
        <button className="btn btn-danger" type="button" disabled={busy} onClick={() => onDisconnect()}>Disconnect</button>
        <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => onKeep()}>Keep it</button>
      </div>
    </div>
  );
}

// ── the card's steps and calls ──────────────────────────────────────────────

type Step =
  | { at: 'home' }
  | { at: 'signing'; url: string; spent: boolean; wall: boolean }
  | { at: 'other'; account: string; was: string }
  | { at: 'choosing'; choices: AdminCalendarChoices; draft: Draft }
  | { at: 'disconnecting' };

export function CalendarConnection({ connection, onChanged, children }: {
  connection: AdminConnection & { page: AdminCalendarPage };
  /** Something was saved: read the tab again. */
  onChanged: () => void;
  children: (parts: CalendarParts) => ReactNode;
}) {
  const [step, setStep] = useState<Step>({ at: 'home' });
  const [address, setAddress] = useState('');
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [busy, setBusy] = useState(false);
  // Set at the tap, so a second tap before the next draw sends nothing.
  const sending = useRef(false);

  async function run(title: string, work: () => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setTrouble(null);
    try {
      await work();
    } catch (error) {
      setTrouble(said(title, error));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  function go(next: Step) { setTrouble(null); setStep(next); }

  const connect = () => void run('The sign-in could not start', async () => {
    const { url } = await api.adminCalendarSignIn();
    setAddress('');
    go({ at: 'signing', url, spent: false, wall: false });
  });
  const allowWall = () => void run('The sign-in could not start', async () => {
    const { url } = await api.adminCalendarWallSignIn();
    setAddress('');
    go({ at: 'signing', url, spent: false, wall: true });
  });
  const choose = () => run('The calendars could not be read', async () => {
    const choices = await api.adminCalendarChoices();
    go({ at: 'choosing', choices, draft: draftFrom(choices) });
  });
  async function answered(answer: AdminCalendarSignIn, url: string, wall: boolean) {
    if (answer.state === 'wall_allowed') {
      setAddress('');
      go({ at: 'home' });
      onChanged();
      return;
    }
    if (answer.state === 'signed_in') {
      setAddress('');
      go({ at: 'home' });
      onChanged();
      const choices = await api.adminCalendarChoices();
      // Signed in again with the choices kept: nothing more to do.
      if (choices.chosen.length === 0) go({ at: 'choosing', choices, draft: draftFrom(choices) });
    } else if (answer.state === 'other_account') {
      setAddress('');
      go({ at: 'other', account: answer.account, was: answer.was });
    } else {
      if (answer.state === 'start') setAddress('');
      setStep({ at: 'signing', url, spent: answer.state === 'start', wall });
      setTrouble({ title: answer.title, problem: answer.problem });
    }
  }
  /** Leave an unfinished sign-in; the server forgets it by itself within ten minutes if this does not reach it. */
  function leave() {
    setAddress('');
    go({ at: 'home' });
    api.adminCalendarCancel().catch(() => undefined);
  }

  switch (step.at) {
    case 'signing':
      return children({ pill: 'Signing in', state: 'waiting', body: (
        <SigningInView url={step.url} address={address} busy={busy} trouble={trouble} spent={step.spent} wall={step.wall}
          onAddress={(value) => { setAddress(value); setTrouble(null); }}
          onContinue={() => void run('The sign-in did not finish', async () => answered(await api.adminCalendarFinish(address), step.url, step.wall))}
          onRestart={step.wall ? allowWall : connect} onCancel={leave} />
      ) });
    case 'other':
      return children({ pill: 'Signing in', state: 'waiting', body: (
        <OtherAccountView account={step.account} was={step.was} busy={busy} trouble={trouble}
          onReplace={() => void run('The account was not changed', async () => answered(await api.adminCalendarReplace(), '', false))} onKeep={leave} />
      ) });
    case 'choosing':
      return children({ pill: 'Choosing', state: 'waiting', body: (
        <ChoosingView choices={step.choices} draft={step.draft} busy={busy} trouble={trouble}
          onDraft={(draft) => { setTrouble(null); setStep({ ...step, draft }); }}
          onSave={() => void run('Not saved', async () => {
            const body = saveBody(step.draft, step.choices);
            if (!body) return;
            await api.adminCalendarSave(body);
            go({ at: 'home' });
            onChanged();
          })}
          onRefresh={() => void run('The calendars could not be read', async () => {
            const choices = await api.adminCalendarChoices();
            setStep({ at: 'choosing', choices, draft: refreshed(step.draft, choices) });
          })}
          onCancel={() => go({ at: 'home' })} />
      ) });
    case 'disconnecting':
      return children({ body: (
        <DisconnectView busy={busy} trouble={trouble} onKeep={() => go({ at: 'home' })}
          onDisconnect={() => void run('Not disconnected', async () => { await api.adminCalendarDisconnect(); go({ at: 'home' }); onChanged(); })} />
      ) });
    default:
      return children({
        pill: connection.page.signed_in && connection.page.calendars.length === 0 && connection.state === 'waiting' ? 'Signed in' : undefined,
        body: <CalendarHomeView page={connection.page} problem={connection.problem} busy={busy} trouble={trouble}
          onConnect={connect} onAllowWall={allowWall} onChoose={() => void choose()} onDisconnect={() => go({ at: 'disconnecting' })} />,
      });
  }
}
