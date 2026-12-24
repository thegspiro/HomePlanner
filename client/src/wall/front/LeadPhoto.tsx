/**
 * The Daily Burrow's lead photograph (run ISA wall-kit F5,
 * ISC-41, ISC-42, ISC-45, ISC-46, ISC-50, ISC-51, ISC-114): lane F's file, and
 * the one front page file that draws a Pensieve memory, so
 * test/wall-memories.test.tsx names it among the memories: the whole photograph
 * is a control, and a tap on it opens the memories viewer on that photograph
 * (the shell's `openMemories`, handed down as `onOpen`). Which photographs
 * there are is front.ts `leadOrder`'s. One from another day (`taken`) is not
 * in the viewer, which holds this day's memories, so it is no control: a touch
 * on it takes the page down like a touch anywhere else.
 *
 * A still never stands frozen: it drifts, slowly and without end, by transform
 * only (the approved mockup's `drift2`). On its interval the page turns to the
 * next photograph like a newspaper page (`data-turning`), the old print lifting
 * away over the new one; the shell's FrontPage decides when, and says when the
 * turn is done.
 *
 * A Live Photo's moving half (`motion`, a silent H.264 clip the wall's address
 * serves) plays over its still inside the same plate and the same drift, on
 * and on with no rest: the element loops, and the clip is made forward then
 * backward so the wrap never jumps (clip.ts holds every rule).
 * The still is always drawn under it, and the clip shows only once it has
 * reported a real picture (a clip the Pi cannot decode plays at 0 by 0 with no
 * error, and is never shown), so the wall never shows a black frame; on any error, stall
 * or 404 the clip goes and the still drifts on, saying nothing. It is held, its
 * frame kept, while Pat is up and while the page turns; the coming print draws
 * its still only and starts its clip once it is on top. With the system's
 * reduced-motion setting no clip is drawn. The clip is muted in markup and by
 * property, with no controls, no picture-in-picture, no download or remote
 * playback, no focus and no pointer: the button under it keeps every tap, and
 * nothing here plays sound (ISC-50).
 */
import { useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import type { LeadEntry } from './front.ts';
export type { LeadEntry };
import {
  CLIP_RETRY_AFTER_MS, clipClock, clipClockMs, clipDrawn, clipMayTry, clipPlays, clipShown, clipStart, clipStep, clipWanted, playRefused, refusedClips,
} from './clip.ts';


const REDUCED = '(prefers-reduced-motion: reduce)';
const hasMedia = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function';
function onReducedChange(changed: () => void): () => void {
  if (!hasMedia()) return () => {};
  const query = window.matchMedia(REDUCED);
  query.addEventListener('change', changed);
  return () => query.removeEventListener('change', changed);
}
const reducedNow = () => hasMedia() && window.matchMedia(REDUCED).matches;
/** Server rendering (the tests) draws as a wall with motion allowed. */
const reducedOnServer = () => false;

/** Live subscription to the system reduced-motion preference. */
export function useFrontReducedMotion(): boolean {
  return useSyncExternalStore(onReducedChange, reducedNow, reducedOnServer);
}

/** Silences the element by property as soon as it exists, and lets its decoder go when it is removed. */
function silence(film: HTMLVideoElement | null): (() => void) | undefined {
  if (!film) return undefined;
  film.defaultMuted = true;
  film.muted = true;
  film.volume = 0;
  film.disableRemotePlayback = true;
  film.disablePictureInPicture = true;
  return () => {
    film.pause();
    film.removeAttribute('src');
    film.load();
  };
}

/** The moving half over the still, or nothing: not wanted under reduced motion, nor for an address that just failed. */
function LeadClip({ src, held, onClipFailed }: { src: string; held: boolean; onClipFailed?: (src: string) => void }) {
  const reduced = useFrontReducedMotion();
  const [, setAttempt] = useState(0);
  const failedAt = refusedClips.get(src);
  const mayTry = clipMayTry(failedAt, Date.now());
  useEffect(() => {
    if (failedAt === undefined || mayTry) return undefined;
    const wait = Math.max(1, CLIP_RETRY_AFTER_MS - (Date.now() - failedAt));
    const timer = window.setTimeout(() => {
      refusedClips.delete(src);
      setAttempt((count) => count + 1);
    }, wait);
    return () => window.clearTimeout(timer);
  }, [src, failedAt, mayTry]);
  if (!clipWanted(src, reduced) || !mayTry) return null;
  return (
    <ClipFilm
      key={src}
      src={src}
      held={held}
      onFailed={() => {
        setAttempt((count) => count + 1);
        onClipFailed?.(src);
      }}
    />
  );
}

function ClipFilm({ src, held, onFailed }: { src: string; held: boolean; onFailed: () => void }) {
  const film = useRef<HTMLVideoElement | null>(null);
  const failedCallback = useRef(onFailed);
  failedCallback.current = onFailed;
  const [state, step] = useReducer(clipStep, held, clipStart);
  const plays = clipPlays(state);
  const clock = clipClock(state);
  const clockMs = clipClockMs(state);
  const awaitingFrame = plays && state.phase === 'starting';

  const attach = useCallback((element: HTMLVideoElement | null) => {
    film.current = element;
    const release = silence(element);
    return () => {
      film.current = null;
      release?.();
    };
  }, []);

  useEffect(() => { step({ kind: 'hold', held }); }, [held]);

  useEffect(() => {
    if (state.phase === 'failed') refusedClips.set(src, Date.now());
    if (state.phase === 'failed') failedCallback.current();
  }, [state.phase, src]);

  // Play or pause as the rules say; a refusal for any reason but being paused fails it, once.
  useEffect(() => {
    const element = film.current;
    if (!element) return undefined;
    if (!plays) {
      element.pause();
      return undefined;
    }
    let current = true;
    element.play().catch((error: unknown) => {
      // A DOMException carries its kind in `name`; anything without one is a refusal.
      const name = typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : '';
      if (current && playRefused(name)) step({ kind: 'error' });
    });
    return () => { current = false; };
  }, [plays]);

  // Shown only once it reports a real picture, looked at on every presented frame and as it plays: a clip the Pi
  // cannot decode "plays" at 0 by 0 with no error, so it never counts, and the stall deadline gives it up.
  useEffect(() => {
    const element = film.current;
    if (!element || !awaitingFrame) return undefined;
    const look = () => step({ kind: 'frame', width: element.videoWidth, height: element.videoHeight });
    const frames = typeof element.requestVideoFrameCallback === 'function';
    let handle = 0;
    const presented = () => {
      look();
      handle = element.requestVideoFrameCallback(presented);
    };
    if (frames) handle = element.requestVideoFrameCallback(presented);
    element.addEventListener('playing', look);
    element.addEventListener('timeupdate', look);
    return () => {
      if (frames) element.cancelVideoFrameCallback(handle);
      element.removeEventListener('playing', look);
      element.removeEventListener('timeupdate', look);
    };
  }, [awaitingFrame]);

  // The one clock the state names: the deadline to give up on loading or a stall.
  useEffect(() => {
    if (clock === null || clockMs === null) return undefined;
    const timer = window.setTimeout(() => step({ kind: 'timeout' }), clockMs);
    return () => window.clearTimeout(timer);
  }, [state.phase, clock, clockMs]);

  if (!clipDrawn(state)) return null;
  return (
    <video ref={attach} className="wall-front-clip" src={src} data-front-clip="" data-front-clip-phase={state.phase} data-front-shown={clipShown(state) ? 'true' : undefined}
      data-front-held={state.held ? 'true' : undefined} muted loop playsInline preload="auto" disablePictureInPicture disableRemotePlayback
      controlsList="nodownload nofullscreen noremoteplayback" tabIndex={-1} aria-hidden="true"
      onCanPlayThrough={() => step({ kind: 'ready' })} onWaiting={() => step({ kind: 'stall' })}
      onError={() => step({ kind: 'error' })} />
  );
}

/** `moving`: this print may draw its clip (the print on top); `held`: the clip holds where it is. */
function Plate({ entry, moving, held, onClipFailed }: { entry: LeadEntry; moving: boolean; held: boolean; onClipFailed?: (src: string) => void }) {
  return (
    <span className="wall-front-drift" data-front-motion={entry.motion ? 'live' : 'still'}>
      <span className="wall-front-plate">
        <img src={entry.slide.src} alt="" draggable={false} onError={entry.motion ? undefined : () => {
          // A still that will not load gives its place to the next photograph, as a clip does.
          refusedClips.set(entry.slide.src, Date.now());
          onClipFailed?.(entry.slide.src);
        }} />
        {moving && entry.motion ? <LeadClip src={entry.motion} held={held} onClipFailed={onClipFailed} /> : null}
      </span>
    </span>
  );
}

/**
 * `shown` is the photograph on the page; `coming` the one the page is turning to,
 * or null while it rests. A tap opens the viewer on the photograph on top, and
 * during a turn on the one coming in: the old print is already leaving. `held`:
 * Pat is up, so a moving photograph holds still; a turn holds it too.
 */
export function LeadPhoto({
  shown, coming, held = false, onOpen, onClipFailed,
}: {
  shown: LeadEntry;
  coming: LeadEntry | null;
  held?: boolean;
  onOpen: (src: string) => void;
  onClipFailed?: (src: string) => void;
}) {
  const meant = coming ?? shown;
  const said = [meant.slide.people.length ? meant.slide.people.join(', ') : null, String(meant.slide.year)].filter(Boolean).join(', ');
  const prints = (
    <>
      {coming ? (
        <span className="wall-front-page wall-front-page-under" key={`under:${coming.slide.src}`}>
          <span className="wall-front-face"><Plate entry={coming} moving={false} held onClipFailed={onClipFailed} /><i className="wall-front-screen" /><i className="wall-front-vign" /><i className="wall-front-shade" /></span>
        </span>
      ) : null}
      <span className="wall-front-page wall-front-page-top" key={`top:${shown.slide.src}`}>
        <span className="wall-front-face wall-front-face-front"><Plate entry={shown} moving held={held || Boolean(coming)} onClipFailed={onClipFailed} /><i className="wall-front-screen" /><i className="wall-front-vign" /><i className="wall-front-shade" /><i className="wall-front-curl" /></span>
        <span className="wall-front-face wall-front-face-back" />
      </span>
    </>
  );
  if (meant.taken) {
    return <div className="wall-front-lead" role="img" aria-label={said} data-front-library="" data-turning={coming ? 'true' : undefined}>{prints}</div>;
  }
  return (
    <button
      type="button"
      className="wall-front-lead"
      data-front-lead=""
      data-photo-open=""
      data-turning={coming ? 'true' : undefined}
      aria-label={`${said}. Open this photograph in the photo viewer`}
      onClick={() => onOpen(meant.slide.src)}
    >
      {prints}
    </button>
  );
}
