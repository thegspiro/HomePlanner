/**
 * My Koin: a child's own Burrow Koin behind her PIN at the wall (run ISA
 * wall-kit F9, ISC-87, ISC-88, ISC-136; the approved mockup
 * beats-7-koin-shop ?state=history, and ?state=owes for the purse). Lane G's file.
 *
 * Her purse (the number, or "You owe N" in words), what her newest take-back did
 * when it left her owing or gave a request back, this week in her own numbers, and
 * her story newest first, a page at a time with Newer and Older: the wall never
 * scrolls. Each picture is the kit's, drawn by KitPicture in its fixed box: the
 * coin by her purse, and beside a row the task's own picture (`task/<key>`, the
 * kit's `task/any` as the fallback) or the coin; a kit without it leaves the box
 * empty, never a glyph.
 */
import { byKids } from '../../words.ts';
import { useEffect, useRef, useState } from 'react';
import type { TaskTransport } from '../../tasks-client.ts';
import { KitPicture } from '../kit/KitPicture.tsx';
import { KIT, type KitLists } from '../kit/kit.ts';
import { noticeWords, signed, storyDay, storyPicture, storyTime, storyWords, type KoinStory } from './koin-wall.ts';
import './koin-wall.css';

/** The purse's coin and a row's picture, in CSS px (koin-wall.css). */
const PURSE_PX = 120, ROW_PX = 52;

/** The page as drawn: pure, so a test renders every state. `kit` is a test's own lists. */
export function KoinStoryView({ story, today, page, onNewer, onOlder, kit = KIT }: { story: KoinStory; today: string; page: number; onNewer: () => void; onOlder: () => void; kit?: KitLists }) {
  const owes = story.balance < 0, notice = noticeWords(story.notice);
  const days: { day: string; rows: KoinStory['rows'] }[] = [];
  for (const row of story.rows) { const last = days.at(-1); if (last?.day === row.day) last.rows.push(row); else days.push({ day: row.day, rows: [row] }); }
  return (
    <div className="koin-story">
      <section className="card" aria-label="My purse">
        <h2 className="label">My purse <em>only mine</em></h2>
        <div className="koin-purse-head">
          <span className="koin-purse-coin" data-picture="koin" aria-hidden="true"><KitPicture place="root" name="koin" on="card" size={PURSE_PX} kit={kit} /></span>
          <div>{owes ? <><span>You owe</span><b>{-story.balance}</b><span>Koin</span></> : <><b>{story.balance}</b><span>Koin to spend</span></>}</div>
        </div>
        {notice ? <p className="koin-notice" role="status">{notice}</p> : null}
        <div className="koin-week">
          <h3 className="label">This week <em>since Monday</em></h3>
          <p><span>Earned from tasks</span><b>{signed(story.week.earned)}</b></p>
          <p><span>{byKids('Mom and Dad gave', 'Given by hand')}</span><b>{signed(story.week.given)}</b></p>
          <p><span>Spent in the shop</span><b>{signed(story.week.spent)}</b></p>
          <p><span>Taken back</span><b>{signed(story.week.taken)}</b></p>
        </div>
      </section>
      <section className="card" aria-label="My Koin story">
        <h2 className="label">My Koin story <em>newest first · only you see this</em></h2>
        {story.rows.length ? (
          <ul className="koin-rows">
            {days.map((group) => (
              <li key={group.day}>
                <h3 className="koin-day">{storyDay(group.day, today)}</h3>
                <ul className="koin-rows">
                  {group.rows.map((row) => {
                    const words = storyWords(row), picture = storyPicture(row, kit);
                    return (
                      <li key={row.seq} className="koin-row" data-kind={row.kind}>
                        <time dateTime={row.at}>{storyTime(row.at)}</time>
                        <span className="koin-row-pic" data-picture={picture.place === 'root' ? picture.name : `${picture.place}/${picture.name}`} aria-hidden="true"><KitPicture place={picture.place} name={picture.name} on="card" size={ROW_PX} kit={kit} /></span>
                        <span className="koin-row-what">{words.what}{words.detail ? <small>{words.detail}</small> : null}</span>
                        <span className="koin-row-amount">{words.number ? <b>{words.number}</b> : null}{words.word}</span>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        ) : <p className="koin-day">Nothing yet. Tick a task that pays and it starts here.</p>}
        <nav className="koin-pages" aria-label="Pages of my story">
          <button type="button" className="btn btn-quiet" disabled={page === 0} onClick={onNewer}>Newer</button>
          <span>Page {page + 1} · nothing is ever rubbed out</span>
          <button type="button" className="btn btn-quiet" disabled={!story.older} onClick={onOlder}>Older</button>
        </nav>
      </section>
    </div>
  );
}

/** My Koin, read through her wall session: `user` is the list it was opened for (her PIN pins it to her). */
export function KoinStoryPage({ request, user, today }: { request: TaskTransport; user: string; today: string }) {
  // The page drawn, with the cursor stack it was read for: the Page N label always reflects the loaded page, never an in-flight/failed one.
  const [shown, setShown] = useState<{ starts: (number | null)[]; story: KoinStory } | null>(null), [problem, setProblem] = useState('');
  const [req, setReq] = useState<{ request: TaskTransport; user: string; starts: (number | null)[]; id: number }>(() => ({ request, user, starts: [null], id: 0 }));
  const starts = req.user === user && req.request === request ? req.starts : [null];
  const reqRef = useRef({ request, user, starts, id: req.id });
  const pendingRef = useRef(true);
  const before = starts.at(-1) ?? null;
  useEffect(() => {
    // Each read's own flag: an answer for a page she has left is never drawn.
    let live = true;
    const currentStarts = req.user === user && req.request === request ? req.starts : [null];
    if (req.user !== user || req.request !== request) {
      setShown(null);
      setProblem('');
      reqRef.current = { request, user, starts: currentStarts, id: reqRef.current.id };
    }
    pendingRef.current = true;
    const query = new URLSearchParams({ user, ...(before === null ? {} : { before: String(before) }) });
    request<KoinStory>(`/koin?${query}`).then((read) => {
      if (!live) return;
      pendingRef.current = false;
      setShown({ starts: currentStarts, story: read });
      setProblem('');
    }).catch((error: unknown) => {
      if (!live) return;
      pendingRef.current = false;
      setProblem(error instanceof Error ? error.message : 'My Koin did not answer.');
    });
    return () => { live = false; };
  }, [request, user, req]);
  const story = shown?.story ?? null;
  if (!story || !shown) return <p role="status" className="tasks-message">{problem || 'Opening my Koin…'}</p>;
  return (
    <>
      {problem ? <p role="alert" className="tasks-message">{problem}</p> : null}
      <KoinStoryView story={story} today={today} page={shown.starts.length - 1}
        onNewer={() => {
          const base = pendingRef.current ? reqRef.current.starts : shown.starts;
          if (base.length <= 1) return;
          const next = { request, user, starts: base.slice(0, -1), id: reqRef.current.id + 1 };
          pendingRef.current = true;
          reqRef.current = next;
          setReq(next);
        }}
        onOlder={() => {
          const last = story.rows.at(-1);
          if (pendingRef.current || !story.older || !last) return;
          const next = { request, user, starts: [...shown.starts, last.seq], id: reqRef.current.id + 1 };
          pendingRef.current = true;
          reqRef.current = next;
          setReq(next);
        }} />
    </>
  );
}
