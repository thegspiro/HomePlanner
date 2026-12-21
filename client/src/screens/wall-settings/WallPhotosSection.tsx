/**
 * The parents' wall settings, "Wall photos": which Immich photos the kitchen
 * wall may show (Pensieve wall photo sources). One section of /wall-settings
 * (WallSettings.tsx); a parent signed in on a phone sets it here.
 *
 * Approved mockups var/mockup-wall-photos.html and, for more than one Immich
 * server, var/mockup-multi-server.html frames G and H. "Whole library" shows
 * everything except what is kept off; "Only matching photos" shows only what
 * matches the Show picks, minus what is kept off. Each server has its own
 * section, headed by its name, with its own mode and picks; with one server
 * the page has no heading and reads as it always did. Every change sends one
 * server's whole { server, mode, picks } and draws the page the Burrow answers
 * with. The pick cap is the house's, across every server. Phones still see
 * every photo.
 */
import { Fragment, useEffect, useState } from 'react';
import { call } from '../../api.ts';
import { createAnswerOrder, type AnswerOrder } from '../../answer-order.ts';
// Types only from sections.ts: it imports this file, so a value from it would be read before it exists.
import type { WallSettingsSectionProps } from './sections.ts';
import './wall-photos.css';
import { words as houseWords } from '../../words.ts';

export const READY: boolean = true;

/** The parents' route for the wall's photo sources (server/modules/pensieve/wall-routes.ts). */
export const PHOTOS_PATH = '/api/m/pensieve/wall-sources';
export const PHOTOS_HUB = '/wall-settings';

export type PickKind = 'album' | 'tag' | 'person';
export type PickRole = 'include' | 'exclude';
export type Mode = 'all' | 'matching';
export type SentPick = { server: string; kind: PickKind; role: PickRole; id: string };
export type PagePick = SentPick & { name: string; missing: boolean };
/** One server's section: what is saved for it beside what it lists now. */
export type WallSourcesServer = {
  /** `primary` is the server set in .env; the rest were added on the Keeper's Desk. */
  server: string;
  name: string;
  immich: 'ok' | 'offline' | 'not_connected';
  mode: Mode;
  set: boolean;
  picks: PagePick[];
  albums: { id: string; name: string; count: number }[] | null;
  tags: { id: string; name: string }[] | null;
  tagsSupported: boolean | null;
  /** False when this Immich is too old to filter wall photos; null when it cannot be asked. */
  filterSupported: boolean | null;
  people: { id: string; name: string }[];
};
/** The page: a section per server, and the picks every server's sections use together. */
export type WallSourcesPage = { maxPicks: 20; picksUsed: number; servers: WallSourcesServer[] };

export const MAX_PICKS = 20;

/** What goes back to the server for a pick the page shows: the four keys, nothing else. */
export const sentPick = (pick: SentPick): SentPick => ({ server: pick.server, kind: pick.kind, role: pick.role, id: pick.id });

/**
 * Adds a pick to one server's picks, or removes it when it is already there. Adding to one role takes
 * the same kind and id out of the other. `others` is the picks the house's other servers hold: an add
 * that would take the house past the cap returns the same array.
 */
export function togglePick(picks: readonly SentPick[], pick: SentPick, others = 0): SentPick[] {
  const same = (p: SentPick) => p.kind === pick.kind && p.id === pick.id;
  if (picks.some((p) => same(p) && p.role === pick.role)) return picks.filter((p) => !same(p));
  const rest = picks.filter((p) => !same(p));
  if (others + rest.length >= MAX_PICKS) return picks as SentPick[];
  return [...rest, sentPick(pick)];
}

export function sentBody(server: string, mode: Mode, picks: readonly SentPick[]): { server: string; mode: Mode; picks: SentPick[] } {
  return { server, mode, picks: picks.map(sentPick) };
}

export const NOTHING_CHOSEN = 'Nothing is chosen, so the wall shows no photos.';

/** Matching with nothing to show: the wall really shows no photos, whether or not Immich answers. */
export function nothingChosen(mode: Mode, picks: readonly SentPick[]): boolean {
  return mode === 'matching' && !picks.some((p) => p.role === 'include');
}

/** The state line the one-server mockup draws above the cards (Immich's own state first), or null when there is none. */
export function sectionNotice(page: WallSourcesServer, mode: Mode, picks: readonly SentPick[]): string | null {
  if (page.immich === 'not_connected') return 'Immich is not connected.';
  if (page.immich === 'offline') return "Immich isn't answering right now.";
  return nothingChosen(mode, picks) ? NOTHING_CHOSEN : null;
}

/** A switch of mode closes any open Add list, so one opened under Show does not come back later. */
export const addingAfterMode = (_adding: Adding): Adding => null;

/** The words for a failed save, or null when a newer request has since been asked and this one no longer speaks for the screen. */
export function saveProblem(order: AnswerOrder, asked: number, error: unknown): string | null {
  return order.current(asked) ? failure(error) : null;
}

/** A server's own state line when the page shows more than one (frame H), or null. */
export function serverNotice(sec: WallSourcesServer): string | null {
  if (sec.immich === 'not_connected') return `${sec.name} is not connected.`;
  if (sec.immich === 'offline') return `${sec.name} isn't answering right now. You can still switch its mode or remove its picks.`;
  return null;
}

/** Where a server was set, under its name (frame G). */
export const serverSource = (server: string): string => (server === 'primary' ? 'Set in .env' : "Added on the Keeper's Desk");

/** How the count line ends when there is more than one server. */
const across = (n: number) => (n === 2 ? 'across both servers' : `across all ${n} servers`);

export type Adding = { server: string; kind: PickKind; role: PickRole } | null;

export type WallPhotosViewProps = {
  page: WallSourcesPage;
  problem: string;
  busy: boolean;
  adding: Adding;
  onMode: (server: string, mode: Mode) => void;
  onAdding: (adding: Adding) => void;
  onPick: (pick: SentPick) => void;
  onRemove: (pick: SentPick) => void;
  onBack: () => void;
};

export const FILTER_TOO_OLD = 'Choosing photos for the wall needs Immich 1.135 or newer.';

const KIND_WORDS: Record<PickKind, string> = { album: 'Albums', tag: 'Tags', person: 'People' };

/** What Immich lists for a kind, or null when it cannot be read now. */
function choicesOf(sec: WallSourcesServer, kind: PickKind): { id: string; name: string }[] | null {
  if (kind === 'album') return sec.albums;
  if (kind === 'tag') return sec.tagsSupported === false ? null : sec.tags;
  return sec.immich === 'ok' ? sec.people : null;
}

type SectionProps = { sec: WallSourcesServer; props: WallPhotosViewProps };

function Group({ kind, role, sec, props }: SectionProps & { kind: PickKind; role: PickRole }) {
  const { page, busy, adding, onAdding, onPick, onRemove } = props;
  const mine = sec.picks.filter((p) => p.kind === kind && p.role === role);
  const notTags = kind === 'tag' && sec.tagsSupported === false;
  const choices = choicesOf(sec, kind);
  const locked = sec.immich === 'not_connected';
  const full = page.picksUsed >= MAX_PICKS;
  const open = adding?.server === sec.server && adding.kind === kind && adding.role === role;
  const tooOld = sec.filterSupported === false;
  const addOff = busy || locked || tooOld || notTags || choices === null || (full && !open);
  const left = (choices ?? []).filter((c) => !mine.some((p) => p.id === c.id));
  return (
    <div className="wp-group" data-kind={kind} data-role={role}>
      <div className="wp-ghead">
        <span className="wp-gname">{KIND_WORDS[kind]}<small>{notTags ? 'Not available' : `${mine.length} chosen`}</small></span>
        <button type="button" className="wp-add" disabled={addOff} aria-expanded={open} aria-label={`${open ? 'Close' : 'Add'} ${KIND_WORDS[kind].toLowerCase()}`} onClick={() => onAdding(open ? null : { server: sec.server, kind, role })}>{open ? 'Close' : 'Add'}</button>
      </div>
      {notTags ? <p className="wp-empty">This Immich doesn't support tags.</p> : mine.length === 0 ? <p className="wp-empty">None chosen</p> : (
        <ul className="wp-picks">
          {mine.map((p) => (
            <li key={`${p.kind}:${p.id}`} className="wp-pick" data-missing={p.missing ? '' : undefined}>
              <span className="wp-pick-tx">{p.name}{p.missing ? <><br /><span className="wp-flag">Missing in Immich</span></> : null}</span>
              <button type="button" className="wp-rm" disabled={busy || locked} aria-label={`Remove ${p.name}`} onClick={() => onRemove(sentPick(p))}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      {open ? (
        left.length === 0 ? <p className="wp-empty">Nothing else to add</p> : (
          <ul className="wp-picks wp-choices">
            {left.map((c) => (
              <li key={c.id} className="wp-pick">
                <button type="button" className="wp-choice" data-choice={c.id} disabled={busy} onClick={() => onPick({ server: sec.server, kind, role, id: c.id })}>{c.name}</button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}

/** One server's cards: Which photos, Show on the wall (matching only), Keep off the wall. */
function Cards({ sec, props, heading: H }: SectionProps & { heading: 'h2' | 'h3' }) {
  const { busy, onMode } = props;
  const hint = nothingChosen(sec.mode, sec.picks);
  const locked = sec.immich === 'not_connected';
  const modes: [Mode, string][] = [['all', 'Whole library'], ['matching', 'Only matching photos']];
  return (
    <>
      <div className="wp-card">
        <H>Which photos</H>
        <div className="wp-modes">
          {modes.map(([mode, words]) => (
            <button key={mode} type="button" className="wp-mode" aria-pressed={sec.mode === mode} disabled={busy || locked || (mode === 'matching' && sec.filterSupported === false)} onClick={() => { if (sec.mode !== mode) onMode(sec.server, mode); }}>{words}</button>
          ))}
        </div>
      </div>
      {sec.mode === 'matching' ? (
        <div className="wp-card">
          <H>Show on the wall</H>
          {hint ? <p className="wp-hint">{NOTHING_CHOSEN}</p> : null}
          <Group kind="album" role="include" sec={sec} props={props} />
          <Group kind="tag" role="include" sec={sec} props={props} />
          <Group kind="person" role="include" sec={sec} props={props} />
        </div>
      ) : null}
      <div className="wp-card">
        <H>Keep off the wall</H>
        <Group kind="album" role="exclude" sec={sec} props={props} />
        <Group kind="tag" role="exclude" sec={sec} props={props} />
      </div>
    </>
  );
}

/** The page as drawn from its state; WallPhotosSection below holds the state and talks to the Burrow. */
export function WallPhotosView(props: WallPhotosViewProps) {
  const { page, problem, onBack } = props;
  const bar = (
    <div className="wp-bar">
      <button type="button" className="wp-back" onClick={onBack}>Back</button>
      <div className="wp-title"><h1>Wall photos</h1><p>what the kitchen wall shows</p></div>
    </div>
  );
  const one = page.servers.length === 1 ? page.servers[0]! : null;
  if (one) {
    // One server: no heading, the page as it was before there could be more.
    const notice = sectionNotice(one, one.mode, one.picks);
    const banner = notice !== null && one.immich !== 'ok';
    return (
      <section className="wall-settings wp-page" aria-label="Wall photos">
        {bar}
        {problem ? <p className="wp-warn" role="alert">{problem}</p> : null}
        {banner ? <p className="wp-warn" role="alert">{notice}</p> : null}
        {one.filterSupported === false ? <p className="wp-warn" role="alert">{FILTER_TOO_OLD}</p> : null}
        <Cards sec={one} props={props} heading="h2" />
        <p className="wp-count">{page.picksUsed} of {page.maxPicks} picks used.{one.immich === 'offline' ? ' You can still switch modes or remove picks.' : ''}</p>
        <p className="wp-note">Phones still see every photo.</p>
      </section>
    );
  }
  return (
    <section className="wall-settings wp-page" aria-label="Wall photos">
      {bar}
      {problem ? <p className="wp-warn" role="alert">{problem}</p> : null}
      {page.servers.map((sec) => {
        const notice = serverNotice(sec);
        return (
          <Fragment key={sec.server}>
            <h2 className="wp-srv">{sec.name}<small>{serverSource(sec.server)}</small></h2>
            {notice ? <p className="wp-warn" role="alert">{notice}</p> : null}
            {sec.filterSupported === false ? <p className="wp-warn" role="alert">{FILTER_TOO_OLD}</p> : null}
            <Cards sec={sec} props={props} heading="h3" />
          </Fragment>
        );
      })}
      <p className="wp-count">{`${page.picksUsed} of ${page.maxPicks} picks used ${across(page.servers.length)}.`}</p>
      <p className="wp-note">Phones still see every photo.</p>
    </section>
  );
}

const failure = (error: unknown) => (error instanceof Error && error.message ? error.message : `${houseWords().house.name} did not answer. Try again.`);

/** Reads the sources once, then shows each save's own answer; an older answer never replaces a newer one. */
export function WallPhotosSection({ go }: WallSettingsSectionProps) {
  const [order] = useState<AnswerOrder>(() => createAnswerOrder());
  const [page, setPage] = useState<WallSourcesPage | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState<Adding>(null);

  useEffect(() => {
    let live = true;
    const asked = order.ask();
    call<WallSourcesPage>(PHOTOS_PATH)
      .then((answer) => { if (live && order.show(asked)) setPage(answer); })
      .catch((error: unknown) => { if (live && order.current(asked)) setProblem(failure(error)); });
    return () => { live = false; };
  }, [order]);

  async function save(server: string, mode: Mode, picks: readonly SentPick[]) {
    setBusy(true);
    setProblem('');
    const asked = order.ask();
    try {
      const answer = await call<WallSourcesPage>(PHOTOS_PATH, { method: 'PUT', body: JSON.stringify(sentBody(server, mode, picks)) });
      if (order.show(asked)) setPage(answer);
    } catch (error) {
      const words = saveProblem(order, asked, error);
      if (words !== null) setProblem(words);
    } finally {
      setBusy(false);
    }
  }

  const back = () => go(PHOTOS_HUB);
  if (!page) {
    return (
      <section className="wall-settings wp-page" aria-label="Wall photos">
        <div className="wp-bar">
          <button type="button" className="wp-back" onClick={back}>Back</button>
          <div className="wp-title"><h1>Wall photos</h1><p>what the kitchen wall shows</p></div>
        </div>
        {problem ? <p className="wp-warn" role="alert">{problem}</p> : <p className="wp-note">Reading the wall's photo choices…</p>}
      </section>
    );
  }
  // A change names its server; that server's section is the one sent.
  const sectionOf = (server: string) => page.servers.find((s) => s.server === server);
  return (
    <WallPhotosView
      page={page}
      problem={problem}
      busy={busy}
      adding={adding}
      onMode={(server, mode) => {
        const sec = sectionOf(server);
        setAdding(addingAfterMode(adding));
        if (sec) void save(server, mode, sec.picks);
      }}
      onAdding={setAdding}
      onPick={(pick) => {
        const sec = sectionOf(pick.server);
        setAdding(null);
        if (sec) void save(sec.server, sec.mode, togglePick(sec.picks, pick, page.picksUsed - sec.picks.length));
      }}
      onRemove={(pick) => {
        const sec = sectionOf(pick.server);
        if (sec) void save(sec.server, sec.mode, sec.picks.filter((p) => !(p.kind === pick.kind && p.id === pick.id && p.role === pick.role)));
      }}
      onBack={back}
    />
  );
}
