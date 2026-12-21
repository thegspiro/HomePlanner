import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  api,
  type PensieveItem,
  type PensieveLibrary,
  type PensievePerson,
  type PensieveStatus,
  type PensieveToday,
  type PensieveYear,
} from '../api.ts';
import { DeskMasthead } from '../desk-head.tsx';
import { Icon } from '../icons.tsx';
import { kept } from '../kept.ts';
import { forgetOpened, initialOpened, openedIdentity, useOpened, type IdentityRecord } from '../navigation.ts';
import { saysGone } from '../read-failure.ts';
import {
  agoWords,
  durationLabel,
  formatAsOf,
  itemWords,
  librarySubtitle,
  monthDayOf,
  namesLine,
  pensieveSrc,
  photosAndVideos,
  staleLine,
  statusLine,
  takenDateLine,
  videoWords,
  whoAndWhere,
  yearsOfThisDay,
} from '../pensieve.ts';
import '../pensieve.css';

/**
 * THE PENSIEVE — `/pensieve` (page mockup A, C31, C32, C42–C44).
 *
 * Search on top; while anyone is typing, the results replace everything below
 * it. Otherwise: today's memories as album pages, one chapter per year, newest
 * first ("+N more" opens every photo of that year on this day); the people in
 * the photos (tap one for every photo of that person); a rail of every year in
 * the library (tap one for that year's photos, newest first, 96 at a time);
 * and one line saying when the house photo server was last read. Any photo
 * opens the viewer, full screen.
 *
 * Read-only: nothing on this page writes. Every picture is a Burrow URL from
 * the contract, checked by `pensieveSrc` before it is drawn.
 *
 * Ink: the page head, section labels, hint and foot sit on the ground and take
 * `--on-*`; every `.pv-sheet` paints cream and takes `--ink*`; the viewer
 * paints the deep ground and takes `--on-*`.
 */

export const SEARCH_DEBOUNCE_MS = 350;

type Found = { query: string; status: PensieveStatus; items: PensieveItem[]; failed: boolean };
/** `held`: it opened on the store's copy, which stays when its re-read fails (ISC-36). */
type PersonView = { person: PensievePerson; items: PensieveItem[] | null; failed: boolean; held?: boolean; stale?: boolean };
/** The photo viewer: the list it was opened from (`from`, `key` name that list), and where in it. */
type Viewer = { items: PensieveItem[]; index: number; label: string; from: ViewerFrom; key: string };
/** One year of the library, as far as it has been loaded (C42). `items` is null until the first page answers. */
export type YearView = {
  year: number;
  items: PensieveItem[] | null;
  status: PensieveStatus;
  /** Where the next page starts, across every server; null when the year is all shown. */
  nextCursor: string | null;
  failed: boolean;
  loadingMore: boolean;
  /** The first page showing is the store's earlier copy, and reading it again just failed (fix11). */
  stale?: boolean;
};
/** A chapter whose "+N more" was tapped (C43): every photo of that year on this day, once it answers. */
export type DayOpen = { items: PensieveItem[] | null; status: PensieveStatus; failed: boolean };
/** An opened day that did not get its photos (the call failed, or Immich was down) can be asked for again. */
export const dayRetryable = (open: DayOpen): boolean => open.items !== null && (open.failed || open.status === 'offline');

const drawable = (items: readonly PensieveItem[]) => items.filter((item) => pensieveSrc(item.thumb) && pensieveSrc(item.preview));

/** `more` after `have`, without repeating an id `have` already holds. */
function appendNew(have: readonly PensieveItem[], more: readonly PensieveItem[]): PensieveItem[] {
  const seen = new Set(have.map((item) => item.id));
  const out = [...have];
  for (const item of more) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

/** A chapter of today's memories: its lead photo, the rest, and both in the order the viewer steps through. */
function chapterPhotos(entry: PensieveYear, open: DayOpen | undefined) {
  const lead = entry.items.find((item) => item.kind === 'image') ?? entry.items[0]!;
  const rest = appendNew([], [...entry.items, ...(open?.items ?? [])]).filter((item) => item.id !== lead.id);
  return { lead, rest, ordered: [lead, ...rest] };
}

/** The opened levels (O05 to O07) hold identities, never the views (fix7): a person's id, a year, and the photo with
 *  the list it was opened from. Each reopens through the screen's own way of opening it, with a fresh read. */
type PensievePersonLevel = string;
type PensieveYearLevel = number;
type ViewerFrom = 'search' | 'person' | 'year' | 'today';
type PensievePhotoLevel = IdentityRecord<{ from: ViewerFrom; key: string; photo: string }>;


/** The lists a photo can be opened from, as they stand. */
type ViewerSources = {
  found: Found | null; personView: PersonView | null; yearView: YearView | null; today: PensieveToday | null; days: Record<number, DayOpen>;
};

/** The viewer on the photo an identity names, in the list it names, as that list stands now; null when the list is not
 *  the one showing or no longer holds the photo. */
function viewerOn(level: PensievePhotoLevel, from: ViewerSources): Viewer | null {
  let items: PensieveItem[] | null = null;
  let label = '';
  if (level.from === 'search' && from.found?.query === level.key) {
    items = from.found.items;
    label = `“${level.key}”`;
  } else if (level.from === 'person' && from.personView?.person.id === level.key) {
    items = from.personView.items;
    label = from.personView.person.name;
  } else if (level.from === 'year' && from.yearView !== null && String(from.yearView.year) === level.key) {
    items = from.yearView.items;
    label = level.key;
  } else if (level.from === 'today' && from.today) {
    const entry = from.today.years.map((year) => ({ ...year, items: drawable(year.items) }))
      .find((year) => String(year.year) === level.key && year.items.length > 0);
    if (entry) items = chapterPhotos(entry, from.days[entry.year]).ordered;
    label = level.key;
  }
  const index = items?.findIndex((item) => item.id === level.photo) ?? -1;
  return items && index >= 0 ? { items, index, label, from: level.from, key: level.key } : null;
}

function photoLevel(viewer: Viewer): PensievePhotoLevel | null {
  const item = viewer.items[viewer.index];
  return item ? openedIdentity({ from: viewer.from, key: viewer.key, photo: item.id }) : null;
}

export function Pensieve({ now = new Date() }: { now?: Date }) {
  /** A person's page as it opens: what the store already holds for her, if anything, until her read answers (CONTRACT
   *  7.1 step 5). An answer that said the photo server was away is not an earlier copy worth showing. The seed's call
   *  text is the read's (readPerson), with no signal. */
  function personOpening(id: string, known: PensievePerson | undefined): PersonView {
    const signal: AbortSignal | undefined = undefined;
    const copy = kept(() => api.pensievePerson(id, signal));
    const held = copy && copy.status !== 'offline' ? copy : undefined;
    return {
      person: held?.person ?? known ?? { id, name: '', immichName: '', userId: null, face: '' },
      items: held ? drawable(held.items) : null,
      failed: false,
      held: held !== undefined,
    };
  }

  /** A year as it opens: the first page the store already holds for it, if any, until fetchYear refreshes it. */
  function yearOpening(year: number): YearView {
    const first = null;
    const signal: AbortSignal | undefined = undefined;
    const copy = kept(() => api.pensieveYear(year, first, signal));
    const held = copy && copy.status !== 'offline' ? copy : undefined;
    return {
      year,
      items: held ? drawable(held.items) : null,
      status: held?.status ?? 'ok',
      nextCursor: held?.nextCursor ?? null,
      failed: false,
      loadingMore: false,
    };
  }

  const [today, setToday] = useState<PensieveToday | null>(null);
  const [todayFailed, setTodayFailed] = useState(false);
  const [library, setLibrary] = useState<PensieveLibrary | null>(null);
  const [people, setPeople] = useState<PensievePerson[]>([]);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [searching, setSearching] = useState(false);
  // What a Back from another door reopens: the levels' identities. A person's or a year's page opens in the first
  // render on the store's copy, if any, and its read goes out in the mount effect; the photo opens only if that copy
  // holds it.
  const [reopened] = useState(() => {
    const person = initialOpened<PensievePersonLevel>('pensieve:person');
    const year = person === null ? initialOpened<PensieveYearLevel>('pensieve:year') : null;
    return { person, year, photo: initialOpened<PensievePhotoLevel>('pensieve:photo') };
  });
  const [personView, setPersonView] = useState<PersonView | null>(() => reopened.person === null ? null : personOpening(reopened.person, undefined));
  const [yearView, setYearView] = useState<YearView | null>(() => reopened.year === null ? null : yearOpening(reopened.year));
  const [days, setDays] = useState<Record<number, DayOpen>>({});
  const [viewer, setViewer] = useState<Viewer | null>(() =>
    reopened.photo === null ? null : viewerOn(reopened.photo, { found: null, personView, yearView, today: null, days: {} }));
  // Opened things (CONTRACT §8.1 O05 to O07; ISA Decisions 2026-11-13 07:50), parent first: the
  // photo viewer opens above the person or the year it was opened from. Another year on the rail replaces the year.
  useOpened<PensievePersonLevel>('pensieve:person', personView?.person.id ?? null, (next) => {
    if (next === null) closePerson();
    else openPerson(next, true);
  });
  useOpened<PensieveYearLevel>('pensieve:year', yearView?.year ?? null, (next) => {
    if (next === null) closeYear();
    else openYear(next, true);
  });
  useOpened<PensievePhotoLevel>('pensieve:photo', viewer === null ? null : photoLevel(viewer), (next) => {
    if (next === null) {
      setViewer(null);
      return;
    }
    // The photo, in the list it was opened from as that list stands now; gone from it, it does not reopen.
    const again = viewerOn(next, { found: searchingNow ? found : null, personView, yearView, today, days });
    if (!again) return false;
    setViewer(again);
    return true;
  });
  // A person or a year opens at the top of the page, but only after its entry has kept the spot the page was at.
  const toTop = useRef(false);
  useEffect(() => {
    if (!toTop.current) return;
    toTop.current = false;
    window.scrollTo?.({ top: 0 });
  });
  const timer = useRef<number | null>(null);
  const inflight = useRef<AbortController | null>(null);
  const personFetch = useRef<AbortController | null>(null);
  const yearFetch = useRef<AbortController | null>(null);
  const dayFetches = useRef<AbortController[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api.pensieveToday(controller.signal)
      .then((value) => { if (!controller.signal.aborted) setToday(value); })
      .catch(() => { if (!controller.signal.aborted) setTodayFailed(true); });
    api.pensieveYears(controller.signal)
      .then((value) => { if (!controller.signal.aborted) setLibrary(value); })
      .catch(() => undefined);
    api.pensievePeople(controller.signal)
      .then((value) => { if (!controller.signal.aborted) setPeople(value.people); })
      .catch(() => undefined);
    return () => {
      controller.abort();
      if (timer.current !== null) window.clearTimeout(timer.current);
      inflight.current?.abort();
      personFetch.current?.abort();
      yearFetch.current?.abort();
      for (const day of dayFetches.current) day.abort();
    };
  }, []);

  function cancelSearch() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    inflight.current?.abort();
    inflight.current = null;
  }

  function runSearch(text: string) {
    cancelSearch();
    const q = text.trim();
    if (!q) {
      setFound(null);
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    inflight.current = controller;
    setSearching(true);
    api.pensieveSearch(q, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setFound({ query: q, status: result.status, items: drawable(result.items), failed: false });
        setSearching(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setFound({ query: q, status: 'offline', items: [], failed: true });
        setSearching(false);
      });
  }

  function onQueryChange(value: string) {
    setQuery(value);
    if (timer.current !== null) window.clearTimeout(timer.current);
    if (!value.trim()) {
      cancelSearch();
      setFound(null);
      setSearching(false);
      return;
    }
    // A person's photos stay open under the results, as a year's do: typing is a filter (O08), never a Back, so it
    // moves no history entry and no scroll spot, and clearing the search shows her photos again.
    setSearching(true);
    timer.current = window.setTimeout(() => runSearch(value), SEARCH_DEBOUNCE_MS);
  }

  function clearSearch() {
    cancelSearch();
    setQuery('');
    setFound(null);
    setSearching(false);
    inputRef.current?.focus();
  }

  /** Her page, from a tap on her face or from her id alone (a Forward): it opens on what the store already holds for
   *  her, if anything, and her photos are always read again, so a read that a Back abandoned starts over (finding 4).
   *  `reopening`: the shell restores the page's spot, so it does not jump to the top. */
  function openPerson(who: PensievePerson | string, reopening = false) {
    const id = typeof who === 'string' ? who : who.id;
    closeYear();
    const opening = personOpening(id, typeof who === 'string' ? people.find((person) => person.id === id) : who);
    setPersonView(opening);
    if (!reopening) toTop.current = true;
    readPerson(id, opening);
  }

  /** Her photos, read; the answer lands only while this is still the read for the page showing (closing the page or
   *  opening another aborts it). */
  function readPerson(id: string, opening: PersonView) {
    personFetch.current?.abort();
    const controller = new AbortController();
    personFetch.current = controller;
    const signal = controller.signal;
    api.pensievePerson(id, signal)
      .then((result) => {
        if (signal.aborted || personFetch.current !== controller) return;
        setPersonView({ person: result.person, items: drawable(result.items), failed: result.status === 'offline' });
      })
      .catch((error: unknown) => {
        if (signal.aborted || personFetch.current !== controller) return;
        // Photos already showing stay when the re-read failed; a refused re-read takes them down (ISC-36, ISC-94).
        // ...and say they are from before, with a way to try again (fix11).
        setPersonView((now) => (opening.held && !saysGone(error) && now?.items ? { ...now, stale: true } : { person: opening.person, items: [], failed: true }));
      });
  }

  function closePerson() {
    personFetch.current?.abort();
    setPersonView(null);
  }

  /** One page of a year (C42): the first (`cursor` null) replaces the view, a later page appends to it. */
  function fetchYear(year: number, cursor: string | null) {
    yearFetch.current?.abort();
    const controller = new AbortController();
    yearFetch.current = controller;
    const signal = controller.signal;
    api.pensieveYear(year, cursor, signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setYearView((current) => {
          if (!current || current.year !== year) return current;
          const items = drawable(result.items);
          return {
            year,
            items: cursor === null ? items : appendNew(current.items ?? [], items),
            status: result.status,
            nextCursor: result.nextCursor ?? null,
            failed: false,
            loadingMore: false,
          };
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        // The first page of a year already showing stays when its re-read failed; a refused re-read takes it down.
        setYearView((current) => (current && current.year === year
          ? cursor === null && !saysGone(error) && (current.items?.length ?? 0) > 0
            ? { ...current, stale: true }
            : { ...current, items: saysGone(error) ? [] : current.items ?? [], failed: true, loadingMore: false }
          : current));
      });
  }

  /** A year, from the rail or from the year alone (a Forward): it opens on the first page the store already holds for
   *  it, if any, and fetchYear always reads it again (finding 4's year half). */
  function openYear(year: number, reopening = false) {
    personFetch.current?.abort();
    setPersonView(null);
    setYearView(yearOpening(year));
    if (!reopening) toTop.current = true;
    fetchYear(year, null);
  }

  // A Back from another door reopened a person or a year in the first render: its read goes out now. A photo the
  // store's copy did not hold is not reopened (its list is read again from nothing), so its level is forgotten.
  useEffect(() => {
    if (reopened.person !== null && personView !== null) readPerson(reopened.person, personView);
    if (reopened.year !== null) fetchYear(reopened.year, null);
    if (reopened.photo !== null && viewer === null) forgetOpened('pensieve:photo');
  }, []);

  function moreOfYear() {
    if (!yearView || yearView.nextCursor === null || yearView.loadingMore) return;
    const cursor = yearView.nextCursor;
    setYearView({ ...yearView, loadingMore: true, failed: false });
    fetchYear(yearView.year, cursor);
  }

  function closeYear() {
    yearFetch.current?.abort();
    setYearView(null);
  }

  /** "+N more" on a chapter (C43): ask for every photo of that year on this day. */
  function openDay(year: number) {
    const before = days[year];
    if (before && !dayRetryable(before)) return;
    const controller = new AbortController();
    dayFetches.current.push(controller);
    setDays((current) => ({ ...current, [year]: { items: null, status: 'ok', failed: false } }));
    api.pensieveDay(year, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setDays((current) => ({ ...current, [year]: { items: drawable(result.items), status: result.status, failed: false } }));
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setDays((current) => ({ ...current, [year]: { items: [], status: 'offline', failed: true } }));
      });
  }

  const searchingNow = query.trim() !== '';
  const years = today ? today.years.map((entry) => ({ ...entry, items: drawable(entry.items) })).filter((entry) => entry.items.length > 0) : [];
  const libraryYears = library ? library.years.map((entry) => entry.year) : [];

  return (
    <main className="pv-page">
      <DeskMasthead heading="The Pensieve" title="The Pensieve" sub={librarySubtitle(library)} />
      <div className="pv-pad">
        <form
          className="pv-find"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            runSearch(query);
          }}
        >
          <label className="pv-find-box">
            <span className="pv-vh">Find a photo</span>
            <Icon name="search" />
            <input
              ref={inputRef}
              type="search"
              name="q"
              autoComplete="off"
              enterKeyHint="search"
              placeholder="Find a photo… “crocodile”"
              value={query}
              onChange={(event) => {
                const value = event.currentTarget.value;
                onQueryChange(value);
              }}
            />
            <button className="pv-go" type="submit">Find</button>
          </label>
        </form>
        <p className="pv-hint">Try a thing, a place or a name. The house finds it in the pictures themselves.</p>

        {searchingNow ? (
          <PensieveResults
            query={query.trim()}
            found={found}
            searching={searching}
            onBack={clearSearch}
            nowYear={now.getFullYear()}
            onOpen={(items, index) => setViewer({ items, index, label: `“${query.trim()}”`, from: 'search', key: query.trim() })}
          />
        ) : personView ? (
          <PensievePersonPhotos
            view={personView}
            onBack={closePerson}
            onRetry={() => readPerson(personView.person.id, personView)}
            nowYear={now.getFullYear()}
            onOpen={(items, index) => setViewer({ items, index, label: personView.person.name, from: 'person', key: personView.person.id })}
          />
        ) : yearView ? (
          <>
            <PensieveRail years={libraryYears} active={yearView.year} onJump={openYear} library={library} now={now} />
            <PensieveYearPhotos
              view={yearView}
              onBack={closeYear}
              onMore={moreOfYear}
              nowYear={now.getFullYear()}
              onOpen={(items, index) => setViewer({ items, index, label: String(yearView.year), from: 'year', key: String(yearView.year) })}
            />
          </>
        ) : (
          <>
            <PensieveChapters
              today={today}
              failed={todayFailed}
              years={years}
              now={now}
              days={days}
              onMore={openDay}
              onOpen={(items, index, year) => setViewer({ items, index, label: String(year), from: 'today', key: String(year) })}
            />
            <PensieveFaces people={people} onOpen={openPerson} />
            <PensieveRail years={libraryYears} active={null} onJump={openYear} library={library} now={now} />
            <PensieveFoot today={today} now={now} />
          </>
        )}
      </div>
      {viewer ? (
        <PensieveViewer
          items={viewer.items}
          index={viewer.index}
          label={viewer.label}
          people={people}
          nowYear={now.getFullYear()}
          onIndex={(index) => setViewer({ ...viewer, index })}
          onClose={() => setViewer(null)}
        />
      ) : null}
    </main>
  );
}

function SectionHead({ title, count }: { title: string; count?: string }) {
  return (
    <div className="pv-sec">
      <h2>{title}</h2>
      {count ? <span className="pv-n">{count}</span> : null}
    </div>
  );
}

/** The play mark and the length, or the word "video" once when the length is unknown (C44). */
function VideoBadge({ item }: { item: PensieveItem }) {
  if (item.kind !== 'video') return null;
  return (
    <span className="pv-vid">
      <Icon name="play" />
      <span>{durationLabel(item.durationSec)}</span>
    </span>
  );
}

/** One plain line in a cream sheet: the page's status voice (C33). */
function SheetLine({ children, status }: { children: ReactNode; status?: PensieveStatus }) {
  return <p className="pv-sheet pv-line" role="status" data-pensieve-status={status}>{children}</p>;
}

/** What an opened chapter says while its whole day loads, or when it could not (C33 words). */
function dayLine(open: DayOpen): string | null {
  if (open.items === null) return 'Looking for the rest…';
  if (open.failed) return 'The rest of this day could not be opened just now.';
  if (open.status === 'not_connected') return statusLine('not_connected', false);
  if (open.status === 'offline') return 'The house photo server is not answering right now, so these are the photos the page already had.';
  return null;
}

const NO_DAYS: Record<number, DayOpen> = {};

export function PensieveChapters({
  today,
  failed,
  years,
  now,
  onOpen,
  days = NO_DAYS,
  onMore = () => undefined,
}: {
  today: PensieveToday | null;
  failed: boolean;
  years: PensieveYear[];
  now: Date;
  onOpen: (items: PensieveItem[], index: number, year: number) => void;
  /** Chapters whose "+N more" was tapped, by year (C43). */
  days?: Record<number, DayOpen>;
  onMore?: (year: number) => void;
}) {
  if (!today) {
    return (
      <section aria-label="On this day">
        <SectionHead title="On this day" />
        <SheetLine>{failed ? 'The Pensieve could not be reached just now.' : 'Looking in the Pensieve…'}</SheetLine>
      </section>
    );
  }
  const line = statusLine(today.status, years.length > 0);
  const stale = staleLine(today.status, today.asOf, now);
  const total = years.reduce((sum, entry) => sum + entry.count, 0);
  const videos = years.reduce((sum, entry) => sum + entry.videos, 0);
  const count = years.length > 0
    ? `${yearsOfThisDay(years.length, monthDayOf(years[0]!.items[0]?.takenAt))} · ${photosAndVideos(total, videos)}`
    : undefined;
  return (
    <section aria-label="On this day">
      <SectionHead title="On this day" count={count} />
      {line ? <SheetLine status={today.status}>{line}</SheetLine> : null}
      {stale && !line ? <p className="pv-stale" role="status">These are the photos {stale}: the house photo server has not answered since.</p> : null}
      {years.length > 0 ? (
        <div className="pv-chapters">
          {years.map((entry) => {
            const open = days[entry.year];
            // "+N more" counts the whole day, as the mockup does. Opening it asks
            // the server for every photo of that year on this day (C43): the
            // chapter's own photos stay first, the rest follow as they answer.
            const { lead, rest, ordered } = chapterPhotos(entry, open);
            const shown = open ? rest : rest.slice(0, 3);
            // A day that could not be opened keeps its "+N more" so it can be tried again.
            const hidden = open && !dayRetryable(open) ? 0 : Math.max(0, entry.count - 1 - shown.length);
            const line = open ? dayLine(open) : null;
            const who = namesLine(lead.people);
            return (
              <section className="pv-sheet pv-chap" id={`pv-year-${entry.year}`} key={entry.year} aria-label={String(entry.year)}>
                <div className="pv-chap-hd">
                  <span className="pv-chap-y">{entry.year}</span>
                  <span className="pv-chap-ago">{entry.ago}</span>
                  <span className="pv-chap-cnt">{photosAndVideos(entry.count, entry.videos)}</span>
                </div>
                <button className="pv-lead" type="button" onClick={() => onOpen(ordered, 0, entry.year)}>
                  <img src={lead.preview} alt="" loading="lazy" decoding="async" />
                  <VideoBadge item={lead} />
                  <span className="pv-cap">
                    <b>{who || `This day in ${entry.year}`}</b>
                    {lead.place ? <span>{lead.place}</span> : null}
                  </span>
                  <span className="pv-vh">Open the photo</span>
                </button>
                {shown.length > 0 || hidden > 0 ? (
                  <div className="pv-more">
                    {shown.map((item, position) => (
                      <button type="button" key={item.id} onClick={() => onOpen(ordered, position + 1, entry.year)}>
                        <img src={item.thumb} alt="" loading="lazy" decoding="async" />
                        <VideoBadge item={item} />
                        <span className="pv-vh">{item.kind === 'video' ? 'Play the video' : 'Open the photo'}</span>
                      </button>
                    ))}
                    {hidden > 0 ? (
                      <button type="button" className="pv-rest" onClick={() => onMore(entry.year)}>
                        +{hidden}<small>more</small>
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {line ? <p className="pv-beyond" role="status" data-pensieve-status={open?.status}>{line}</p> : null}
              </section>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

export function PensieveFaces({ people, onOpen }: { people: PensievePerson[]; onOpen: (person: PensievePerson) => void }) {
  const faces = people.filter((person) => pensieveSrc(person.face));
  if (faces.length === 0) return null;
  // Named friends are in this list too, so it is headed for what it is (C44).
  return (
    <section aria-label="People in the photos">
      <SectionHead title="People in the photos" count={`${faces.length} ${faces.length === 1 ? 'face' : 'faces'}`} />
      <div className="pv-sheet">
        <ul className="pv-faces">
          {faces.map((person) => (
            <li key={person.id}>
              <button type="button" onClick={() => onOpen(person)}>
                <img src={person.face} alt="" loading="lazy" decoding="async" />
                <span className="pv-face-name">{person.name}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="pv-faces-cap">Tap a face for every photo of that person. Names come from <b>the Keeper</b>; a new face waits until a parent names it.</p>
      </div>
    </section>
  );
}

/**
 * Every year in the library, newest first (C42); the count names its first and
 * last year. Tapping a year opens that year's photos. A stale library says
 * "as of" beside the count.
 */
export function PensieveRail({
  years,
  active,
  onJump,
  library = null,
  now = new Date(),
}: {
  years: number[];
  active: number | null;
  onJump: (year: number) => void;
  library?: PensieveLibrary | null;
  now?: Date;
}) {
  if (years.length === 0) return null;
  const sorted = [...new Set(years)].sort((a, b) => b - a);
  const span = sorted.length > 1 ? `${sorted.at(-1)} to ${sorted[0]}` : String(sorted[0]);
  const stale = library ? staleLine(library.status, library.asOf, now) : null;
  return (
    <section aria-label="By year">
      <SectionHead title="By year" count={stale ? `${span} · ${stale}` : span} />
      <div className="pv-sheet">
        <ul className="pv-rail">
          {sorted.map((year) => (
            <li key={year}>
              <button type="button" aria-pressed={active === year} onClick={() => onJump(year)}>{year}</button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function PensieveFoot({ today, now }: { today: PensieveToday | null; now: Date }) {
  if (!today || today.status === 'not_connected') return null;
  const at = formatAsOf(today.asOf, now);
  return (
    <p className="pv-asof">
      Photos live on the house photo server. The Pensieve looks in every 15 minutes{at ? ` · last look ${at}` : ''}
    </p>
  );
}

function PhotoCells({ items, onOpen, nowYear, yearChips = true }: { items: PensieveItem[]; onOpen: (index: number) => void; nowYear: number; yearChips?: boolean }) {
  return (
    <div className="pv-cells">
      {items.map((item, index) => (
        <button type="button" key={item.id} onClick={() => onOpen(index)}>
          <img src={item.thumb} alt="" loading="lazy" decoding="async" />
          {yearChips ? <span className="pv-yrchip">{item.year}</span> : null}
          <VideoBadge item={item} />
          <span className="pv-vh">{`${item.kind === 'video' ? 'Play the video' : 'Open the photo'} from ${item.year}, ${agoWords(item.year, nowYear)}`}</span>
        </button>
      ))}
    </div>
  );
}

export function PensieveResults({
  query,
  found,
  searching,
  onBack,
  onOpen,
  nowYear = new Date().getFullYear(),
}: {
  query: string;
  found: Found | null;
  searching: boolean;
  onBack: () => void;
  onOpen: (items: PensieveItem[], index: number) => void;
  nowYear?: number;
}) {
  const current = found && found.query === query ? found : null;
  const items = current?.items ?? [];
  const years = [...new Set(items.map((item) => item.year))].sort((a, b) => a - b);
  const count = current && !searching ? `${items.length} for “${query}”` : undefined;
  let line: string | null = null;
  if (!current || searching) line = 'Looking…';
  else if (current.failed) line = 'The Pensieve could not search just now. Try again in a moment.';
  else if (current.status === 'not_connected' || (current.status === 'offline' && items.length === 0)) line = statusLine(current.status, false);
  else if (items.length === 0) line = `Nothing found for “${query}”. Try another word, a place or a name.`;
  return (
    <section aria-label="Found">
      <SectionHead title="Found" count={count} />
      <div className="pv-sheet pv-res" aria-busy={searching}>
        <div className="pv-q">
          <b>{query}</b>
          {years.length > 0 ? <span>{years.join(' · ')}</span> : null}
          <button className="pv-back" type="button" onClick={onBack}>
            <Icon name="chevLeft" />
            back
          </button>
        </div>
        {line ? <p className="pv-line pv-line-in" role="status">{line}</p> : (
          <>
            <PhotoCells items={items} nowYear={nowYear} onOpen={(index) => onOpen(items, index)} />
            <p className="pv-how">
              Found by what is in the picture, or by a name.
              {items.some((item) => item.kind === 'video') ? ' Videos are in there too.' : ''}
            </p>
          </>
        )}
      </div>
    </section>
  );
}

export function PensievePersonPhotos({
  view,
  onBack,
  onOpen,
  onRetry,
  nowYear = new Date().getFullYear(),
}: {
  view: PersonView;
  onBack: () => void;
  onOpen: (items: PensieveItem[], index: number) => void;
  /** Read her photos again after a read that failed (fix8: the next tap tries again). */
  onRetry?: () => void;
  nowYear?: number;
}) {
  const items = view.items ?? [];
  const face = pensieveSrc(view.person.face);
  let line: string | null = null;
  if (view.items === null) line = 'Looking…';
  else if (view.failed) line = 'The Pensieve could not find those photos just now.';
  else if (items.length === 0) line = `No photos of ${view.person.name} yet.`;
  return (
    <section aria-label={view.person.name}>
      <SectionHead title="Photos of" count={view.items ? itemWords(items) : undefined} />
      <div className="pv-sheet pv-res">
        <div className="pv-q">
          {face ? <img className="pv-q-face" src={face} alt="" /> : null}
          <b>{view.person.name}</b>
          <span>newest first</span>
          <button className="pv-back" type="button" onClick={onBack}>
            <Icon name="chevLeft" />
            back
          </button>
        </div>
        {line ? <p className="pv-line pv-line-in" role="status">{line}</p> : (
          <PhotoCells items={items} nowYear={nowYear} onOpen={(index) => onOpen(items, index)} />
        )}
        {view.stale ? <p className="pv-how" role="status">These photos could not be read again just now; they are from before.</p> : null}
        {(view.failed || view.stale) && onRetry ? <button className="pv-load" type="button" onClick={onRetry}>Try again</button> : null}
      </div>
    </section>
  );
}

/**
 * One year of the library (C42): its photos and videos newest first, 96 at a
 * time, with "Load more" while the house has more. The count names photos and
 * videos apart and says "so far" until the last page is in.
 */
export function PensieveYearPhotos({
  view,
  onBack,
  onMore,
  onOpen,
  nowYear = new Date().getFullYear(),
}: {
  view: YearView;
  onBack: () => void;
  onMore: () => void;
  onOpen: (items: PensieveItem[], index: number) => void;
  nowYear?: number;
}) {
  const items = view.items ?? [];
  let line: string | null = null;
  if (view.items === null) line = 'Looking…';
  else if (view.failed && items.length === 0) line = `The Pensieve could not open ${view.year} just now.`;
  else if (view.status === 'not_connected') line = statusLine('not_connected', false);
  else if (view.status === 'offline' && items.length === 0) line = statusLine('offline', false);
  else if (items.length === 0 && view.nextCursor === null) line = `No photos from ${view.year} on the house photo server.`;
  const count = view.items === null ? undefined : `${itemWords(items)}${view.nextCursor !== null ? ' so far' : ''}`;
  return (
    <section aria-label={String(view.year)}>
      <SectionHead title={`Photos from ${view.year}`} count={count} />
      <div className="pv-sheet pv-res" aria-busy={view.items === null || view.loadingMore}>
        <div className="pv-q">
          <b>{view.year}</b>
          <span>{agoWords(view.year, nowYear)} · newest first</span>
          <button className="pv-back" type="button" onClick={onBack}>
            <Icon name="chevLeft" />
            back
          </button>
        </div>
        {line ? <p className="pv-line pv-line-in" role="status" data-pensieve-status={view.status}>{line}</p> : (
          <PhotoCells items={items} nowYear={nowYear} yearChips={false} onOpen={(index) => onOpen(items, index)} />
        )}
        {view.failed && items.length > 0 ? (
          <p className="pv-how" role="status">The next photos could not be loaded just now. Try again.</p>
        ) : view.stale ? (
          <p className="pv-how" role="status">These photos could not be read again just now; they are from before. Tap {view.year} to try again.</p>
        ) : null}
        {view.nextCursor !== null ? (
          <button className="pv-load" type="button" disabled={view.loadingMore} onClick={onMore}>
            {view.loadingMore ? 'Loading…' : `Load more from ${view.year}`}
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** What a key does in the open viewer: close it, step to an index, or nothing. */
export function viewerKey(key: string, at: number, length: number): 'close' | number | null {
  if (key === 'Escape') return 'close';
  if (key === 'ArrowLeft' && at > 0) return at - 1;
  if (key === 'ArrowRight' && at < length - 1) return at + 1;
  return null;
}

/**
 * The open photo (C32): the preview fills the screen; a video plays inline from
 * its Burrow video route. Year, how long ago, who and where underneath, a chip
 * per person (with their face when the family list has one). Previous and Next
 * step through the list it was opened from; the arrow keys do the same, Escape
 * and the Close button close it, and focus goes back where it came from.
 */
export function PensieveViewer({
  items,
  index,
  label,
  people,
  nowYear,
  onIndex,
  onClose,
}: {
  items: PensieveItem[];
  index: number;
  label: string;
  people: PensievePerson[];
  nowYear: number;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const at = Math.min(Math.max(index, 0), items.length - 1);
  const item = items[at];
  const hasPrev = at > 0;
  const hasNext = at < items.length - 1;

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      opener?.focus?.();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const action = viewerKey(event.key, at, items.length);
      if (action === null) return;
      // A focused video keeps its own arrow keys (seek); Escape still closes.
      if (action !== 'close' && event.target instanceof HTMLVideoElement) return;
      event.preventDefault();
      if (action === 'close') onClose();
      else onIndex(action);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [at, items.length, onClose, onIndex]);

  if (!item) return null;
  const preview = pensieveSrc(item.preview);
  const video = item.kind === 'video' ? pensieveSrc(item.video) : null;
  const who = namesLine(item.people);
  const faces = new Map(people.map((person) => [person.name, pensieveSrc(person.face)]));
  const place = item.place?.trim() ?? '';
  const date = takenDateLine(item.takenAt);
  return (
    <div className="pv-viewer" role="dialog" aria-modal="true" aria-label={`${item.kind === 'video' ? 'Video' : 'Photo'} from ${item.year}`}>
      <div className="pv-viewer-bar">
        <button ref={closeRef} type="button" onClick={onClose}>
          <Icon name="close" />
          Close
        </button>
        <span className="pv-viewer-cnt">{at + 1} of {items.length} · {label}</span>
        <span aria-hidden="true" />
      </div>
      <div className="pv-viewer-pic">
        {video ? (
          <video key={item.id} src={video} poster={preview ?? undefined} controls playsInline preload="metadata" />
        ) : preview ? (
          <img key={item.id} src={preview} alt={whoAndWhere(item.people, item.place) || `A photo from ${item.year}`} />
        ) : null}
      </div>
      <div className="pv-viewer-cap">
        <div className="pv-viewer-k">{item.year} · {agoWords(item.year, nowYear)}{item.kind === 'video' ? ` · ${videoWords(item.durationSec)}` : ''}</div>
        {who ? <div className="pv-viewer-t">{who}</div> : null}
        <div className="pv-viewer-s">{[place, date].filter(Boolean).join(' · ')}</div>
        {item.people.length > 0 ? (
          <div className="pv-viewer-chips">
            {[...new Set(item.people)].map((name) => {
              const face = faces.get(name);
              return (
                <span key={name}>
                  {face ? <img src={face} alt="" /> : null}
                  {name}
                </span>
              );
            })}
          </div>
        ) : null}
      </div>
      <div className="pv-viewer-nav">
        <button type="button" disabled={!hasPrev} onClick={() => onIndex(at - 1)}>
          <Icon name="chevLeft" />
          Previous
        </button>
        <button type="button" disabled={!hasNext} onClick={() => onIndex(at + 1)}>
          Next
          <Icon name="chev" />
        </button>
      </div>
    </div>
  );
}
