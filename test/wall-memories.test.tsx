/**
 * The wall's memories viewer (run ISA burrow-wall-memories): a tap on any
 * Pensieve photo on the wall opens the day's photos full screen. These read
 * the viewer's model, its markup and the wall's own rules around it; what a
 * browser does with them (fit at 1920x1080, a real touch, the stacking) is
 * measured in real Chrome and recorded in the run ISA.
 *
 * Every name and place here is made up.
 */
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PensievePanelBlock, PensieveSlide, PensieveWallDay, PensieveWallYearDay, ZoneModeView } from '../client/src/api.ts';
import { PensieveWallPane, PensieveWallSection } from '../client/src/screens/PensieveWall.tsx';
import type { WallView } from '../client/src/wall/contract.ts';
import { PhotoCard } from '../client/src/wall/home/PhotoCard.tsx';
import { WallMemories, WallMemoriesView, type WallMemoriesViewProps } from '../client/src/wall/memories/Memories.tsx';
import {
  allPhotos, daySet, dayWords, fitPhoto, PHOTO_MAX_H, PHOTO_MAX_W, photoId, slidePhoto, slidesSet, stayOrFirst, stepFrom, SWIPE_MIN_PX, swipeStep, takeDay, thumbPage,
  THUMBS_PER_PAGE, whoLines, whoWords, withPhoto, withYearDay, YEAR_RAIL_SLOTS, yearRail, type MemorySet,
} from '../client/src/wall/memories/model.ts';
import type { PatNow } from '../client/src/wall/pat/Pat.tsx';
import { wallMayReload } from '../client/src/wall/reload-rule.ts';
import type { TimersNow } from '../client/src/wall/timers/Timers.tsx';
import { createWallAutoView, WALL_IDLE_MS, WALL_ZONE_POLL_MS } from '../client/src/wall/views/auto-view.ts';
import { WallViewHost } from '../client/src/wall/views/WallViewHost.tsx';
import { installTinyDom } from './fixtures/tiny-dom.ts';

const ROOT = resolve(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const id = (n: number) => `0a0b0c0d-1e1f-4a2b-8c3d-${n.toString(16).padStart(12, '0')}`;
/** The wall's photo address as the server emits it: the server segment first (`primary` for the `.env` one). */
const src = (n: number, size: 'preview' | 'thumb' = 'preview', server = 'primary') => `/api/panel/m/pensieve/asset/${server}/${id(n)}/${size}`;
/** The older address, with no server segment, which still means `primary` (open walls from before). */
const oldSrc = (n: number, size: 'preview' | 'thumb' = 'preview') => `/api/panel/m/pensieve/asset/${id(n)}/${size}`;
const ago = (year: number) => `${2026 - year} years ago`;

const SLIDES: PensieveSlide[] = [
  { year: 2020, ago: ago(2020), people: ['Mama', 'Cora'], place: 'Fernhill', src: src(1) },
  { year: 2018, ago: ago(2018), people: [], place: null, src: src(4) },
  { year: 2020, ago: ago(2020), people: ['Cora'], place: null, src: src(2) },
];
const BLOCK: PensievePanelBlock = { status: 'ok', asOf: '2026-11-22T12:00:00Z', slides: SLIDES };

/** A day read: each year's photo numbers, and how many photos that year's day really has when it is more. */
function day(years: [year: number, photos: number[], count?: number][]): PensieveWallDay {
  return {
    status: 'ok', asOf: '2026-11-22T12:00:00Z', date: '2026-11-22',
    years: years.map(([year, photos, count]) => ({
      year, ago: ago(year), photos: count ?? photos.length,
      items: photos.map((n) => ({ id: id(n), server: 'primary', people: n % 2 ? ['Mama', 'Cora'] : [], place: n % 3 ? 'Fernhill' : null, src: src(n), thumb: src(n, 'thumb') })),
    })),
  };
}
const DAY = day([[2020, [1, 2, 3]], [2018, [4]], [2012, [5, 6]]]);

const noop = () => {};
function view(set: MemorySet, currentId: string | null, more: Partial<WallMemoriesViewProps> = {}): string {
  return renderToStaticMarkup(createElement(WallMemoriesView, {
    set, currentId, sizes: new Map(), failed: new Set<string>(), onClose: noop, onShow: noop, onSize: noop, onFailed: noop, ...more,
  }));
}
const count = (html: string, needle: string | RegExp) => html.split(needle).length - 1;

describe('F1 · opening (ISC-1 to ISC-4)', () => {
  test('opens from the home card: the card is one control around its photo, and the viewer\'s first frame is that photo, drawn from the slides with no read', () => {
    const card = renderToStaticMarkup(createElement(PhotoCard, { block: BLOCK, index: 0, onOpen: noop }));
    expect(card).toMatch(/<button type="button" class="wall-photo-open" data-photo-open=""[^>]*>.*<img[^>]* src="\/api\/panel\/m\/pensieve\/asset\/primary\/[0-9a-f-]+\/preview"[^>]*>.*<\/button>/s);
    expect(card).toContain(`src="${SLIDES[0]!.src}"`);
    expect(card).toContain('Open the photos from this day.');
    // The card says it opens, in a word on the photo, as THE DAY's photo does; the old card with no handler says nothing.
    expect(card).toMatch(/<span class="wall-photo-word">Open<\/span><\/button>/);
    expect(renderToStaticMarkup(createElement(PhotoCard, { block: BLOCK, index: 0 }))).not.toContain('wall-photo-word');
    expect(source('client/src/wall/home/PhotoCard.tsx')).toContain('onClick={() => onOpen(view.src)}');
    // Without a handler the card is the old card, with no control.
    expect(renderToStaticMarkup(createElement(PhotoCard, { block: BLOCK, index: 0 }))).not.toContain('<button');

    let asked = 0;
    const first = renderToStaticMarkup(createElement(WallMemories, { opened: SLIDES[0]!, slides: SLIDES, onClose: noop, load: () => { asked++; return new Promise<PensieveWallDay>(() => {}); } }));
    expect(first).toContain('data-wall-memories="slides"');
    expect(first).toMatch(new RegExp(`<figure class="wall-mem-frame" data-mem-photo="${id(1)}"[^>]*><img src="${SLIDES[0]!.src}"`));
    expect(asked, 'the first frame waits on no read').toBe(0);
    // Whichever slide was tapped is the one that opens.
    const third = renderToStaticMarkup(createElement(WallMemories, { opened: SLIDES[2]!, slides: SLIDES, onClose: noop, load: () => new Promise<PensieveWallDay>(() => {}) }));
    expect(third).toContain(`<figure class="wall-mem-frame" data-mem-photo="${id(2)}"`);
  });

  test('opens from the day: THE DAY\'s photo is a control with the word Open on it, on the photo showing, once that photo has loaded', () => {
    const shown = new Set([SLIDES[1]!.src]);
    const pane = renderToStaticMarkup(createElement(PensieveWallPane, { block: BLOCK, index: 1, onOpen: noop, loaded: shown }));
    // The photo's own frame is the button: the pictures are inside it, with the word, and the pane gains no row.
    expect(pane).toMatch(new RegExp(`<button type="button" class="pv-one pv-open" data-pensieve-open=""[^>]*>.*<img class="on" src="${SLIDES[1]!.src}"[^>]*>.*<span class="pv-open-word">Open</span></button>`, 's'));
    expect(pane).not.toMatch(/<button[^>]*\sdisabled/);
    expect(pane).toContain('On this day, 2018');
    expect(pane).not.toContain('<div class="pv-one">');
    const plain = renderToStaticMarkup(createElement(PensieveWallPane, { block: BLOCK, index: 1, loaded: shown }));
    expect(plain).not.toContain('<button');
    expect(plain).toContain('<div class="pv-one">');
    // A pane with no photo to show is words only, never a control.
    expect(renderToStaticMarkup(createElement(PensieveWallSection, { block: { ...BLOCK, slides: [] }, index: 0, onOpen: noop }))).not.toContain('<button');
    // Open is offered exactly when a tap would open something (the home card's rule, ISC-4 on this pane): until the
    // photo showing has loaded, and after it would not load, the control is switched off and says no Open.
    for (const loaded of [new Set<string>(), new Set([SLIDES[0]!.src, SLIDES[2]!.src])]) {
      const waiting = renderToStaticMarkup(createElement(PensieveWallPane, { block: BLOCK, index: 1, onOpen: noop, loaded }));
      expect(waiting).toMatch(/<button type="button" class="pv-one pv-open" data-pensieve-open="" disabled=""/);
      expect(waiting).not.toContain('pv-open-word');
      // The frame is the same element either way, so the pictures in it are never taken down in the middle of a turn.
      expect(waiting).not.toContain('<div class="pv-one">');
      expect(count(waiting, '<img')).toBe(SLIDES.length);
    }
    // The pane the wall mounts starts with nothing loaded, so it starts switched off.
    expect(renderToStaticMarkup(createElement(PensieveWallSection, { block: BLOCK, index: 1, onOpen: noop }))).toMatch(/data-pensieve-open="" disabled=""/);
    // A tap opens the photo the pane is showing, its own current slide; each picture tells of its own load and failure.
    const opened: string[] = [];
    const told: string[] = [];
    const tree = PensieveWallPane({ block: BLOCK, index: 1, onOpen: (src) => opened.push(src), loaded: shown, onFailed: (src) => told.push(`failed ${src}`), onLoaded: (src) => told.push(`loaded ${src}`) });
    const drawn: { type: unknown; props: Record<string, any> }[] = [];
    (function walk(node: unknown): void {
      if (Array.isArray(node)) { for (const one of node) walk(one); return; }
      if (!node || typeof node !== 'object' || !('props' in node)) return;
      const el = node as { type: unknown; props: Record<string, any> };
      drawn.push(el);
      walk(el.props.children);
    })(tree);
    drawn.find((el) => el.type === 'button')!.props.onClick();
    expect(opened).toEqual([SLIDES[1]!.src]);
    const pictures = drawn.filter((el) => el.type === 'img');
    expect(pictures.map((picture) => picture.props.src)).toEqual(SLIDES.map((slide) => slide.src));
    pictures[2]!.props.onError();
    pictures[0]!.props.onLoad();
    expect(told).toEqual([`failed ${SLIDES[2]!.src}`, `loaded ${SLIDES[0]!.src}`]);
    expect(source('client/src/screens/PensieveWall.tsx')).toContain('return <PensieveWallPane {...props} loaded={loaded} onFailed={onFailed} onLoaded={onLoaded} />;');
  });

  test('every wall photo opens: each wall file that draws a picture draws it inside an open control or inside the viewer, and the shell hands both places the opener', () => {
    const walk = (dir: string): string[] => readdirSync(join(ROOT, dir)).flatMap((name) => {
      const path = join(dir, name);
      return statSync(join(ROOT, path)).isDirectory() ? walk(path) : [path];
    });
    const files = [...walk('client/src/wall'), 'client/src/screens/PensieveWall.tsx'].filter((file) => file.endsWith('.tsx'));
    expect(files.length, 'the wall source corpus is not empty').toBeGreaterThan(15);
    const drawing = files.filter((file) => /<img\b/.test(source(file))).map((file) => relative('client/src', file)).sort();
    // Every wall file that draws a picture is named here with what it draws. A Pensieve memory must be a
    // door into the viewer (Alex, 2026-11-22: "Anytime we see the photo memory things, I want to be able to
    // jump into it"); a picture that is not a memory says so. A new file with an <img> fails this until it
    // is added with its reason.
    // Two conditions from this guard's owner (2026-11-22): the front page's lead photograph is a memory, so
    // the file that draws it goes in MEMORIES with its own open control wired to onMemories; and if
    // PersonMark ever draws a face cut from a Pensieve photo of the day, it moves to MEMORIES.
    const MEMORIES = ['screens/PensieveWall.tsx', 'wall/front/LeadPhoto.tsx', 'wall/home/PhotoCard.tsx', 'wall/memories/Memories.tsx'];
    const NOT_MEMORIES: Record<string, string> = {
      'wall/people/PersonMark.tsx': 'a family member\'s face, a crop a parent picked, served by the faces read; never a Pensieve memory',
      'wall/kit/KitPicture.tsx': 'painted pictures the Burrow serves from /wall/kit/; no photo at all',
      'wall/views/WallHouse.tsx': 'a house camera\'s still from the Map\'s snapshot read (the card PanelMapView drew before the new Map); never a Pensieve memory',
      'wall/front/Masthead.tsx': 'the front page\'s title, the kit\'s painted masthead; no photo at all',
      'wall/map/WallMapFloor.tsx': 'the Map floor\'s own drawing, /map/ink-f1.webp and ink-f2.webp, the house plan traced into flat ink (wall-map run ISA ISC-17); no photo at all',
    };
    expect(drawing).toEqual([...MEMORIES, ...Object.keys(NOT_MEMORIES)].sort());
    // A file that is not a memory never draws one: it holds no Pensieve photo address and does not import the viewer's model.
    for (const file of Object.keys(NOT_MEMORIES)) {
      expect(source(`client/src/${file}`), file).not.toMatch(/pensieve\/asset|memories\/model|PensieveSlide/);
    }
    expect(source('client/src/wall/home/PhotoCard.tsx')).toContain('data-photo-open=""');
    expect(source('client/src/wall/front/LeadPhoto.tsx')).toContain('data-photo-open=""');
    expect(source('client/src/screens/PensieveWall.tsx')).toContain('data-pensieve-open=""');
    expect(source('client/src/wall/home/HomeBoard.tsx')).toContain('<PhotoCard block={blocks?.pensieve} index={turn} onOpen={onMemories} />');
    expect(source('client/src/wall/views/WallDay.tsx')).toContain('<PensieveWallSection block={blocks.pensieve} index={turn} now={now} onOpen={onMemories} />');
    expect(source('client/src/wall/views/WallDayDoor.tsx')).toContain('<WallDay panel={panel} onMemories={onMemories} />');
    expect(source('client/src/wall/views/WallViewHost.tsx')).toContain('<WallDayDoor panel={panel} onHome={onHome} onMemories={onMemories} />');
    const shell = source('client/src/wall/WallPage.tsx');
    expect(count(shell, 'onMemories={openMemories}')).toBe(2);
  });

  test('fallback opens nothing: a card with no photo is words, never a control', () => {
    for (const block of [null, { ...BLOCK, slides: [] }, { ...BLOCK, status: 'not_connected' as const, slides: [] }]) {
      const html = renderToStaticMarkup(createElement(PhotoCard, { block, index: 0, onOpen: noop }));
      expect(html).toContain('data-photo-fallback');
      expect(html).not.toContain('<button');
    }
  });
});

describe('F2 · going through the photos (ISC-5 to ISC-10, ISC-32, ISC-35)', () => {
  test('label: the photo whole, its year and how long ago, who and where when the Pensieve knows', () => {
    const html = view(daySet(DAY), id(1), { sizes: new Map([[id(1), { w: 3000, h: 4000 }]]) });
    expect(html).toContain('role="dialog" aria-modal="true"');
    expect(html).toContain('<p class="wall-mem-yr">2020</p>');
    expect(html).toContain(`<p class="wall-mem-ago">${ago(2020)}</p>`);
    expect(html).toMatch(/<p class="wall-mem-who" data-mem-who="" style="-webkit-line-clamp:4">Mama and Cora<\/p>/);
    expect(html).toContain('<span>Fernhill</span>');
    // Whole, never cropped: drawn at its own shape inside its room, and no rule crops it.
    expect(html).toMatch(new RegExp(`<img src="${src(1)}" alt="Mama and Cora, 2020" width="645" height="860"`));
    for (const [w, h] of [[3000, 4000], [4000, 3000], [1440, 2561], [480, 640], [4000, 1000], [1, 1]] as const) {
      const box = fitPhoto(w, h);
      expect(box.width).toBeLessThanOrEqual(PHOTO_MAX_W);
      expect(box.height).toBeLessThanOrEqual(PHOTO_MAX_H);
      expect(box.width === PHOTO_MAX_W || box.height === PHOTO_MAX_H, `${w}x${h} fills its room one way`).toBe(true);
      expect(Math.abs(box.width / box.height - w / h)).toBeLessThan(0.02 * (w / h));
    }
    const css = source('client/src/wall/wall-memories.css');
    expect(css).not.toMatch(/\.wall-mem-frame[^{]*\{[^}]*object-fit/);
    // Until a photo's own shape is known its frame is not painted, so it is never drawn stretched.
    expect(view(daySet(DAY), id(1))).toContain('data-mem-ready="false"');
    expect(css).toContain('.wall-mem-frame[data-mem-ready="false"] { visibility: hidden; }');
  });

  test('who and when: nobody named means no who-line, never "The Reeds"; the bar shows the stored set\'s own date', () => {
    const html = view(daySet(DAY), id(4));
    expect(html).toContain('<p class="wall-mem-yr">2018</p>');
    expect(html).not.toContain('data-mem-who');
    expect(html).not.toContain('The Reeds');
    expect(html).toContain('alt="A photo from 2018"');
    expect(html).toContain('<p>November 22 · from the Pensieve</p>');
    // The set's date, not the clock's: a set left from yesterday says yesterday.
    expect(view(daySet({ ...DAY, date: '2026-11-21' }), id(1))).toContain('<p>November 21 · from the Pensieve</p>');
    expect(view(slidesSet(SLIDES), id(1))).toContain('<p>from the Pensieve</p>');
    expect(dayWords('2026-01-05')).toBe('January 5');
    for (const bad of [null, '', '2026-13-01', 'November 22', '2026-11-22T10:00']) expect(dayWords(bad)).toBeNull();
    expect(whoWords([])).toBe('');
    expect(whoWords(['Cora'])).toBe('Cora');
    expect(whoWords(['Mama', 'Cora', 'Cora'])).toBe('Mama and Cora');
    expect(whoWords(['Papa', 'Mama', 'Cora', 'Alma'])).toBe('Papa, Mama, Cora and Alma');
    expect(whoWords(['Papa', 'Mama', 'Cora', 'Alma', 'Esme', 'Fern'])).toBe('Papa, Mama, Cora and 3 more');
    // With room in the card the names are read in full: six on three lines, eight people on four.
    const eight = ['Papa', 'Mama', 'Cora', 'Alma', 'Esme', 'Fern', 'Beatrix', 'Delia'];
    expect(whoWords(eight.slice(0, 6), 3)).toBe('Papa, Mama, Cora, Alma, Esme and Fern');
    expect(whoWords(eight, 3)).toBe('Papa, Mama, Cora, Alma, Esme and 3 more');
    expect(whoWords(eight, 4)).toBe('Papa, Mama, Cora, Alma, Esme, Fern, Beatrix and Delia');
    expect(whoWords([...eight, 'Gwen'], 4)).toBe('Papa, Mama, Cora, Alma, Esme, Fern, Beatrix and 2 more');
    // How many lines the card has for them: four with one row of thumbnails, two when the card is full.
    expect(whoLines({ thumbs: 3, pager: false, more: false, place: true })).toBe(4);
    expect(whoLines({ thumbs: 9, pager: false, more: false, place: true })).toBe(4);
    expect(whoLines({ thumbs: 9, pager: true, more: false, place: true })).toBe(3);
    expect(whoLines({ thumbs: 9, pager: true, more: true, place: true })).toBe(2);
    expect(whoLines({ thumbs: 9, pager: true, more: true, place: false })).toBe(3);
    // The card draws what the rule says: eight people in full beside one row of thumbnails, cut to a count when full.
    const family = day([[2020, [1, 2, 3]]]);
    family.years[0]!.items[0]!.people = eight;
    expect(view(daySet(family), id(1))).toContain('style="-webkit-line-clamp:4">Papa, Mama, Cora, Alma, Esme, Fern, Beatrix and Delia</p>');
    const full = day([[2020, Array.from({ length: 12 }, (_, at) => at + 1), 14]]);
    full.years[0]!.items[0]!.people = eight;
    full.years[0]!.items[0]!.place = 'Fernhill';
    expect(view(daySet(full), id(1))).toContain('style="-webkit-line-clamp:2">Papa, Mama, Cora and 5 more</p>');
  });

  test('moves: next and previous walk the years newest first and wrap at both ends; a sideways swipe is one step', () => {
    const set = daySet(DAY);
    expect(allPhotos(set).map((photo) => photo.id)).toEqual([1, 2, 3, 4, 5, 6].map(id));
    const walk = (from: number, delta: number) => stepFrom(set, id(from), delta)!.id;
    expect(walk(1, 1)).toBe(id(2));
    expect(walk(3, 1)).toBe(id(4));
    expect(walk(4, 1)).toBe(id(5));
    expect(walk(6, 1)).toBe(id(1));
    expect(walk(1, -1)).toBe(id(6));
    expect(walk(5, -1)).toBe(id(4));
    expect(stepFrom(set, 'gone', 1)!.id).toBe(id(1));
    expect(stepFrom({ source: 'day', date: null, years: [] }, null, 1)).toBeNull();
    // The buttons are there with words for a screen reader, and only when there is somewhere to go.
    const html = view(set, id(1));
    expect(html).toContain('data-mem-step="before" aria-label="The photo before"');
    expect(html).toContain('data-mem-step="after" aria-label="The next photo"');
    expect(view(daySet(day([[2020, [1]]])), id(1))).not.toContain('data-mem-step');
    // A swipe: far enough, and clearly sideways. Left is the next photo.
    expect(SWIPE_MIN_PX).toBe(60);
    expect(swipeStep(-200, 10)).toBe(1);
    expect(swipeStep(200, -10)).toBe(-1);
    expect(swipeStep(-59, 0)).toBe(0);
    expect(swipeStep(-100, 90)).toBe(0);
    expect(swipeStep(0, 300)).toBe(0);
    const component = source('client/src/wall/memories/Memories.tsx');
    for (const key of ['ArrowRight', 'ArrowLeft', 'Escape']) expect(component).toContain(`'${key}'`);
  });

  test('year rail: every year once, newest first, the one showing told by aria-current and its plate; past eight the rail steps', () => {
    const html = view(daySet(DAY), id(4));
    expect([...html.matchAll(/data-mem-year="(\d+)"/g)].map((m) => Number(m[1]))).toEqual([2020, 2018, 2012]);
    expect(html).toMatch(/<button type="button" class="wall-mem-year is-on" data-mem-year="2018" aria-current="true">/);
    expect(count(html, 'aria-current="true"')).toBe(2); // the year, and its thumbnail
    expect(html).toContain('<b>2020</b><span>3 photos</span>');
    expect(html).toContain('<b>2018</b><span>1 photo</span>');
    expect(html).not.toContain('data-mem-years=');

    const twenty = Array.from({ length: 20 }, (_, at) => 2025 - at);
    expect(YEAR_RAIL_SLOTS).toBe(8);
    expect(yearRail([2020, 2018], 2018)).toEqual({ shown: [2020, 2018], newer: null, older: null });
    expect(yearRail(twenty.slice(0, 8), 2020)).toEqual({ shown: twenty.slice(0, 8), newer: null, older: null });
    expect(yearRail(twenty, 2025)).toEqual({ shown: twenty.slice(0, 7), newer: null, older: { year: 2016, count: 13 } });
    expect(yearRail(twenty, 2019)).toEqual({ shown: twenty.slice(0, 7), newer: null, older: { year: 2016, count: 13 } });
    expect(yearRail(twenty, 2015)).toEqual({ shown: [2017, 2016, 2015, 2014, 2013, 2012], newer: { year: 2018, count: 8 }, older: { year: 2009, count: 6 } });
    expect(yearRail(twenty, 2006)).toEqual({ shown: twenty.slice(13), newer: { year: 2016, count: 13 }, older: null });
    // Any year in a 20-year set is reachable on the rail in at most two Earlier/Later taps (ISC-7), without skipping any year.
    for (const start of [2025, 2006]) {
      const seenYears = new Set<number>();
      let cur: number | null = start;
      let taps = 0;
      while (cur !== null && taps < 4) {
        const r = yearRail(twenty, cur);
        for (const y of r.shown) seenYears.add(y);
        cur = start === 2025 ? (r.older?.year ?? null) : (r.newer?.year ?? null);
        if (cur !== null) taps += 1;
      }
      expect(taps).toBe(2);
      expect([...seenYears].sort((a, b) => b - a)).toEqual(twenty);
    }
    // Whatever year shows, it is on the rail, the rail never passes its slots, and every year is reachable by steps.
    for (const current of twenty) {
      const rail = yearRail(twenty, current);
      expect(rail.shown).toContain(current);
      expect(rail.shown.length + (rail.newer ? 1 : 0) + (rail.older ? 1 : 0)).toBeLessThanOrEqual(YEAR_RAIL_SLOTS);
      expect((rail.newer?.count ?? 0) + rail.shown.length + (rail.older?.count ?? 0)).toBe(twenty.length);
    }
    const many = view(daySet(day(twenty.map((year, at) => [year, [at + 1]]))), id(10));
    expect(count(many, '<button type="button" class="wall-mem-year')).toBe(8);
    // The tenth of twenty years shows: seven newer and seven older are off the rail, each a full rail page away.
    expect(many).toContain('data-mem-years="newer"><b>Later</b><span>7 more years</span>');
    expect(many).toContain('data-mem-years="older"><b>Earlier</b><span>7 more years</span>');
  });

  test('thumbnails: the year\'s photos, one tap each, the one showing told by a mark as well as its ring', () => {
    const html = view(daySet(DAY), id(2));
    expect([...html.matchAll(/data-mem-thumb="([0-9a-f-]+)"/g)].map((m) => m[1])).toEqual([1, 2, 3].map(id));
    expect(html).toMatch(new RegExp(`<button type="button" class="wall-mem-thumb is-on" data-mem-thumb="${id(2)}" aria-label="Photo 2 of 3" aria-current="true"><img src="${src(2, 'thumb')}"[^>]*><svg class="wall-mem-mark"`));
    expect(count(html, 'wall-mem-mark')).toBe(1);
    expect(html).toContain('<b>This day in 2020</b><span>photo 2 of 3</span>');
    expect(html).not.toContain('wall-mem-pages');
  });

  test('thumbnail pages: nine at a time, the page holding the photo showing, with before and after', () => {
    const twelve = Array.from({ length: 12 }, (_, at) => at + 1);
    const set = daySet(day([[2020, twelve]]));
    expect(THUMBS_PER_PAGE).toBe(9);
    expect(thumbPage(allPhotos(set), id(1))).toMatchObject({ page: 0, pages: 2 });
    expect(thumbPage(allPhotos(set), id(9)).shown.map((photo) => photo.id)).toEqual(twelve.slice(0, 9).map(id));
    expect(thumbPage(allPhotos(set), id(10))).toMatchObject({ page: 1, pages: 2 });
    expect(thumbPage(allPhotos(set), id(12)).shown.map((photo) => photo.id)).toEqual([10, 11, 12].map(id));
    expect(thumbPage(allPhotos(set), 'gone')).toMatchObject({ page: 0 });
    expect(thumbPage([], null)).toEqual({ page: 0, pages: 1, shown: [] });
    const first = view(set, id(3));
    expect(count(first, 'data-mem-thumb=')).toBe(9);
    expect(first).toContain('<span>1 to 9 of 12</span>');
    expect(first).toMatch(/data-mem-page="before"[^>]*disabled=""/);
    expect(first).not.toMatch(/data-mem-page="after"[^>]*disabled=""/);
    const second = view(set, id(11));
    expect([...second.matchAll(/data-mem-thumb="([0-9a-f-]+)"/g)].map((m) => m[1])).toEqual([10, 11, 12].map(id));
    expect(second).toContain('<span>10 to 12 of 12</span>');
    expect(second).toMatch(/data-mem-page="after"[^>]*disabled=""/);
    expect(second).toContain('<span>photo 11 of 12</span>');
  });

  test('more than the wall holds: a year with more photos than are loaded says how many, and twelve is never called the day', () => {
    const twelve = Array.from({ length: 12 }, (_, at) => at + 1);
    const html = view(daySet(day([[2020, twelve, 14], [2018, [20]]])), id(1));
    expect(html).toContain('<p class="wall-mem-more" data-mem-more="2">2 more photos from this day are on the Pensieve page.</p>');
    expect(view(daySet(day([[2020, [1, 2], 3]])), id(1))).toContain('1 more photo from this day is on the Pensieve page.');
    expect(view(daySet(day([[2020, twelve, 14], [2018, [20]]])), id(20))).not.toContain('wall-mem-more');
    expect(view(daySet(DAY), id(1))).not.toContain('wall-mem-more');
  });
});

describe('the set the viewer holds (ISC-9, ISC-17)', () => {
  test('every stored photo: the day read replaces the slides whenever it holds a photo, takes nothing from outside itself, and draws only the wall\'s own addresses', () => {
    const slides = slidesSet(SLIDES);
    expect(slides.source).toBe('slides');
    expect(slides.years.map((year) => [year.year, year.items.map((photo) => photo.id)])).toEqual([[2020, [id(1), id(2)]], [2018, [id(4)]]]);
    const taken = takeDay(slides, DAY);
    expect(taken.source).toBe('day');
    expect(allPhotos(taken).map((photo) => photo.id)).toEqual([1, 2, 3, 4, 5, 6].map(id));
    expect(allPhotos(taken).length).toBeGreaterThan(allPhotos(slides).length);
    // The set the viewer opens on always holds the tapped photo, first in its year, even when the wall's slides lack it.
    const gone: PensieveSlide = { year: 2018, ago: ago(2018), people: ['Alma'], place: null, src: src(40) };
    const opened = withPhoto(slides, slidePhoto(gone));
    expect(opened.years.find((year) => year.year === 2018)!.items.map((photo) => photo.id)).toEqual([id(40), id(4)]);
    expect(opened.years.find((year) => year.year === 2018)!.photos).toBe(2);
    expect(withPhoto(taken, slidePhoto(SLIDES[0]!))).toBe(taken);
    // The day read lacks the tapped photo: the stored set changed since the wall last read its slides (a new day
    // at midnight, or a sync on the same day). The viewer takes the day's set whole, so every photo of the valid
    // read is there, and puts nothing from outside it among them, so two sets are never mixed.
    const after = takeDay(opened, DAY);
    expect(after.source).toBe('day');
    expect(after.date).toBe(DAY.date);
    expect(allPhotos(after).map((photo) => photo.id)).toEqual([1, 2, 3, 4, 5, 6].map(id));
    expect(allPhotos(after).map((photo) => photo.id)).not.toContain(id(40));
    // The photo that was showing is gone from the set: the viewer shows the set's first photo, and walks on from it.
    expect(view(after, id(40))).toContain(`data-mem-photo="${id(1)}"`);
    expect(stayOrFirst(after, id(40))).toBe(id(1));
    expect(stayOrFirst(after, id(3))).toBe(id(3));
    expect(stayOrFirst(after, null)).toBe(id(1));
    expect(stayOrFirst(daySet({ ...DAY, years: [] }), id(40)), 'a read with nothing to draw moves nothing').toBe(id(40));
    const container = source('client/src/wall/memories/Memories.tsx');
    expect(container).toContain('setSet((showing) => takeDay(showing, day));');
    expect(container).toContain('setCurrentId((id) => stayOrFirst(daySet(day), id));');
    // An address that is not the wall's own route for that photo's own id is never drawn.
    const foreign = day([[2020, [1, 2]]]);
    foreign.years[0]!.items[0]!.src = 'https://example.com/a.jpg';
    foreign.years[0]!.items[1]!.thumb = src(9, 'thumb');
    expect(allPhotos(daySet(foreign))).toEqual([]);
    expect(photoId(src(7))).toBe(id(7));
    expect(photoId(src(7, 'thumb'))).toBe(id(7));
    // The older address with no server segment still means primary's photo.
    expect(photoId(oldSrc(7))).toBe(id(7));
    expect(photoId(oldSrc(7, 'thumb'))).toBe(id(7));
    // Another server's photo is keyed with its server, so it never stands for primary's.
    expect(photoId(src(7, 'preview', 's2'))).toBe(`s2:${id(7)}`);
    for (const bad of [null, '', 'https://example.com/x', '/api/m/pensieve/asset/' + id(7) + '/preview', '/api/panel/m/pensieve/asset/x/preview', `/api/panel/m/pensieve/asset/${id(7)}/video`, `//evil.example/api/panel/m/pensieve/asset/${id(7)}/preview`,
      `/api/panel/m/pensieve/asset/bogus/${id(7)}/preview`, `/api/panel/m/pensieve/asset/s/${id(7)}/preview`, `/api/panel/m/pensieve/asset/s2/x/${id(7)}/preview`]) {
      expect(photoId(bad), String(bad)).toBeNull();
    }
    expect(slidePhoto({ ...SLIDES[0]!, src: 'https://example.com/a.jpg' })).toBeNull();
  });

  test('every photo carries its server: the new addresses, the older ones, and two servers\' photos with one id kept apart', () => {
    // The day read as the server sends it now: `/asset/primary/<id>/…` and `server` on each item.
    const now = daySet(DAY);
    expect(allPhotos(now).map((photo) => photo.id)).toEqual([1, 2, 3, 4, 5, 6].map(id));
    expect(allPhotos(now).every((photo) => photo.server === 'primary')).toBe(true);
    // An open wall from before: slides with the older address still open on primary's photos.
    const before = slidesSet(SLIDES.map((slide, at) => ({ ...slide, src: oldSrc([1, 4, 2][at]!) })));
    expect(allPhotos(before).map((photo) => [photo.id, photo.server])).toEqual([[id(1), 'primary'], [id(2), 'primary'], [id(4), 'primary']]);
    // The same id on two servers is two photos, each with its own server's addresses.
    const twin: PensieveWallDay = {
      ...DAY,
      years: [{ year: 2020, ago: ago(2020), photos: 2, items: [
        { id: id(1), server: 'primary', people: [], place: null, src: src(1), thumb: src(1, 'thumb') },
        { id: id(1), server: 's2', people: [], place: null, src: src(1, 'preview', 's2'), thumb: src(1, 'thumb', 's2') },
      ] }],
    };
    const both = allPhotos(daySet(twin));
    expect(both.map((photo) => [photo.id, photo.server, photo.src])).toEqual([
      [id(1), 'primary', src(1)],
      [`s2:${id(1)}`, 's2', src(1, 'preview', 's2')],
    ]);
    expect(stepFrom(daySet(twin), `s2:${id(1)}`, 1)!.id).toBe(id(1));
    // An item whose addresses name another server than its own is never drawn.
    const crossed: PensieveWallDay = { ...twin, years: [{ ...twin.years[0]!, items: [{ ...twin.years[0]!.items[1]!, src: src(1) }] }] };
    expect(allPhotos(daySet(crossed))).toEqual([]);
    // The slide a tap opens is found in the day by its server and id.
    const slide = { ...SLIDES[0]!, src: src(1, 'preview', 's2') };
    expect(withPhoto(daySet(twin), slidePhoto(slide))).toEqual(daySet(twin));
  });

  test('fails: a photo that will not load shows words, a thumbnail its number, and a day read with nothing to draw leaves the slides', () => {
    const set = daySet(DAY);
    const broken = view(set, id(1), { failed: new Set([`photo:${id(1)}`, `thumb:${id(2)}`]) });
    expect(broken).toMatch(/<figure class="wall-mem-frame"[^>]*data-mem-ready="true"><div class="wall-mem-broken" data-mem-fallback="">.*That photo would not open\./s);
    expect(broken).not.toMatch(/<figure class="wall-mem-frame"[^>]*><img/);
    expect(broken).toContain('<span class="wall-mem-thumb-none">2</span>');
    expect(broken).not.toContain(`src="${src(2, 'thumb')}"`);
    // Refused, offline, dormant or empty: the viewer keeps what it shows.
    const slides = withPhoto(slidesSet(SLIDES), slidePhoto(SLIDES[0]!));
    for (const empty of [{ ...DAY, years: [] }, { ...DAY, status: 'offline' as const, years: [] }, day([[2020, []]])]) expect(takeDay(slides, empty)).toBe(slides);
    expect(source('client/src/wall/memories/Memories.tsx')).toContain('.catch(() => { /* the viewer keeps the slides the wall holds */ })');
    // With no photo at all the viewer says so in words and still closes.
    const none = view({ source: 'slides', date: null, years: [] }, null);
    expect(none).toContain('No photos from this day yet.');
    expect(none).toContain('data-mem-close=""');
  });
});

describe('F3 · the wall\'s rules (ISC-14, ISC-15, ISC-16, ISC-19, ISC-33, ISC-34)', () => {
  const IDLE = { active: false, session: null, last: null, can_control: false } as unknown as ZoneModeView;
  const runningAt = (now: number) => ({
    active: true, can_control: false, last: null,
    session: { id: 'zone_1', part: 'morning', minutes: 30, started_at: new Date(now).toISOString(), ends_at: new Date(now + 30 * 60_000).toISOString(), now: new Date(now).toISOString(), girls: [], house: {} },
  } as unknown as ZoneModeView);
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  function harness(zone: () => ZoneModeView) {
    let now = 1_700_000_000_000;
    let seq = 0;
    const timers = new Map<number, { at: number; run: () => void }>();
    const advance = async (ms: number) => {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
        await flush();
      }
      now = end;
      await flush();
    };
    const went: WallView[] = [];
    let shown: WallView = 'home';
    const auto = createWallAutoView({
      now: () => now,
      schedule: (run, ms) => { timers.set(++seq, { at: now + ms, run }); return seq; },
      cancel: (timer) => { timers.delete(timer); },
      loadZone: async () => zone(),
      go: (next) => { went.push(next); shown = next; auto.update({ view: shown, patActive: false }); },
    });
    const at = (next: WallView, patActive = false) => { shown = next; auto.update({ view: shown, patActive }); };
    return { advance, went, auto, at, shown: () => shown, now: () => now };
  }

  test('idle return: the viewer left untouched for 90 seconds goes home, a touch starts the count again, Pat holds it, and Zone Mode takes the wall from it', async () => {
    const h = harness(() => IDLE);
    await flush();
    h.at('memories');
    await h.advance(WALL_IDLE_MS - 1_000);
    expect(h.went).toEqual([]);
    h.auto.touch();
    await h.advance(WALL_IDLE_MS - 1_000);
    expect(h.went, 'a touch started the count again').toEqual([]);
    await h.advance(1_000);
    expect(h.went).toEqual(['home']);
    // Pat active holds the count; when she is done it starts from zero.
    h.at('memories', true);
    await h.advance(3 * WALL_IDLE_MS);
    expect(h.went).toEqual(['home']);
    h.at('memories', false);
    await h.advance(WALL_IDLE_MS);
    expect(h.went).toEqual(['home', 'home']);
    h.auto.stop();

    let zone = IDLE;
    const z = harness(() => zone);
    await flush();
    z.at('memories');
    zone = runningAt(z.now());
    await z.advance(2 * WALL_ZONE_POLL_MS);
    expect(z.shown()).toBe('family');
    z.auto.stop();
    // And the shell closes the viewer on every change of view, the idle return and Zone Mode included.
    const shell = source('client/src/wall/WallPage.tsx');
    expect(shell).toMatch(/const setView = useCallback\(\(next: WallView[^)]*\) => \{[\s\S]*?setMemories\(null\);[\s\S]*?setViewState\(next\);/);
    expect(shell).toContain('useWallAutoView({ view: shown, setView, patActive: pat.active });');
  });

  test('never reloads: the reload rule answers no while the viewer shows, on the home board as on a door', () => {
    const quietPat = { active: false, phase: 'idle', owesMic: false } as unknown as PatNow;
    const quietTimers: TimersNow = { holdsReload: false };
    expect(wallMayReload('home', quietPat, quietTimers), 'the rule does allow a reload on a quiet home board').toBe(true);
    expect(wallMayReload('memories', quietPat, quietTimers)).toBe(false);
    const shell = source('client/src/wall/WallPage.tsx');
    // What the rule reads is set as the viewer opens and closes, before the next render.
    expect(shell).toMatch(/const openMemories = useCallback\(\(src: string\) => \{[\s\S]*?viewNow\.current = 'memories';[\s\S]*?setMemories\(\{ opened, slides \}\);/);
    expect(shell).toMatch(/const closeMemories = useCallback\(\(\) => \{\s*viewNow\.current = baseNow\.current;\s*setMemories\(null\);/);
    expect(shell).toContain('wallMayReload(viewNow.current, patNow(), timersNow(), hold.held())');
  });

  test('close returns: the view beneath stays mounted, inert and unpainted, so closing shows it as it was', () => {
    const shell = source('client/src/wall/WallPage.tsx');
    expect(count(shell, 'under={memories !== null}')).toBe(2);
    expect(shell).toContain('{memories && <WallMemories opened={memories.opened} slides={memories.slides} onClose={closeMemories} />}');
    // The viewer is a sibling of the view, never in its place: the view is still rendered while it is open.
    expect(shell.indexOf('<WallViewHost')).toBeLessThan(shell.indexOf('{memories && <WallMemories'));
    expect(shell.indexOf('{memories && <WallMemories')).toBeLessThan(shell.indexOf('<PatLayer />'));
    // It closes itself too, so Pat's and the timers' layers stay siblings on the stage, drawn after it.
    expect(shell.slice(shell.indexOf('{memories && <WallMemories'), shell.indexOf('<PatLayer />'))).toMatch(/\/>\}\s*$/);
    const door = (under: boolean) => renderToStaticMarkup(createElement(WallViewHost, { view: 'house', panel: null, reload: async () => {}, onHome: noop, focusPerson: null, under }));
    expect(door(true)).toMatch(/<div class="wall-view wall-view-house"[^>]* inert=""/);
    expect(door(false)).not.toContain('inert');
    expect(source('client/src/wall/home/HomeBoard.tsx')).toContain('<div className="wall-home" inert={under}>');
    expect(source('client/src/wall/wall-memories.css')).toContain('.wall-home[inert], .wall-view[inert] { visibility: hidden; }');
  });

  test('mounted: at most three full-size photos and nine thumbnails on the day\'s set, and no timer anywhere in the viewer', () => {
    const forty = Array.from({ length: 40 }, (_, at) => at + 1);
    const set = daySet(day([[2020, forty], [2018, [50, 51]]]));
    // Pictures in the page, by their own tags (the static renderer also writes a preload hint for each, which is not a picture).
    const full = /<img\b[^>]*\/preview"/;
    const small = /<img\b[^>]*\/thumb"/;
    for (const current of [1, 9, 10, 25, 40, 50]) {
      const html = view(set, id(current));
      expect(count(html, full), `full-size photos mounted at ${current}`).toBeLessThanOrEqual(3);
      expect(count(html, small), `thumbnails mounted at ${current}`).toBeLessThanOrEqual(THUMBS_PER_PAGE);
    }
    expect(count(view(set, id(25)), full)).toBe(3);
    expect(count(view(set, id(25)), small)).toBe(THUMBS_PER_PAGE);
    // On the slides alone a year's own slides stand in as its thumbnails: three a year at most on the wall.
    expect(count(view(slidesSet(SLIDES), id(1)), full)).toBeLessThanOrEqual(6);
    // A lone photo fetches nothing ahead.
    expect(count(view(daySet(day([[2020, [1]]])), id(1)), full)).toBe(1);
    for (const file of ['client/src/wall/memories/Memories.tsx', 'client/src/wall/memories/model.ts']) {
      expect(source(file), `${file} sets no timer`).not.toMatch(/\bset(Timeout|Interval)\b|requestAnimationFrame/);
    }
  });

  test('reads only: the viewer makes GETs of the wall\'s own Pensieve routes and nothing else, and touches neither the address nor any store', () => {
    const files = ['client/src/wall/memories/Memories.tsx', 'client/src/wall/memories/model.ts'];
    const text = files.map(source).join('\n');
    expect(text.length, 'the viewer source corpus is not empty').toBeGreaterThan(5_000);
    // Every use of the api client in the viewer (the import's own `api.ts` aside).
    expect([...text.matchAll(/\bapi\.(?!ts['"])(\w+)/g)].map((m) => m[1])).toEqual(['panelPensieveMemories', 'panelPensieveMemoriesYear']);
    expect(source('client/src/api.ts')).toContain('panelPensieveMemoriesYear: (year: number) => call<PensieveWallYearDay>(`/api/panel/m/pensieve/memories/${year}`),');
    expect(source('client/src/api.ts')).toContain("panelPensieveMemories: () => call<PensieveWallDay>('/api/panel/m/pensieve/memories'),");
    for (const banned of [/\bfetch\(/, /XMLHttpRequest/, /\bhistory\./, /\blocation\./, /localStorage|sessionStorage|indexedDB/, /method:\s*['"](POST|PUT|PATCH|DELETE)/, /navigator\.sendBeacon/, /WebSocket/]) {
      expect(text, String(banned)).not.toMatch(banned);
    }
  });

  test('stacking and touch: the layer sits under Pat and the timers\' cards, its photo area takes the touch itself, and its styles use tokens only', () => {
    const css = source('client/src/wall/wall-memories.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const z = (file: string, selector: string) => Number(new RegExp(`${selector.replace(/[.*+?^$()|[\]\\]/g, '\\$&')}\\s*\\{[^}]*?z-index:\\s*(\\d+)`).exec(source(file))?.[1]);
    const layer = Number(/\.wall-memories \{[^}]*?z-index: (\d+)/.exec(css)?.[1]);
    expect(layer).toBe(40);
    expect(z('client/src/wall/wall-pat.css', '.wall-pat')).toBeGreaterThan(layer);
    expect(z('client/src/wall/wall-timers.css', '.wall-timer-pop')).toBeGreaterThan(layer);
    expect(z('client/src/wall/wall-timers.css', '.wall-timer-done')).toBeGreaterThan(layer);
    expect(css).toMatch(/\.wall-mem-view \{[^}]*touch-action: none;/);
    expect(css).toMatch(/\.wall-memories \{[^}]*overflow: clip;/);
    // Tokens only, nothing transitioned or animated, and no state told by colour alone has a rule without a shape.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/);
    expect(css).not.toMatch(/\btransition\b|\banimation\b|@keyframes/);
    expect(css).not.toMatch(/overflow(-[xy])?:\s*(auto|scroll)/);
    expect(css).toMatch(/\.wall-mem-year\.is-on::after \{[^}]*border-left: 18px solid var\(--line\)/);
    expect(css).toContain('.wall-mem-mark {');
  });
});

/**
 * What each control does when it is used. `WallMemoriesView` holds no state
 * and uses no hook, so it is called as a plain function here and its handlers
 * are run from the elements it returns: a control whose handler is missing or
 * points at the wrong photo fails, which markup alone cannot show.
 */
describe('the controls act (ISC-6, ISC-7, ISC-8, ISC-11, ISC-17, ISC-32)', () => {
  type El = { type: unknown; props: Record<string, any> };
  function find(node: unknown, test: (el: El) => boolean, out: El[] = []): El[] {
    if (Array.isArray(node)) { for (const one of node) find(one, test, out); return out; }
    if (!node || typeof node !== 'object' || !('props' in node)) return out;
    const el = node as El;
    if (test(el)) out.push(el);
    find(el.props.children, test, out);
    return out;
  }
  function drawn(set: MemorySet, currentId: string) {
    const calls: string[] = [];
    const el = WallMemoriesView({
      set, currentId, sizes: new Map(), failed: new Set<string>(),
      onClose: () => calls.push('close'),
      onShow: (photo) => calls.push(`show:${photo}`),
      onSize: (photo, w, h) => calls.push(`size:${photo}:${w}x${h}`),
      onFailed: (key) => calls.push(`failed:${key}`),
    });
    const one = (attr: string, value?: unknown) => {
      const found = find(el, (e) => attr in e.props && (value === undefined || e.props[attr] === value));
      expect(found.length, `${attr}=${String(value)}`).toBe(1);
      return found[0]!;
    };
    const img = (address: string) => find(el, (e) => e.type === 'img' && e.props.src === address);
    return { calls, one, img };
  }
  const twelve = Array.from({ length: 12 }, (_, at) => at + 1);

  test('taps: next, before, a year, a thumbnail, the pager and CLOSE each call back with the photo they stand for', () => {
    const { calls, one } = drawn(daySet(day([[2020, twelve, 14], [2018, [20, 21]], [2012, [30]]])), id(3));
    one('data-mem-step', 'after').props.onClick();
    one('data-mem-step', 'before').props.onClick();
    one('data-mem-year', 2018).props.onClick();
    one('data-mem-year', 2012).props.onClick();
    one('data-mem-thumb', id(5)).props.onClick();
    one('data-mem-page', 'after').props.onClick();
    one('data-mem-close').props.onClick();
    expect(calls).toEqual([`show:${id(4)}`, `show:${id(2)}`, `show:${id(20)}`, `show:${id(30)}`, `show:${id(5)}`, `show:${id(10)}`, 'close']);
    // On the second page of thumbnails, "before" goes back to the first photo of the first page.
    const second = drawn(daySet(day([[2020, twelve]])), id(11));
    second.one('data-mem-page', 'before').props.onClick();
    expect(second.calls).toEqual([`show:${id(1)}`]);
    // At the ends, next and before wrap.
    const last = drawn(daySet(DAY), id(6));
    last.one('data-mem-step', 'after').props.onClick();
    const first = drawn(daySet(DAY), id(1));
    first.one('data-mem-step', 'before').props.onClick();
    expect([...last.calls, ...first.calls]).toEqual([`show:${id(1)}`, `show:${id(6)}`]);
  });

  test('taps: the rail\'s steps open a full rail page off the rail', () => {
    const twenty = Array.from({ length: 20 }, (_, at) => 2025 - at);
    const { calls, one } = drawn(daySet(day(twenty.map((year, at) => [year, [at + 1]]))), id(10)); // 2016 shows: 2018 to 2013 on the rail
    one('data-mem-years', 'newer').props.onClick();
    one('data-mem-years', 'older').props.onClick();
    expect(calls).toEqual([`show:${id(4)}`, `show:${id(16)}`]); // 2022, and 2010
  });

  test('fails: a picture that will not load, and one that does, each report themselves by the photo\'s own id', () => {
    const { calls, img } = drawn(daySet(DAY), id(2));
    const frame = img(src(2));
    expect(frame.length).toBe(1);
    frame[0]!.props.onError();
    frame[0]!.props.onLoad({ currentTarget: { naturalWidth: 3000, naturalHeight: 4000 } });
    const thumb = img(src(3, 'thumb'));
    expect(thumb.length).toBe(1);
    thumb[0]!.props.onError();
    // The photos either side are fetched ahead, and report their size so a step draws at once.
    const ahead = [...img(src(1)), ...img(src(3))];
    expect(ahead.map((one) => one.props.className)).toEqual(['wall-mem-ahead', 'wall-mem-ahead']);
    ahead[1]!.props.onLoad({ currentTarget: { naturalWidth: 1600, naturalHeight: 1200 } });
    expect(calls).toEqual([`failed:photo:${id(2)}`, `size:${id(2)}:3000x4000`, `failed:thumb:${id(3)}`, `size:${id(3)}:1600x1200`]);
  });

  test('close returns: CLOSE only closes the viewer; it never changes the view beneath', () => {
    const shell = source('client/src/wall/WallPage.tsx');
    const close = /const closeMemories = useCallback\(\(\) => \{([\s\S]*?)\}, \[\]\);/.exec(shell)?.[1] ?? '';
    expect(close.replace(/\s+/g, ' ').trim()).toBe('viewNow.current = baseNow.current; setMemories(null);');
  });
});

describe('the photo that opens is the photo on screen (ISC-2)', () => {
  test('opens from the day: the control is the pane\'s current photo, and nothing is read off the fade', () => {
    // During the turn the pane has already moved to the incoming photo, and so has its control: what a tap
    // opens is the slide the pane says is showing, offered only once that photo has loaded.
    const pane = source('client/src/screens/PensieveWall.tsx');
    expect(pane).toContain('onClick={() => onOpen(current.src)}');
    expect(pane).toContain('disabled={!ready}');
    expect(pane).not.toMatch(/getComputedStyle|opacity|naturalWidth/);
    // The home card swaps its one picture with no fade, so what it opens is what it draws.
    expect(source('client/src/wall/home/PhotoCard.tsx')).toContain('onClick={() => onOpen(view.src)}');
    expect(source('client/src/wall/wall.css')).not.toMatch(/\.wall-pic img[^{]*\{[^}]*transition/);
  });
});

/**
 * "+N more" (piece 2): a year with more photos on the day than the viewer
 * holds offers them on one control, and the year's whole day is folded in.
 */
describe('the whole day of a year (ISC-31)', () => {
  const twelve = Array.from({ length: 12 }, (_, at) => at + 1);
  const yearDay = (year: number, photos: number[], status: PensieveWallYearDay['status'] = 'ok'): PensieveWallYearDay => ({
    status, date: '2026-11-22', year, ago: ago(year),
    items: photos.map((n) => ({ id: id(n), server: 'primary', people: n % 2 ? ['Mama', 'Cora'] : [], place: null, src: src(n), thumb: src(n, 'thumb') })),
  });
  type El = { type: unknown; props: Record<string, any> };
  function find(node: unknown, test: (el: El) => boolean, out: El[] = []): El[] {
    if (Array.isArray(node)) { for (const one of node) find(one, test, out); return out; }
    if (!node || typeof node !== 'object' || !('props' in node)) return out;
    const el = node as El;
    if (test(el)) out.push(el);
    find(el.props.children, test, out);
    return out;
  }

  test('whole day: the year takes every photo of the read in its order, counts what it holds, and keeps the photo showing by its id', () => {
    const set = daySet(day([[2020, twelve, 40], [2018, [50]]]));
    const forty = Array.from({ length: 40 }, (_, at) => at + 1);
    const whole = withYearDay(set, yearDay(2020, forty));
    const year = whole.years.find((one) => one.year === 2020)!;
    expect(year.items.map((photo) => photo.id)).toEqual(forty.map(id));
    expect(year.photos).toBe(40);
    expect(year.items.slice(0, 12).map((photo) => photo.id), 'the photos already on screen keep their places').toEqual(twelve.map(id));
    expect(whole.years.find((one) => one.year === 2018)!.items.map((photo) => photo.id)).toEqual([id(50)]);
    expect(allPhotos(whole)).toHaveLength(41);
    // The photo showing is found by id in the longer list, and its thumbnail page follows it.
    expect(stepFrom(whole, id(12), 1)!.id).toBe(id(13));
    expect(thumbPage(year.items, id(30))).toMatchObject({ page: 3, pages: 5 });
    // A photo the viewer holds that the read lacks stays, first: the photo showing is never taken away.
    const tapped = withPhoto(set, { id: id(99), server: 'primary', year: 2020, ago: ago(2020), people: [], place: null, src: src(99), thumb: src(99) });
    expect(withYearDay(tapped, yearDay(2020, forty)).years.find((one) => one.year === 2020)!.items.map((photo) => photo.id)).toEqual([id(99), ...forty.map(id)]);
    // Nothing drawable, a year the set does not hold: nothing changes. A foreign address or a repeated id is left out.
    expect(withYearDay(set, yearDay(2020, []))).toBe(set);
    expect(withYearDay(set, yearDay(1999, [70]))).toBe(set);
    // A read for another day than the set's (the stored set turned over while the viewer was open): nothing changes, two days are never mixed.
    expect(set.date).toBe('2026-11-22');
    expect(withYearDay(set, { ...yearDay(2020, forty), date: '2026-11-23' })).toBe(set);
    expect(withYearDay(slidesSet(SLIDES), yearDay(2020, forty))).toEqual(slidesSet(SLIDES));
    const foreign = yearDay(2020, [60, 61, 61]);
    foreign.items[0]!.src = 'https://example.com/a.jpg';
    expect(withYearDay(set, foreign).years.find((one) => one.year === 2020)!.items.map((photo) => photo.id)).toEqual([...twelve.map(id), id(61)]);
  });

  test('whole day: the control says how many more, runs for the year showing, and says so while it fetches and when it could not', () => {
    const set = daySet(day([[2020, twelve, 14], [2018, [20, 21], 3]]));
    const asked: number[] = [];
    const props = (more: Partial<WallMemoriesViewProps> = {}): WallMemoriesViewProps => ({
      set, currentId: id(1), sizes: new Map(), failed: new Set<string>(), onClose: noop, onShow: noop, onSize: noop, onFailed: noop, onMore: (year: number) => { asked.push(year); }, ...more,
    });
    const html = renderToStaticMarkup(createElement(WallMemoriesView, props()));
    expect(html).toContain('<button type="button" class="wall-mem-more-btn" data-mem-more="2">Show 2 more photos</button>');
    expect(html).not.toContain('on the Pensieve page');
    expect(renderToStaticMarkup(createElement(WallMemoriesView, props({ currentId: id(20) })))).toContain('data-mem-more="1">Show 1 more photo</button>');
    const button = find(WallMemoriesView(props()), (el) => 'data-mem-more' in el.props);
    expect(button.length).toBe(1);
    button[0]!.props.onClick();
    expect(asked).toEqual([2020]);
    const fetching = renderToStaticMarkup(createElement(WallMemoriesView, props({ moreState: new Map([[2020, 'loading' as const]]) })));
    expect(fetching).toMatch(/<button type="button" class="wall-mem-more-btn" data-mem-more="2" disabled="">Getting the photos…<\/button>/);
    const failed = renderToStaticMarkup(createElement(WallMemoriesView, props({ moreState: new Map([[2020, 'failed' as const]]) })));
    expect(failed).toContain('data-mem-more="2">Not loaded. Tap to try again.</button>');
    // Another year's state is its own.
    expect(renderToStaticMarkup(createElement(WallMemoriesView, props({ moreState: new Map([[2018, 'loading' as const]]) })))).toContain('>Show 2 more photos</button>');
    // After the read the year counts what it holds, so the control is gone.
    const whole = withYearDay(set, yearDay(2020, [...twelve, 13, 14]));
    expect(renderToStaticMarkup(createElement(WallMemoriesView, props({ set: whole })))).not.toContain('wall-mem-more');
    // Also when the read brings fewer than the day's count promised (a photo archived since): the year then holds
    // all there is, says so by its own count, and offers nothing more to fetch.
    const fewer = withYearDay(daySet(day([[2020, twelve, 20]])), yearDay(2020, [...twelve, 13]));
    expect(fewer.years[0]!.photos).toBe(13);
    // An answer Immich could not give afresh ('stale') is an older list, not the whole day: its photos are folded
    // in, the year keeps the count the stored set gave it, and the offer to load the rest stays.
    const older = withYearDay(daySet(day([[2020, twelve, 20]])), yearDay(2020, [...twelve, 13, 14, 15], 'stale'));
    expect(older.years[0]!.items).toHaveLength(15);
    expect(older.years[0]!.photos, 'the stored count stands').toBe(20);
    expect(renderToStaticMarkup(createElement(WallMemoriesView, props({ set: older })))).toContain('>Show 5 more photos</button>');
    // An older list longer than the stored count: the year counts what it holds.
    expect(withYearDay(daySet(day([[2020, twelve, 13]])), yearDay(2020, [...twelve, 13, 14, 15], 'stale')).years[0]!.photos).toBe(15);
    expect(renderToStaticMarkup(createElement(WallMemoriesView, props({ set: fewer })))).not.toContain('wall-mem-more');
    // On the slides alone a year counts only what it holds, so there is never more to offer; and without a loader
    // the viewer says where the rest are.
    expect(slidesSet(SLIDES).years.every((year) => year.photos === year.items.length)).toBe(true);
    expect(renderToStaticMarkup(createElement(WallMemoriesView, props({ set: slidesSet(SLIDES) })))).not.toContain('wall-mem-more');
    expect(view(set, id(1))).toContain('2 more photos from this day are on the Pensieve page.');
    // Still at most three full-size photos and nine thumbnails with forty in the year.
    const big = renderToStaticMarkup(createElement(WallMemoriesView, props({ set: withYearDay(set, yearDay(2020, Array.from({ length: 40 }, (_, at) => at + 1))), currentId: id(33) })));
    expect(count(big, /<img\b[^>]*\/preview"/)).toBe(3);
    expect(count(big, /<img\b[^>]*\/thumb"/)).toBe(THUMBS_PER_PAGE);
    expect(big).toContain('<span>28 to 36 of 40</span>');
  });

  test('whole day: one read at a time for a year, ordered among themselves, and never a timer', () => {
    const component = source('client/src/wall/memories/Memories.tsx');
    expect(component).toContain("if (moreState.get(year) === 'loading') return;");
    expect(component).toContain('const asked = order.ask();');
    expect(component).toContain('if (!open.current || !order.show(asked)) return;');
    expect(component).not.toMatch(/\bset(Timeout|Interval)\b/);
  });

  test('a failed photo or thumbnail clears when a fresh day or panel slide read lands', async () => {
    const dom = installTinyDom();
    try {
      const { createRoot } = await import('react-dom/client');
      const { act } = await import('react');
      const root = createRoot(dom.container as unknown as HTMLElement);
      let resolveDay: ((d: PensieveWallDay) => void) | null = null;
      const load = () => new Promise<PensieveWallDay>((resolve) => { resolveDay = resolve; });
      await act(async () => {
        root.render(createElement(WallMemories, { opened: SLIDES[0]!, slides: SLIDES, onClose: () => {}, load }));
      });
      const photoBox = () => dom.container.querySelector(`[data-mem-photo="${id(1)}"]`);
      const mainImg = photoBox()!.querySelector('img')!;
      expect(mainImg).not.toBeNull();
      const err = mainImg.listeners.find((l) => l.type === 'error');
      expect(err).toBeDefined();
      await act(async () => { (err!.fn as (e: unknown) => void)({ type: 'error', target: mainImg }); });
      expect(photoBox()?.querySelector('img') ?? null).toBeNull();
      expect(dom.container.querySelector('[data-mem-fallback=""]')).not.toBeNull();

      // Fresh day read resolves: failed image state clears and retries the photo cleanly.
      await act(async () => { resolveDay!(DAY); await Promise.resolve(); });
      expect(photoBox()?.querySelector('img')?.getAttribute('src')).toBe(src(1));

      // Failing again is also cleared when refreshed panel slides arrive.
      const retried = photoBox()!.querySelector('img')!;
      const err2 = retried.listeners.find((l) => l.type === 'error')!;
      await act(async () => { (err2.fn as (e: unknown) => void)({ type: 'error', target: retried }); });
      expect(photoBox()?.querySelector('img') ?? null).toBeNull();
      await act(async () => {
        root.render(createElement(WallMemories, { opened: SLIDES[0]!, slides: [...SLIDES], onClose: () => {}, load }));
      });
      expect(photoBox()?.querySelector('img')?.getAttribute('src')).toBe(src(1));
      await act(async () => { root.unmount(); });
    } finally {
      dom.restore();
    }
  });
});
