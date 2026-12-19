/**
 * The parents' wall settings, "Wall photos": which Immich photos the kitchen
 * wall may show (Pensieve wall photo sources). One section of /wall-settings
 * (WallSettings.tsx); a parent signed in on a phone sets it here.
 *
 * Approved mockup var/mockup-wall-photos.html. "Whole library" shows
 * everything except what is kept off; "Only matching photos" shows only what
 * matches the Show picks, minus what is kept off. Every change sends the
 * whole { mode, picks } and draws the page the server answers with. Phones
 * still see every photo.
 */
import { useEffect, useState } from 'react';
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
export type SentPick = { server: 'primary'; kind: PickKind; role: PickRole; id: string };
export type PagePick = SentPick & { name: string; missing: boolean };
export type WallSourcesPage = {
  immich: 'ok' | 'offline' | 'not_connected';
  mode: Mode;
  set: boolean;
  maxPicks: 20;
  picks: PagePick[];
  albums: { id: string; name: string; count: number }[] | null;
  tags: { id: string; name: string }[] | null;
  tagsSupported: boolean | null;
  /** False when this Immich is too old to filter wall photos; null when it cannot be asked. */
  filterSupported: boolean | null;
  people: { id: string; name: string }[];
};

export const MAX_PICKS = 20;

/** What goes back to the server for a pick the page shows: the four keys, nothing else. */
export const sentPick = (pick: SentPick): SentPick => ({ server: pick.server, kind: pick.kind, role: pick.role, id: pick.id });

/**
 * Adds a pick, or removes it when it is already there. Adding to one role takes
 * the same kind and id out of the other. An add past the cap returns the same array.
 */
export function togglePick(picks: readonly SentPick[], pick: SentPick): SentPick[] {
  const same = (p: SentPick) => p.kind === pick.kind && p.id === pick.id;
  if (picks.some((p) => same(p) && p.role === pick.role)) return picks.filter((p) => !same(p));
  const rest = picks.filter((p) => !same(p));
  if (rest.length >= MAX_PICKS) return picks as SentPick[];
  return [...rest, sentPick(pick)];
}

export function sentBody(mode: Mode, picks: readonly SentPick[]): { mode: Mode; picks: SentPick[] } {
  return { mode, picks: picks.map(sentPick) };
}

export const NOTHING_CHOSEN = 'Nothing is chosen, so the wall shows no photos.';

/** Matching with nothing to show: the wall really shows no photos, whether or not Immich answers. */
export function nothingChosen(mode: Mode, picks: readonly SentPick[]): boolean {
  return mode === 'matching' && !picks.some((p) => p.role === 'include');
}

/** The state line the mockup draws above the cards (Immich's own state first), or null when there is none. */
export function sectionNotice(page: WallSourcesPage, mode: Mode, picks: readonly SentPick[]): string | null {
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

export type Adding = { kind: PickKind; role: PickRole } | null;

export type WallPhotosViewProps = {
  page: WallSourcesPage;
  problem: string;
  busy: boolean;
  adding: Adding;
  onMode: (mode: Mode) => void;
  onAdding: (adding: Adding) => void;
  onPick: (pick: SentPick) => void;
  onRemove: (pick: SentPick) => void;
  onBack: () => void;
};

export const FILTER_TOO_OLD = 'Choosing photos for the wall needs Immich 1.135 or newer.';

const KIND_WORDS: Record<PickKind, string> = { album: 'Albums', tag: 'Tags', person: 'People' };

/** What Immich lists for a kind, or null when it cannot be read now. */
function choicesOf(page: WallSourcesPage, kind: PickKind): { id: string; name: string }[] | null {
  if (kind === 'album') return page.albums;
  if (kind === 'tag') return page.tagsSupported === false ? null : page.tags;
  return page.immich === 'ok' ? page.people : null;
}

function Group({ kind, role, props }: { kind: PickKind; role: PickRole; props: WallPhotosViewProps }) {
  const { page, busy, adding, onAdding, onPick, onRemove } = props;
  const mine = page.picks.filter((p) => p.kind === kind && p.role === role);
  const notTags = kind === 'tag' && page.tagsSupported === false;
  const choices = choicesOf(page, kind);
  const locked = page.immich === 'not_connected';
  const full = page.picks.length >= MAX_PICKS;
  const open = adding?.kind === kind && adding.role === role;
  const tooOld = page.filterSupported === false;
  const addOff = busy || locked || tooOld || notTags || choices === null || (full && !open);
  const left = (choices ?? []).filter((c) => !mine.some((p) => p.id === c.id));
  return (
    <div className="wp-group" data-kind={kind} data-role={role}>
      <div className="wp-ghead">
        <span className="wp-gname">{KIND_WORDS[kind]}<small>{notTags ? 'Not available' : `${mine.length} chosen`}</small></span>
        <button type="button" className="wp-add" disabled={addOff} aria-expanded={open} aria-label={`${open ? 'Close' : 'Add'} ${KIND_WORDS[kind].toLowerCase()}`} onClick={() => onAdding(open ? null : { kind, role })}>{open ? 'Close' : 'Add'}</button>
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
                <button type="button" className="wp-choice" data-choice={c.id} disabled={busy} onClick={() => onPick({ server: 'primary', kind, role, id: c.id })}>{c.name}</button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}

/** The page as drawn from its state; WallPhotosSection below holds the state and talks to the Burrow. */
export function WallPhotosView(props: WallPhotosViewProps) {
  const { page, problem, busy, onMode, onBack } = props;
  const notice = sectionNotice(page, page.mode, page.picks);
  const banner = notice !== null && page.immich !== 'ok';
  const hint = nothingChosen(page.mode, page.picks);
  const locked = page.immich === 'not_connected';
  const modes: [Mode, string][] = [['all', 'Whole library'], ['matching', 'Only matching photos']];
  return (
    <section className="wall-settings wp-page" aria-label="Wall photos">
      <div className="wp-bar">
        <button type="button" className="wp-back" onClick={onBack}>Back</button>
        <div className="wp-title"><h1>Wall photos</h1><p>what the kitchen wall shows</p></div>
      </div>
      {problem ? <p className="wp-warn" role="alert">{problem}</p> : null}
      {banner ? <p className="wp-warn" role="alert">{notice}</p> : null}
      {page.filterSupported === false ? <p className="wp-warn" role="alert">{FILTER_TOO_OLD}</p> : null}
      <div className="wp-card">
        <h2>Which photos</h2>
        <div className="wp-modes">
          {modes.map(([mode, words]) => (
            <button key={mode} type="button" className="wp-mode" aria-pressed={page.mode === mode} disabled={busy || locked || (mode === 'matching' && page.filterSupported === false)} onClick={() => { if (page.mode !== mode) onMode(mode); }}>{words}</button>
          ))}
        </div>
      </div>
      {page.mode === 'matching' ? (
        <div className="wp-card">
          <h2>Show on the wall</h2>
          {hint ? <p className="wp-hint">{NOTHING_CHOSEN}</p> : null}
          <Group kind="album" role="include" props={props} />
          <Group kind="tag" role="include" props={props} />
          <Group kind="person" role="include" props={props} />
        </div>
      ) : null}
      <div className="wp-card">
        <h2>Keep off the wall</h2>
        <Group kind="album" role="exclude" props={props} />
        <Group kind="tag" role="exclude" props={props} />
      </div>
      <p className="wp-count">{page.picks.length} of {page.maxPicks} picks used.{page.immich === 'offline' ? ' You can still switch modes or remove picks.' : ''}</p>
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

  async function save(mode: Mode, picks: readonly SentPick[]) {
    setBusy(true);
    setProblem('');
    const asked = order.ask();
    try {
      const answer = await call<WallSourcesPage>(PHOTOS_PATH, { method: 'PUT', body: JSON.stringify(sentBody(mode, picks)) });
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
  return (
    <WallPhotosView
      page={page}
      problem={problem}
      busy={busy}
      adding={adding}
      onMode={(mode) => { setAdding(addingAfterMode(adding)); void save(mode, page.picks); }}
      onAdding={setAdding}
      onPick={(pick) => { setAdding(null); void save(page.mode, togglePick(page.picks, pick)); }}
      onRemove={(pick) => void save(page.mode, page.picks.filter((p) => !(p.kind === pick.kind && p.id === pick.id && p.role === pick.role)))}
      onBack={back}
    />
  );
}
