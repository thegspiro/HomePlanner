import { kidsOff } from '../words.ts';
import { useEffect, useState } from 'react';
import {
  api,
  isRefusal,
  type CalendarDayView,
  type DevotionFace,
  type FamilyPerson,
  type HomeWidgets,
  type PensieveWidget,
  type Person,
} from '../api.ts';
import { Icon, Seal } from '../icons.tsx';
import {
  birthdayLine,
  doneLine,
  greeting,
  homeDateLine,
  isYoungReader,
  planDay,
  type DayPlan,
  type HomeItem,
} from '../home-plan.ts';
import { CalendarDayBody } from './CalendarToday.tsx';
import '../home.css';
import { MusicHomeCard } from './Music.tsx';
import { TasksTodayCard } from './Tasks.tsx';
import { PensieveHomeRow } from './PensieveHome.tsx';
import { ZoneHome } from './ZoneMode.tsx';
import { footprint, kept, keptPage, recordFootprint } from '../kept.ts';
import { words as houseWords } from '../words.ts';

type Props = { me: Person; go: (href: string) => void };

const NONE: ReadonlySet<string> = new Set();
const NOT_SURE = 'Not sure right now';

export function Home({ me, go }: Props) {
  const [widgets, setWidgets] = useState<HomeWidgets | null>(() => keptPage(() => api.home())?.value.widgets ?? null);
  const [people, setPeople] = useState<FamilyPerson[]>(() => kept(() => api.people()) ?? []);
  const [zoneCountdown, setZoneCountdown] = useState<'morning' | 'evening' | 'anytime' | null>(null);
  const [withheld, setWithheld] = useState<ReadonlySet<string>>(() => keptPage(() => api.home())?.withheld ?? NONE);
  const [homeFailed, setHomeFailed] = useState(false);
  const now = new Date();

  useEffect(() => {
    let current = true;
    const keep = <T,>(set: (value: T) => void) => (value: T) => { if (current) set(value); };
    api.home().then((home) => {
      if (!current) return;
      setWidgets(home.widgets);
      setWithheld(NONE);
      setHomeFailed(false);
    }).catch((error) => {
      if (!current) return;
      if (isRefusal(error)) { setWidgets(null); setWithheld(NONE); } else setHomeFailed(true);
    });
    api.people().then(keep(setPeople)).catch((error) => { if (current && isRefusal(error)) setPeople([]); });
    return () => { current = false; };
  }, [me.id, me.role]);
  const held = { calendar: withheld.has('widgets.calendar'), failed: homeFailed };

  const mine = people.find((person) => person.id === me.id);
  const { house } = houseWords();
  const young = !kidsOff() && isYoungReader({ role: me.role, birthday: mine?.birthday }, now);
  const birthday = birthdayLine(people, me.id, now);
  const plan = widgets
    ? planDay({ role: me.role, userId: me.id, widgets, bread: null, school: undefined, now })
    : null;

  return (
    <div className={`home${young ? ' home-young' : ''}`} data-home-young={young ? 'true' : 'false'}>
      <div className="home-top touch-only">
        <p className="home-wordmark">{house.article ? <>{house.article} </> : null}<b>{house.bare}</b></p>
      </div>

      <header className="home-greet">
        <p className="home-date">{homeDateLine(now)}</p>
        <h1 className="home-hello">{greeting(now)}, {me.name}.</h1>
        {birthday ? (
          <p className="home-now"><Icon name="cake" />{birthday}</p>
        ) : null}
      </header>

      {plan && widgets ? (
        <div className="home-cols">
          <div className="home-left">
            {widgets.tasks ? <ZoneHome key={me.id} me={me} tasks={widgets.tasks} onGirlCountdown={setZoneCountdown} /> : null}
            <HomeUpNext plan={plan} go={go} />
            <HomeYoursToday plan={plan} go={go} />
            <HomeDoneFold plan={plan} go={go} />
            <HomeKeepers items={plan.keepers} go={go} />
          </div>
          <div className="home-right">
            {widgets.tasks ? <TasksTodayCard key={me.id} initial={widgets.tasks} phoneTitle="Tasks" hideZones={zoneCountdown} /> : null}
            {widgets.music ? (
              <MusicHomeCard initial={widgets.music} go={go} measure={(el) => recordFootprint('today.music', el)} />
            ) : withheld.has('widgets.music') ? (
              <section className="mu-home" aria-busy={homeFailed ? undefined : 'true'} style={{ minHeight: footprint('today.music') }}>
                {homeFailed ? <p>{NOT_SURE}</p> : null}
              </section>
            ) : null}
            <HomeHouse
              calendar={widgets.calendar ?? null}
              pensieve={widgets.pensieve}
              held={held}
              go={go}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SectionHead({ id, title, count }: { id: string; title: string; count?: string }) {
  return (
    <div className="home-sec">
      <h2 id={id}>{title}</h2>
      {count ? <span className="home-count">{count}</span> : null}
    </div>
  );
}

/** The one card at the top. One thing, one button. */
export function HomeUpNext({ plan, go }: { plan: DayPlan; go: (href: string) => void }) {
  const item = plan.next;
  if (!item) {
    if (plan.done.length > 0) {
      return (
        <section className="home-sheet home-next home-alldone" aria-label="Up next">
          <Seal className="seal home-bigseal" />
          <h2 className="home-next-title">All done for today.</h2>
          <p className="home-next-sub">{doneLine(plan.done)}</p>
        </section>
      );
    }
    return (
      <section className="home-sheet home-next home-alldone" aria-label="Up next">
        <h2 className="home-next-title">All clear.</h2>
        <p className="home-next-sub">There is nothing waiting for you right now.</p>
      </section>
    );
  }
  return (
    <section className="home-sheet home-next" aria-label="Up next" data-next={item.key}>
      <p className="home-kick"><Icon name={item.icon} />{item.slot === 'evening' ? 'This evening' : 'Up next'}</p>
      <h2 className="home-next-title">{item.title}</h2>
      <p className="home-next-sub">{item.meta}</p>
      {item.note ? <p className="home-next-note">{item.note}</p> : null}
      <button className="home-cta" type="button" data-href={item.href} onClick={() => go(item.href)}>
        {item.cta}
        <Icon name="arrow" />
      </button>
    </section>
  );
}

function HomeRow({ item, go, end }: { item: HomeItem; go: (href: string) => void; end: 'ring' | 'chev' }) {
  return (
    <li>
      <button
        className={`home-row${item.letter ? ' home-row-letter' : ''}`}
        type="button"
        data-href={item.href}
        data-item={item.key}
        onClick={() => go(item.href)}
      >
        <span className="home-ic"><Icon name={item.icon} /></span>
        <span className="home-txt">
          <span className="home-t">{item.title}</span>
          <span className="home-m">{item.meta}</span>
        </span>
        <span className="home-end">
          {end === 'ring' ? (
            <>
              <span className="home-ring" aria-hidden="true" />
              <span className="home-vh">not done yet</span>
            </>
          ) : (
            <Icon name="chev" className="i home-chev" />
          )}
        </span>
      </button>
    </li>
  );
}

/** Everything still to do after Up next, then any open invitations. */
export function HomeYoursToday({ plan, go }: { plan: DayPlan; go: (href: string) => void }) {
  if (plan.today.length === 0 && plan.invitations.length === 0) return null;
  const count = plan.toGo > 0
    ? `${plan.done.length > 0 ? `${plan.done.length} done · ` : ''}${plan.toGo} to go`
    : undefined;
  return (
    <section className="home-section" aria-labelledby="home-today">
      <SectionHead id="home-today" title="Yours today" count={count} />
      <ul className="home-sheet home-rows">
        {plan.today.map((item) => <HomeRow key={item.key} item={item} go={go} end="ring" />)}
        {plan.invitations.map((item) => <HomeRow key={item.key} item={item} go={go} end="chev" />)}
      </ul>
    </section>
  );
}

function DoneRowContents({ item }: { item: HomeItem }) {
  return (
    <>
      <span className="home-ic"><Icon name={item.icon} /></span>
      <span className="home-txt">
        <span className="home-t">{item.title}</span>
        <span className="home-m">{item.meta}</span>
      </span>
      <span className="home-end">
        <Seal />
        <span className="home-donetag">Done</span>
      </span>
    </>
  );
}

/** Finished things leave the list and fold away, each with a seal AND the word. */
export function HomeDoneFold({ plan, go }: { plan: DayPlan; go: (href: string) => void }) {
  if (plan.done.length === 0) return null;
  return (
    <details className="home-donefold" open={plan.next === null}>
      <summary>
        <Icon name="chev" className="i home-caret" />
        Done today · {plan.done.length}
      </summary>
      <ul className="home-sheet home-rows">
        {plan.done.map((item) => item.opens ? (
          <li key={item.key} data-item={item.key}>
            <button className="home-row home-row-done home-row-done-link" type="button" data-href={item.href} onClick={() => go(item.href)}>
              <DoneRowContents item={item} />
            </button>
          </li>
        ) : (
          <li className="home-row home-row-done" key={item.key} data-item={item.key}>
            <DoneRowContents item={item} />
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Only for a Keeper, and only when a parent is actually needed. */
export function HomeKeepers({ items, go }: { items: HomeItem[]; go: (href: string) => void }) {
  if (items.length === 0) return null;
  return (
    <section
      className="home-section home-keepers"
      aria-labelledby="home-keepers"
      ref={(el) => recordFootprint('today.keepers', el)}
    >
      <SectionHead id="home-keepers" title="For the Keepers" />
      <ul className="home-sheet home-rows">
        {items.map((item) => <HomeRow key={item.key} item={item} go={go} end="chev" />)}
      </ul>
    </section>
  );
}

/**
 * The whole house in one card: today's calendar and the Pensieve memory row.
 */
export function HomeHouse({
  calendar,
  go,
  now = new Date(),
  pensieve,
  held,
}: {
  calendar: CalendarDayView | null;
  telly?: unknown;
  tellyHref?: string;
  videos?: unknown;
  videosSeenAt?: string | null;
  go: (href: string) => void;
  now?: Date;
  pensieve?: PensieveWidget;
  held?: { calendar: boolean; telly?: boolean; failed: boolean };
}) {
  const calendarHeld = !calendar && held?.calendar === true;
  if (!calendar && !pensieve && !calendarHeld) return null;
  return (
    <section className="home-section" aria-labelledby="home-house">
      <SectionHead id="home-house" title="The house" />
      <div className="home-sheet home-house">
        {calendar ? (
          <button className="home-hrow" type="button" data-href="/calendar" onClick={() => go('/calendar')}>
            <span className="home-hk">Today</span>
            <span className="home-hv home-hv-cal" ref={(el) => recordFootprint('today.calendar', el)}><CalendarDayBody view={calendar} surface="card" now={now} /></span>
          </button>
        ) : calendarHeld ? (
          <button className="home-hrow" type="button" data-href="/calendar" onClick={() => go('/calendar')}>
            <span className="home-hk">Today</span>
            <HeldValue id="today.calendar" className="home-hv home-hv-cal" failed={held?.failed === true} />
          </button>
        ) : null}
        {pensieve ? <PensieveHomeRow widget={pensieve} go={go} now={now} /> : null}
      </div>
    </section>
  );
}

function HeldValue({ id, className, failed }: { id: string; className: string; failed: boolean }) {
  return (
    <span className={className} aria-busy={failed ? undefined : 'true'} style={{ minHeight: footprint(id) }}>
      {failed ? NOT_SURE : null}
    </span>
  );
}

/** A face each; a seal AND the word "read" on whoever has read today. No numbers. */
export function HomeReadTogether({ faces }: { faces: DevotionFace[] | null }) {
  if (!faces || faces.length === 0) return null;
  return (
    <section className="home-section" aria-labelledby="home-read">
      <SectionHead id="home-read" title="Read together today" />
      <div className="home-sheet">
        <ul className="home-faces">
          {faces.map((face) => (
            <li className={`home-face${face.read ? ' is-read' : ''}`} key={face.id}>
              <span className="home-av" aria-hidden="true">
                {face.name.slice(0, 1).toLocaleUpperCase()}
                {face.read ? <Seal /> : null}
              </span>
              <span className="home-face-name">{face.name}</span>
              <span className="home-face-state">
                {face.read ? 'read' : <span className="home-vh">not yet</span>}
              </span>
            </li>
          ))}
        </ul>
        <p className="home-faces-cap"><Seal /> a seal means read today’s reading</p>
      </div>
    </section>
  );
}
