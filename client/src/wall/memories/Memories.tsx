/**
 * The wall's memories viewer (run ISA burrow-wall-memories; approved look:
 * design/wall-memories-mockup.html, Alex 2026-11-22: "Yes, build it").
 *
 * A tap on any Pensieve photo on the wall opens this over the stage: the
 * photo whole in its cream frame, the gallery label beside it (the year, how
 * long ago, who and where), the years of this day down the left and the year's
 * photos as thumbnails. Arrows, a sideways swipe, a thumbnail, a year or the
 * arrow keys move through the photos. CLOSE sits where a door's HOME sits and
 * puts the wall back where it was.
 *
 * It opens at once on the slides the wall already holds, and takes the day's
 * whole stored set when that read lands. The read answers only the wall's own
 * networks: anywhere else, or when it fails, the viewer keeps the slides.
 * Nothing here writes, retries on a timer, or changes the address.
 *
 * `WallMemoriesView` draws one state and holds none, so a test can draw any
 * day; `WallMemories` holds the state and the one read.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { api, type PensieveSlide, type PensieveWallDay, type PensieveWallYearDay } from '../../api.ts';
import { createAnswerOrder, type AnswerOrder } from '../../answer-order.ts';
import { WallDoorIcon } from '../views/WallViewBar.tsx';
import {
  allPhotos, daySet, dayWords, fitPhoto, photosWords, slidePhoto, slidesSet, stayOrFirst, stepFrom, swipeStep, takeDay, thumbPage, THUMBS_PER_PAGE, whoLines, whoWords,
  withPhoto,
  withYearDay, yearRail, type MemoryPhoto, type MemorySet,
} from './model.ts';
import '../wall-memories.css';

/** A photo's own size, learned when it loads. */
export type PhotoSize = { w: number; h: number };

export type WallMemoriesViewProps = {
  set: MemorySet;
  /** The photo showing; the first photo when this id is not in the set. */
  currentId: string | null;
  /** The sizes of the photos that have loaded, by id. */
  sizes: ReadonlyMap<string, PhotoSize>;
  /** What would not load: `photo:<id>` and `thumb:<id>`. */
  failed: ReadonlySet<string>;
  onClose: () => void;
  onShow: (id: string) => void;
  onSize: (id: string, w: number, h: number) => void;
  onFailed: (key: string) => void;
  /** Fetch every photo of a year's day. Without it the viewer says in words where the rest are. */
  onMore?: (year: number) => void;
  /** The years whose whole day is being fetched, or could not be. */
  moreState?: ReadonlyMap<number, 'loading' | 'failed'>;
  /** The swipe's handlers, on the photo's area. */
  swipe?: {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerCancel: () => void;
  };
};

function Arrow({ way }: { way: 'before' | 'after' }) {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path d={way === 'before' ? 'M30 8L14 24l16 16' : 'M18 8l16 16-16 16'} />
    </svg>
  );
}

export function WallMemoriesView({ set, currentId, sizes, failed, onClose, onShow, onSize, onFailed, onMore, moreState, swipe }: WallMemoriesViewProps) {
  const photos = allPhotos(set);
  const current: MemoryPhoto | null = photos.find((photo) => photo.id === currentId) ?? photos[0] ?? null;
  const date = dayWords(set.date);
  const bar = (
    <header className="wall-mem-bar">
      <button type="button" className="wall-home-btn" data-mem-close="" aria-label="Close: back to where you were" onClick={onClose}>
        <WallDoorIcon door="home" />
        <span>CLOSE</span>
      </button>
      <div className="wall-view-name">
        <div>
          <h1>ON THIS DAY</h1>
          <p>{date ? `${date} · from the Pensieve` : 'from the Pensieve'}</p>
        </div>
      </div>
      {current ? (
        <div className="wall-mem-count" data-mem-count="">
          <b>{photos.indexOf(current) + 1} of {photos.length}</b>
          <span>{set.years.length === 1 ? 'photos from 1 year' : `photos from ${set.years.length} years`}</span>
        </div>
      ) : null}
    </header>
  );

  if (!current) {
    return (
      <section className="wall-memories" role="dialog" aria-modal="true" aria-label="On this day: the day's photos" data-wall-memories={set.source}>
        {bar}
        <p className="wall-mem-empty" role="status">No photos from this day yet.</p>
      </section>
    );
  }

  const year = set.years.find((one) => one.year === current.year)!;
  const yearOf = (wanted: number) => set.years.find((one) => one.year === wanted)!;
  const showYear = (wanted: number) => {
    const firstOf = yearOf(wanted).items[0];
    if (firstOf) onShow(firstOf.id);
  };
  const step = (delta: number) => {
    const next = stepFrom(set, current.id, delta);
    if (next) onShow(next.id);
  };
  const rail = yearRail(set.years.map((one) => one.year), current.year);
  const thumbs = thumbPage(year.items, current.id);
  /** The thumbnails before or after these: the first photo of that page becomes the photo showing. */
  const turnThumbs = (delta: number) => {
    const target = year.items[(thumbs.page + delta) * THUMBS_PER_PAGE];
    if (target) onShow(target.id);
  };
  const firstThumb = thumbs.page * THUMBS_PER_PAGE + 1;
  const neighbours = [stepFrom(set, current.id, -1), stepFrom(set, current.id, 1)]
    .filter((photo, at, list): photo is MemoryPhoto => photo !== null && photo.id !== current.id && list.findIndex((one) => one?.id === photo.id) === at);
  const size = sizes.get(current.id);
  const box = fitPhoto(size?.w ?? 0, size?.h ?? 0);
  const broken = failed.has(`photo:${current.id}`);
  const more = year.photos - year.items.length;
  // The names take the lines the card has spare: a whole family is read in full when there is room for it.
  const nameLines = whoLines({ thumbs: thumbs.shown.length, pager: thumbs.pages > 1, more: more > 0, place: Boolean(current.place) });
  const who = whoWords(current.people, nameLines);
  const place = year.items.indexOf(current) + 1;
  const fetching = moreState?.get(year.year);

  return (
    <section className="wall-memories" role="dialog" aria-modal="true" aria-label="On this day: the day's photos" data-wall-memories={set.source}>
      {bar}

      <nav className="wall-mem-years" aria-label="Years with photos from this day">
        <p className="wall-mem-years-label">Years</p>
        {rail.newer ? (
          <button type="button" className="wall-mem-year wall-mem-year-step" data-mem-years="newer" onClick={() => showYear(rail.newer!.year)}>
            <b>Later</b>
            <span>{rail.newer.count === 1 ? '1 more year' : `${rail.newer.count} more years`}</span>
          </button>
        ) : null}
        {rail.shown.map((one) => {
          const on = one === current.year;
          return (
            <button
              key={one}
              type="button"
              className={on ? 'wall-mem-year is-on' : 'wall-mem-year'}
              data-mem-year={one}
              aria-current={on ? 'true' : undefined}
              onClick={() => showYear(one)}
            >
              <b>{one}</b>
              <span>{photosWords(yearOf(one).items.length)}</span>
            </button>
          );
        })}
        {rail.older ? (
          <button type="button" className="wall-mem-year wall-mem-year-step" data-mem-years="older" onClick={() => showYear(rail.older!.year)}>
            <b>Earlier</b>
            <span>{rail.older.count === 1 ? '1 more year' : `${rail.older.count} more years`}</span>
          </button>
        ) : null}
      </nav>

      <div className="wall-mem-view" data-mem-swipe="" onPointerDown={swipe?.onPointerDown} onPointerUp={swipe?.onPointerUp} onPointerCancel={swipe?.onPointerCancel}>
        <figure className="wall-mem-frame" data-mem-photo={current.id} data-mem-ready={size || broken ? 'true' : 'false'}>
          {broken ? (
            <div className="wall-mem-broken" data-mem-fallback="">
              <span className="wall-pic-seal" aria-hidden="true" />
              <p>That photo would not open.</p>
            </div>
          ) : (
            <img
              key={current.id}
              src={current.src}
              alt={who ? `${who}, ${current.year}` : `A photo from ${current.year}`}
              width={box.width}
              height={box.height}
              decoding="async"
              draggable={false}
              onLoad={(event) => onSize(current.id, event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)}
              onError={() => onFailed(`photo:${current.id}`)}
            />
          )}
        </figure>
        {photos.length > 1 ? (
          <>
            <button type="button" className="wall-mem-step wall-mem-before" data-mem-step="before" aria-label="The photo before" onClick={() => step(-1)}>
              <Arrow way="before" />
            </button>
            <button type="button" className="wall-mem-step wall-mem-after" data-mem-step="after" aria-label="The next photo" onClick={() => step(1)}>
              <Arrow way="after" />
            </button>
          </>
        ) : null}
        {/* The photos either side, fetched ahead and never shown here, so a step draws at once. */}
        {neighbours.map((photo) => (
          <img
            key={photo.id}
            className="wall-mem-ahead"
            src={photo.src}
            alt=""
            aria-hidden="true"
            decoding="async"
            draggable={false}
            onLoad={(event) => onSize(photo.id, event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)}
          />
        ))}
      </div>

      <aside className="wall-card wall-mem-side" aria-label="About this photo">
        <p className="wall-label">The Pensieve</p>
        <p className="wall-mem-yr">{current.year}</p>
        <p className="wall-mem-ago">{current.ago}</p>
        {who ? <p className="wall-mem-who" data-mem-who="" style={{ WebkitLineClamp: nameLines }}>{who}</p> : null}
        {current.place ? (
          <p className="wall-mem-where">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.6" /></svg>
            <span>{current.place}</span>
          </p>
        ) : null}
        <div className="wall-mem-rule" />
        <p className="wall-mem-set">
          <b>This day in {current.year}</b>
          <span>{year.items.length < 100 ? 'photo ' : ''}{place} of {year.items.length}</span>
        </p>
        {more > 0 && onMore ? (
          <button type="button" className="wall-mem-more-btn" data-mem-more={more} disabled={fetching === 'loading'} onClick={() => onMore(year.year)}>
            {fetching === 'loading' ? 'Getting the photos…' : fetching === 'failed' ? 'Not loaded. Tap to try again.' : more === 1 ? 'Show 1 more photo' : `Show ${more} more photos`}
          </button>
        ) : more > 0 ? (
          <p className="wall-mem-more" data-mem-more={more}>
            {more === 1 ? '1 more photo from this day is' : `${more} more photos from this day are`} on the Pensieve page.
          </p>
        ) : null}
        <div className="wall-mem-thumbs">
          {thumbs.shown.map((photo) => {
            const on = photo.id === current.id;
            const at = year.items.indexOf(photo) + 1;
            return (
              <button
                key={photo.id}
                type="button"
                className={on ? 'wall-mem-thumb is-on' : 'wall-mem-thumb'}
                data-mem-thumb={photo.id}
                aria-label={`Photo ${at} of ${year.items.length}`}
                aria-current={on ? 'true' : undefined}
                onClick={() => onShow(photo.id)}
              >
                {failed.has(`thumb:${photo.id}`)
                  ? <span className="wall-mem-thumb-none">{at}</span>
                  : <img src={photo.thumb} alt="" decoding="async" draggable={false} onError={() => onFailed(`thumb:${photo.id}`)} />}
                {on ? <svg className="wall-mem-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg> : null}
              </button>
            );
          })}
        </div>
        {thumbs.pages > 1 ? (
          <div className="wall-mem-pages">
            <button type="button" className="wall-mem-page" data-mem-page="before" aria-label="The photos before these" disabled={thumbs.page === 0} onClick={() => turnThumbs(-1)}>
              <Arrow way="before" />
            </button>
            <span>{firstThumb} to {firstThumb + thumbs.shown.length - 1} of {year.items.length}</span>
            <button type="button" className="wall-mem-page" data-mem-page="after" aria-label="The photos after these" disabled={thumbs.page === thumbs.pages - 1} onClick={() => turnThumbs(1)}>
              <Arrow way="after" />
            </button>
          </div>
        ) : null}
      </aside>
    </section>
  );
}

export type WallMemoriesProps = {
  /** The wall photo that was tapped. */
  opened: PensieveSlide;
  /** The slides the wall held at that moment: what shows at once, and all that shows when the day read is refused. */
  slides: readonly PensieveSlide[];
  onClose: () => void;
  /** The day read. The wall's own by default; a test hands in its own. */
  load?: () => Promise<PensieveWallDay>;
  /** One year's whole day ("+N more"). The wall's own by default. */
  loadYear?: (year: number) => Promise<PensieveWallYearDay>;
};

export function WallMemories({ opened, slides, onClose, load = api.panelPensieveMemories, loadYear = api.panelPensieveMemoriesYear }: WallMemoriesProps) {
  const first = useMemo(() => slidePhoto(opened), [opened]);
  const [set, setSet] = useState<MemorySet>(() => withPhoto(slidesSet(slides), first));
  const [currentId, setCurrentId] = useState<string | null>(() => first?.id ?? null);
  const [sizes, setSizes] = useState<ReadonlyMap<string, PhotoSize>>(() => new Map());
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    setFailed((known) => (known.size ? new Set() : known));
  }, [slides]);

  // The day's whole stored set, asked once as the viewer opens. A refusal, a
  // failure or an empty answer leaves the slides in place.
  useEffect(() => {
    let live = true;
    const order = createAnswerOrder();
    const asked = order.ask();
    load().then((day) => {
      if (!live || !order.show(asked)) return;
      setSet((showing) => takeDay(showing, day));
      setCurrentId((id) => stayOrFirst(daySet(day), id));
      setFailed((known) => (known.size ? new Set() : known));
    }).catch(() => { /* the viewer keeps the slides the wall holds */ });
    return () => { live = false; };
  }, [load, first]);

  // "+N more": one year's whole day. Each year's reads are ordered among themselves, one read at a time per year;
  // a read that brings nothing the wall can draw, or fails, leaves the year as it is and says so on the control.
  const [moreState, setMoreState] = useState<ReadonlyMap<number, 'loading' | 'failed'>>(() => new Map());
  const yearOrders = useRef(new Map<number, AnswerOrder>());
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  const loadMore = (year: number) => {
    if (moreState.get(year) === 'loading') return;
    const order = yearOrders.current.get(year) ?? createAnswerOrder();
    yearOrders.current.set(year, order);
    const asked = order.ask();
    const settle = (state: 'loading' | 'failed' | null) => setMoreState((known) => {
      const next = new Map(known);
      if (state) next.set(year, state);
      else next.delete(year);
      return next;
    });
    settle('loading');
    loadYear(year).then((day) => {
      if (!open.current || !order.show(asked)) return;
      const before = set;
      const updated = withYearDay(before, day);
      setSet((showing) => withYearDay(showing, day));
      settle(updated === before ? 'failed' : null);
      if (updated !== before) setFailed((known) => (known.size ? new Set() : known));
    }).catch(() => {
      if (open.current && order.current(asked)) settle('failed');
    });
  };

  // The arrow keys and Escape. The listener reads what is on screen now through a ref set after every render.
  const now = useRef({ set, currentId, onClose });
  useEffect(() => {
    now.current = { set, currentId, onClose };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const at = now.current;
      if (event.key === 'Escape') { at.onClose(); return; }
      const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      const next = delta === 0 ? null : stepFrom(at.set, at.currentId, delta);
      if (next) setCurrentId(next.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // A sideways swipe on the photo. The start is kept at pointer-down and read at pointer-up, both at event time.
  const down = useRef<{ x: number; y: number; pointer: number } | null>(null);
  const swipe = {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      const onControl = event.target instanceof Element && event.target.closest('button') !== null;
      down.current = onControl ? null : { x: event.clientX, y: event.clientY, pointer: event.pointerId };
    },
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => {
      const start = down.current;
      down.current = null;
      if (!start || start.pointer !== event.pointerId) return;
      const by = swipeStep(event.clientX - start.x, event.clientY - start.y);
      const next = by === 0 ? null : stepFrom(set, currentId, by);
      if (next) setCurrentId(next.id);
    },
    onPointerCancel: () => { down.current = null; },
  };

  return (
    <WallMemoriesView
      set={set}
      currentId={currentId}
      sizes={sizes}
      failed={failed}
      onClose={onClose}
      onShow={setCurrentId}
      onSize={(id, w, h) => {
        if (!(w > 0) || !(h > 0)) return;
        setSizes((known) => (known.has(id) ? known : new Map(known).set(id, { w, h })));
      }}
      onFailed={(key) => setFailed((known) => (known.has(key) ? known : new Set(known).add(key)))}
      onMore={loadMore}
      moreState={moreState}
      swipe={swipe}
    />
  );
}
