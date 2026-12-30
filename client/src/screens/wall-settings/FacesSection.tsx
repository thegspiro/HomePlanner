/**
 * The parents' wall settings, the faces: each person's photo and the names a title may call them (run ISA wall-kit, ISC-11, ISC-12):
 * lane C's file, one section of /wall-settings (WallSettings.tsx). A parent
 * signed in on a phone sets it here; nothing in it is reachable from the wall.
 *
 * The approved mockup (beats-9-parents.html, screens 7 and 8): the family in a
 * card, each in a gold ring with "Photo" or "Letter" in words and a Choose or
 * Change button; Choose opens the faces the photo library already knows, one
 * tap picks one, and "Use the letter" goes back. One line under each person,
 * added on 2026-11-22, holds the names a title may call them
 * (their first name, which always counts, and nicknames), typed and saved on
 * that line.
 *
 * This is a phone page, outside the wall's files, so it draws the faces
 * themselves, from the family's own signed-in face route.
 */
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api.ts';
import { createAnswerOrder } from '../../answer-order.ts';
import type { WallSettingsSectionProps } from './sections.ts';
import { facesApi, lineFromNames, namesFromLine, type FacesPage } from './faces-api.ts';
import { BackButton, Ring } from './faces-parts.tsx';
import { LinkPicker, type LibraryFace } from './LinkPicker.tsx';
import './faces.css';

export const READY: boolean = true;

type Person = FacesPage['people'][number];

function message(error: unknown): string {
  return error instanceof ApiError || error instanceof Error ? error.message : 'That did not save. Try again.';
}

/** One person's line of names: typed, then saved on its own button. */
export function NamesLine({ person, busy, onSave }: { person: Person; busy: boolean; onSave: (line: string) => Promise<string | null> }) {
  const saved = lineFromNames(person.names);
  const [draft, setDraft] = useState(saved);
  const [problem, setProblem] = useState<string | null>(null);
  const prevSaved = useRef(saved);
  const editedWhileSaving = useRef(false);
  const savingRef = useRef(false);
  useEffect(() => {
    const prev = prevSaved.current;
    prevSaved.current = saved;
    setDraft((current) => {
      if (editedWhileSaving.current) return current;
      const trimmed = current.trim();
      return trimmed !== prev ? current : saved;
    });
  }, [saved]);
  const changed = draft.trim() !== saved;
  const inputId = `wsf-names-${person.id}`;
  return (
    <form
      className="wsf-names"
      onSubmit={(event) => {
        event.preventDefault();
        const line = draft;
        savingRef.current = true;
        editedWhileSaving.current = false;
        void onSave(line).then((refused) => {
          savingRef.current = false;
          setProblem(refused);
        });
      }}
    >
      <label htmlFor={inputId}>Goes by</label>
      <input
        id={inputId}
        type="text"
        value={draft}
        autoComplete="off"
        autoCapitalize="words"
        spellCheck={false}
        aria-describedby={`${inputId}-help`}
        onChange={(event) => {
          if (savingRef.current) editedWhileSaving.current = true;
          const value = event.currentTarget.value;
          setDraft(value);
          setProblem(null);
        }}
      />
      <button type="submit" className="wsf-btn" disabled={busy || !changed}>Save</button>
      <p id={`${inputId}-help`} className={problem ? 'wsf-names-problem' : 'wsf-names-help'} role={problem ? 'alert' : undefined}>
        {problem ?? (person.first_name_only ? 'Their first name. Add nicknames with commas.' : 'Their first name always counts. Add nicknames after it, with commas.')}
      </p>
    </form>
  );
}

/** Screen 8: the faces the photo library knows, one tap to choose. */
export function Chooser({ person, page, busy, problem, onPick, onBack }: {
  person: Person;
  page: FacesPage;
  busy: boolean;
  problem: string | null;
  /** A face on one server (the same Immich id on two servers is two faces), or null for the letter. */
  onPick: (face: { server: string; personId: string } | null) => void;
  onBack: () => void;
}) {
  const isChosen = (face: FacesPage['library'][number]) => face.id === person.photo && face.server === person.server;
  const chosen = page.library.find(isChosen) ?? null;
  return (
    <section className="wsf" aria-label={`${person.name}'s face`}>
      <div className="wsf-bar">
        <BackButton label="Back to Faces" onBack={onBack} />
        <div className="wsf-title"><h1>{person.name}'s face</h1><p>from the photo library</p></div>
      </div>
      <div className="wsf-card">
        <p className="wsf-label">On the wall</p>
        <div className="wsf-preview">
          <Ring face={chosen?.face ?? null} name={person.name} big />
          <div><span>like this:</span><time>4:30 PM</time><b>{person.name}'s practice</b></div>
        </div>
      </div>
      <div className="wsf-card">
        <p className="wsf-label">Faces it knows <em>{page.library.length === 1 ? '1 person' : `${page.library.length} people`}</em></p>
        {page.library.length === 0 ? (
          <p className="wsf-note">{page.library_connected ? 'The photo library knows no faces by name yet.' : 'The photo library is not connected, so it has no faces to choose from.'}</p>
        ) : (
          <div className="wsf-library">
            {page.library.map((face) => {
              const on = isChosen(face);
              return (
                <button key={`${face.server}:${face.id}`} type="button" aria-pressed={on} disabled={busy} data-face-choice={face.id} onClick={() => { if (!on) onPick({ server: face.server, personId: face.id }); }}>
                  <Ring face={face.face} name={face.name} />
                  <b>{face.name}</b>
                  {page.multiServer ? <span className="wsf-server">{face.serverName}</span> : null}
                  {on ? <span className="wsf-chosen">chosen</span> : null}
                </button>
              );
            })}
          </div>
        )}
        <button type="button" className="wsf-btn wsf-wide" aria-pressed={person.photo === null} disabled={busy || person.photo === null} onClick={() => onPick(null)}>
          <Ring face={null} name={person.name} />
          {person.photo === null ? 'Showing the letter' : 'Use the letter'}
        </button>
        {problem ? <p className="wsf-names-problem" role="alert">{problem}</p> : null}
      </div>
      <p className="wsf-foot">Faces show only on the wall at home and to the family signed in.</p>
    </section>
  );
}

type Link = Person['links'][number];

/** A card's "In Immich" block: who this member is in Immich, each removable, and Link (approved mockup, frames A1, A2, D). */
export function ImmichLinks({ person, multiServer, busy, problem, onUnlink, onLink }: {
  person: Person;
  multiServer: boolean;
  busy: boolean;
  problem: string | null;
  onUnlink: (link: Link) => void;
  onLink: () => void;
}) {
  return (
    <div className="wsf-immich">
      <p className="wsf-immich-label">In Immich</p>
      {person.links.length === 0 ? (
        <p className="wsf-immich-none">{`Nobody is linked to ${person.name} yet.`}</p>
      ) : (
        <ul>
          {person.links.map((link) => (
            <li key={`${link.server}:${link.personId}`} className="wsf-link">
              <Ring face={link.face} name={link.immichName} />
              <span className="wsf-linkwho"><b>{link.immichName}</b>{multiServer ? <span>{link.serverName}</span> : null}</span>
              <button
                type="button"
                className="wsf-unlink"
                disabled={busy}
                aria-label={multiServer ? `Unlink ${link.immichName} on ${link.serverName} from ${person.name}` : `Unlink ${link.immichName} from ${person.name}`}
                onClick={() => onUnlink(link)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="wsf-btn wsf-linkbtn" disabled={busy} onClick={onLink}>Link</button>
      {problem ? <p className="wsf-names-problem wsf-immich-problem" role="alert">{problem}</p> : null}
    </div>
  );
}

export function FacesSection({ go }: WallSettingsSectionProps) {
  const [page, setPage] = useState<FacesPage | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pickProblem, setPickProblem] = useState<string | null>(null);
  /** The member whose Link picker is open, the face held by someone else waiting on the move confirm, and the picker's refusal. */
  const [linking, setLinking] = useState<string | null>(null);
  const [moving, setMoving] = useState<LibraryFace | null>(null);
  const [linkProblem, setLinkProblem] = useState<string | null>(null);
  /** An unlink the server refused, on the card it was asked from. */
  const [cardProblem, setCardProblem] = useState<{ userId: string; text: string } | null>(null);
  const order = useRef(createAnswerOrder()).current;
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  /** Every answer, read or write, lands through one order: an older answer never replaces a newer one. */
  const land = async (send: () => Promise<FacesPage>): Promise<string | null> => {
    const asked = order.ask();
    setBusy(true);
    try {
      const answer = await send();
      if (mounted.current && order.show(asked)) { setPage(answer); setFailed(null); }
      return null;
    } catch (error) {
      return message(error);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  useEffect(() => {
    void land(() => facesApi.page()).then((problem) => { if (problem && mounted.current) setFailed(problem); });
    // Read once, when the page opens; every change answers with the page itself.
  }, []);

  // A re-read page without the member whose picker was open closes the picker.
  useEffect(() => {
    if (page && linking && !page.people.some((entry) => entry.id === linking)) { setLinking(null); setMoving(null); setLinkProblem(null); }
  }, [page, linking]);

  /** A refused write leaves the page out of date (someone else got there first): read it again, keeping the refusal on screen. */
  const reread = () => { void land(() => facesApi.page()); };

  const linker = page && linking ? page.people.find((entry) => entry.id === linking) ?? null : null;
  if (page && linker) {
    const send = (face: LibraryFace, move: boolean) => {
      const userId = linker.id;
      const chosen = { server: face.server, personId: face.id };
      setMoving(null);
      setLinkProblem(null);
      void land(() => facesApi.link(userId, chosen, move)).then((problem) => {
        if (!mounted.current) return;
        setLinkProblem(problem);
        if (problem) reread();
      });
    };
    return (
      <LinkPicker
        person={linker}
        page={page}
        busy={busy}
        problem={linkProblem}
        moving={moving}
        onBack={() => { setLinking(null); setMoving(null); setLinkProblem(null); }}
        onPick={(face) => {
          if (face.linkedTo) { setLinkProblem(null); setMoving(face); } else send(face, false);
        }}
        onMove={() => { if (moving) send(moving, true); }}
        onKeep={() => setMoving(null)}
      />
    );
  }

  const person = page && choosing ? page.people.find((entry) => entry.id === choosing) ?? null : null;
  if (page && person) {
    return (
      <Chooser
        person={person}
        page={page}
        busy={busy}
        problem={pickProblem}
        onBack={() => { setChoosing(null); setPickProblem(null); }}
        onPick={(face) => {
          const userId = person.id;
          setPickProblem(null);
          void land(() => facesApi.choose(userId, face)).then((problem) => { if (mounted.current) setPickProblem(problem); });
        }}
      />
    );
  }

  return (
    <section className="wsf" aria-label="Faces">
      <div className="wsf-bar">
        <BackButton label="Back to the kitchen wall" onBack={() => go('/wall-settings')} />
        <div className="wsf-title"><h1>Faces</h1><p>on every event and list</p></div>
      </div>
      {!page ? (
        <p className="wsf-status" role="status">{failed ?? 'Opening the faces…'}</p>
      ) : (
        <div className="wsf-card">
          {page.people.map((entry) => (
            <div key={entry.id} className="wsf-person" data-face-person={entry.id}>
              <button type="button" className="wsf-row" disabled={busy} onClick={() => { setChoosing(entry.id); setPickProblem(null); }}>
                <Ring face={entry.face} name={entry.name} />
                <span className="wsf-who"><b>{entry.name}</b><span>{entry.photo ? 'Photo' : 'Letter'}</span></span>
                <span className="wsf-btn">{entry.photo ? 'Change' : 'Choose'}</span>
              </button>
              <NamesLine person={entry} busy={busy} onSave={(line) => land(() => facesApi.names(entry.id, namesFromLine(line)))} />
              <ImmichLinks
                person={entry}
                multiServer={page.multiServer}
                busy={busy}
                problem={cardProblem?.userId === entry.id ? cardProblem.text : null}
                onLink={() => { setLinking(entry.id); setMoving(null); setLinkProblem(null); setCardProblem(null); }}
                onUnlink={(link) => {
                  const userId = entry.id;
                  setCardProblem(null);
                  void land(() => facesApi.unlink(userId, link.server, link.personId)).then((problem) => {
                    if (mounted.current && problem) { setCardProblem({ userId, text: problem }); reread(); }
                  });
                }}
              />
            </div>
          ))}
        </div>
      )}
      {page && page.unlinkedCount > 0 ? (
        <p className="wsf-foot wsf-unlinked">{`Not linked yet: ${page.unlinkedCount === 1 ? '1 person' : `${page.unlinkedCount} people`} in Immich.`}</p>
      ) : null}
    </section>
  );
}
