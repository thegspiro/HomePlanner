import { useEffect, useRef, useState } from 'react';
import {
  api,
  formatStudiedToday,
  type ActivityPerson,
  type FamilyPerson,
  type Letter,
  type OutboxLetter,
  type Owl,
  type Person,
  type Progress,
} from '../api.ts';
import { Masthead } from '../ui.tsx';
import { back } from '../navigation.ts';
import { familyLine, formatBirthday } from './Family.tsx';
import { LayeredLetter, letterLayers, positionedTextReadingOrder, postDay, voiceLength } from './Owlery.tsx';
import { inMemoryWords, words as houseWords } from '../words.ts';

export type ProfileLetter = {
  direction: 'from' | 'to';
  letter: Letter | OutboxLetter;
};

export function lettersBetween(
  viewerId: string,
  personId: string,
  received: readonly Letter[],
  sent: readonly OutboxLetter[],
): ProfileLetter[] {
  if (viewerId === personId) return [];
  return [
    ...received
      .filter((letter) => letter.sender === personId && letter.audience === viewerId)
      .map((letter) => ({ direction: 'from' as const, letter })),
    ...sent
      .filter((letter) => letter.sender === viewerId && letter.audience === personId)
      .map((letter) => ({ direction: 'to' as const, letter })),
  ].sort(
    (a, b) =>
      new Date(b.letter.sent_at).getTime() - new Date(a.letter.sent_at).getTime(),
  );
}

type ProfileData = {
  person: FamilyPerson;
  people: FamilyPerson[];
  progress: Progress | null;
  owl: Owl | null;
  letters: ProfileLetter[];
  activity: ActivityPerson | null;
};

export function canSeeProfileActivity(
  viewer: Pick<Person, 'id' | 'role'>,
  personId: string,
): boolean {
  return viewer.id === personId || viewer.role === 'admin';
}

export function Profile({
  me,
  slug,
  go,
}: {
  me: Person;
  slug: string;
  go: (path: string) => void;
}) {
  const [data, setData] = useState<ProfileData | null>(null);
  const [missing, setMissing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let current = true;
    setData(null);
    setMissing(false);
    setNotice(null);

    api.people()
      .then(async (people) => {
        const person = people.find((candidate) => candidate.slug === slug);
        if (!person) {
          if (current) setMissing(true);
          return;
        }
        const activityResult = !canSeeProfileActivity(me, person.id)
          ? Promise.resolve(null)
          : me.role === 'admin'
            ? api.adminActivityOverview().then(
                (overview) =>
                  overview.people.find((row) => row.user_id === person.id) ?? null,
              )
            : api.myActivity();
        const [progress, owlResult, chestResult, outboxResult, activity] =
          await Promise.all([
            api.progress(),
            api.owls(),
            person.id === me.id ? Promise.resolve({ letters: [] as Letter[] }) : api.chest(person.id),
            person.id === me.id
              ? Promise.resolve({ letters: [] as OutboxLetter[] })
              : api.outbox(person.id),
            activityResult,
          ]);
        if (!current) return;
        setData({
          person,
          people,
          progress: progress.find((row) => row.id === person.id) ?? null,
          owl: owlResult.owls.find((owl) => owl.user_id === person.id) ?? null,
          letters: lettersBetween(me.id, person.id, chestResult.letters, outboxResult.letters),
          activity,
        });
      })
      .catch((error: unknown) => {
        if (current) {
          setNotice(error instanceof Error ? error.message : 'that family card did not open');
        }
      });

    return () => {
      current = false;
    };
  }, [me.id, me.role, slug]);

  useEffect(() => {
    if (data || missing) headingRef.current?.focus();
  }, [data, missing]);

  if (missing) {
    return (
      <main className="touch fc-profile">
        <h1 className="pvisually-hidden" ref={headingRef} tabIndex={-1}>Family profile not found</h1>
        <Masthead title="Family Cards" />
        <div className="fc-ground-actions">
          <button className="fc-back" type="button" onClick={() => back('/family', go)}>← back to the family</button>
        </div>
        <p className="fc-ground-note">Nobody by that name lives in {houseWords().house.name}.</p>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="touch fc-profile">
        <h1 className="pvisually-hidden" tabIndex={-1}>Opening a family profile</h1>
        <Masthead title="Family Cards" />
        {notice ? <p className="fc-ground-note" aria-live="polite">{notice}</p> : null}
      </main>
    );
  }

  const { person, people, progress, owl, letters, activity } = data;

  return (
    <main className="touch fc-profile" aria-label={`${person.name}'s family card`}>
      <h1 className="pvisually-hidden" ref={headingRef} tabIndex={-1}>
        {person.name}'s family profile
      </h1>
      <Masthead title={person.name} sub={familyLine(person, people)} />
      <div className="fc-ground-actions">
        <button className="fc-back" type="button" onClick={() => back('/family', go)}>← back to the family</button>
      </div>

      <div className="fc-profile-stack">
        <section className="card fc-profile-card" aria-labelledby="fc-facts">
          <div className="fc-profile-glyph" aria-hidden="true">{person.glyph}</div>
          <h2 id="fc-facts">Their facts</h2>
          <dl className="fc-facts">
            <div><dt>Birthday</dt><dd>{formatBirthday(person.birthday)}</dd></div>
            <div><dt>Joined</dt><dd>{formatJoined(person.created_at)}</dd></div>
          </dl>
          {owl ? <p className="fc-owl-line">Their owl is {owl.name}</p> : null}
        </section>

        <section className="card fc-profile-card" aria-labelledby="fc-memory">
          <h2 id="fc-memory">Memorisation</h2>
          <dl className="fc-facts">
            <div><dt>{inMemoryWords('Verses known')}</dt><dd>{progress?.mastered ?? '—'}</dd></div>
            <div><dt>Due today</dt><dd>{progress?.due ?? '—'}</dd></div>
            <div>
              <dt>Studied today</dt>
              <dd>{progress ? formatStudiedToday(progress.studied_today).replace(' · ', ' reviews · ') : '—'}</dd>
            </div>
          </dl>
        </section>

        {activity ? <ProfileActivity activity={activity} /> : null}

        {person.id !== me.id ? (
          <section className="card fc-profile-card" aria-labelledby="fc-letters">
            <h2 id="fc-letters">Letters between you</h2>
            {letters.length > 0 ? (
              <div className="fc-letters">
                {letters.map(({ direction, letter }) => (
                  <article className="fc-letter" key={letter.id}>
                    <div className="fc-letter-route">
                      {direction === 'from' ? `From ${person.name}` : `To ${person.name}`}
                      {' · '}
                      {postDay(letter.sent_at)}
                    </div>
                    <FamilyLetterPreview
                      letter={letter}
                      from={direction === 'from' ? person.name : me.name}
                    />
                    {letter.voice ? (
                      <audio
                        className="fc-letter-voice"
                        controls
                        preload="none"
                        aria-label={`${direction === 'from' ? person.name : 'Your'} voice · ${voiceLength(letter.voice.seconds)}`}
                        src={`/api/media/${letter.voice.media_id}`}
                      />
                    ) : null}
                  </article>
                ))}
              </div>
            ) : (
              <p className="fc-empty">—</p>
            )}
          </section>
        ) : null}
      </div>
    </main>
  );
}

export function FamilyLetterPreview({ letter, from }: { letter: Letter | OutboxLetter; from: string }) {
  const layers = letterLayers(letter);
  const objects = letter.objects?.objects ?? [];
  const positionedTexts = positionedTextReadingOrder(objects);
  const texts = positionedTexts.length ? positionedTexts.map((object) => object.text)
    : layers.text ? [layers.text] : [];
  const stamps = [...layers.stamps, ...objects.filter((object) => object.type === 'stamp')];
  const hasDrawing = layers.inkLines.length > 0;
  if (!hasDrawing && texts.length === 0 && stamps.length === 0) return null;
  return (
    <div className="fc-letter-preview">
      {hasDrawing ? (
        <div className="fc-letter-art">
          <LayeredLetter letter={letter} from={from} className="fc-letter-body" />
        </div>
      ) : null}
      {texts.length > 0 || stamps.length > 0 ? (
        <div className="fc-letter-copy">
          {texts.map((text, index) => <p key={index}>{text}</p>)}
          {stamps.length > 0 ? (
            <div className="fc-letter-stamps" aria-hidden="true">
              {stamps.map((stamp, index) => <span key={index}>{stamp.g}</span>)}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ProfileActivity({ activity }: { activity: ActivityPerson }) {
  const week = activity.weeks.at(-1);
  const lines = week
    ? [
        week.reviews ? `${week.reviews} memory ${week.reviews === 1 ? 'card' : 'cards'} this week` : null,
        week.letters ? `${week.letters} ${week.letters === 1 ? 'letter' : 'letters'} sent this week` : null,
        week.map ? `${week.map} Map ${week.map === 1 ? 'change' : 'changes'} this week` : null,
        week.other ? `${week.other} other ${houseWords().house.bare} ${week.other === 1 ? 'change' : 'changes'} this week` : null,
      ].filter((line): line is string => line !== null)
    : [];

  return (
    <section className="card fc-profile-card fc-activity" aria-labelledby="fc-activity">
      <h2 id="fc-activity">What I’ve been up to</h2>
      {lines.length ? <ul className="fc-activity-list">{lines.map((line) => <li key={line}>{line}</li>)}</ul> : (
        <p className="fc-empty">Nothing to count here this week.</p>
      )}
    </section>
  );
}

export function formatJoined(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
}
