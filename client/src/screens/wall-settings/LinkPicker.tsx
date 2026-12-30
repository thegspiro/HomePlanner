/**
 * The Link picker (people linking, plan 2026-12-21, Task 3; approved mockup var/mockup-people-linking.html,
 * frames B, B2 and C): every named Immich person as a face, under its server's name when the house has more than
 * one server, leaving out the faces already linked to this member. One tap links a free face; a face linked to
 * someone else says so, and tapping it asks before moving it. The section holds the state (FacesSection.tsx);
 * this draws it.
 */
import { useEffect, useRef } from 'react';
import type { FacesPage } from './faces-api.ts';
import { BackButton, Ring } from './faces-parts.tsx';

type Person = FacesPage['people'][number];
export type LibraryFace = FacesPage['library'][number];

/** The faces this member may link, in the page's order, grouped by server (one group, unnamed, in a one-server house). */
function groups(page: FacesPage, person: Person): { server: string; serverName: string; faces: LibraryFace[] }[] {
  const out: { server: string; serverName: string; faces: LibraryFace[] }[] = [];
  for (const face of page.library) {
    if (face.linkedTo?.userId === person.id) continue;
    const group = out.find((entry) => entry.server === face.server);
    if (group) group.faces.push(face);
    else out.push({ server: face.server, serverName: face.serverName, faces: [face] });
  }
  return out;
}

/** Frame C: "Move to <member>?" over the picker. */
function MoveConfirm({ person, face, multiServer, busy, onMove, onKeep }: {
  person: Person;
  face: LibraryFace;
  multiServer: boolean;
  busy: boolean;
  onMove: () => void;
  onKeep: () => void;
}) {
  const holder = face.linkedTo?.name ?? '';
  // A native modal <dialog>: the browser draws it in the top layer (above the phone bar) and makes the picker behind
  // it inert, so Tab cannot reach a face there. The safe answer takes focus once it is open; Escape (the dialog's
  // cancel) means it too. When it closes, focus goes back to the face that opened it, if that face is still there.
  const box = useRef<HTMLDialogElement | null>(null);
  const keep = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const dialog = box.current;
    if (!dialog) return undefined;
    if (!dialog.open) dialog.showModal();
    keep.current?.focus();
    const opener = face.id;
    // The picker the dialog sits in, held now: once React removes the dialog it has no parent.
    const picker = dialog.parentElement;
    return () => {
      if (dialog.open) dialog.close();
      const tile = [...(picker?.querySelectorAll<HTMLElement>('[data-link-choice]') ?? [])]
        .find((node) => node.getAttribute('data-link-choice') === opener);
      tile?.focus();
    };
  }, [face.id]);
  return (
    <dialog
      ref={box}
      className="wsf-scrim"
      role="alertdialog"
      aria-labelledby="wsf-move-title"
      onCancel={(event) => { event.preventDefault(); onKeep(); }}
    >
      <div className="wsf-card wsf-confirm">
        <div className="wsf-confirm-face">
          <Ring face={face.face} name={face.immichName} big />
          <span>{multiServer ? `${face.immichName} · ${face.serverName}` : face.immichName}</span>
        </div>
        <h2 id="wsf-move-title">{`Move to ${person.name}?`}</h2>
        <p>{`They are linked to ${holder} now. ${holder} will lose this link.`}</p>
        <button type="button" className="wsf-btn wsf-wide wsf-go" disabled={busy} onClick={onMove}>{`Move to ${person.name}`}</button>
        <button ref={keep} type="button" className="wsf-btn wsf-wide" onClick={onKeep}>{`Keep with ${holder}`}</button>
      </div>
    </dialog>
  );
}

export function LinkPicker({ person, page, busy, problem, moving, onPick, onMove, onKeep, onBack }: {
  person: Person;
  page: FacesPage;
  busy: boolean;
  problem: string | null;
  /** The face held by someone else that the parent tapped: the confirm is open over the picker. */
  moving: LibraryFace | null;
  onPick: (face: LibraryFace) => void;
  onMove: () => void;
  onKeep: () => void;
  onBack: () => void;
}) {
  const offered = groups(page, person);
  const note = page.library.length === 0
    ? (page.library_connected ? 'The photo library knows no faces by name yet.' : 'The photo library is not connected, so it has no faces to choose from.')
    : offered.length === 0 ? 'Nobody left to link. Name more people in Immich and they show up here.' : null;
  return (
    <section className="wsf" aria-label={`Link to ${person.name}`}>
      <div className="wsf-bar">
        <BackButton label="Back to Faces" onBack={onBack} />
        <div className="wsf-title"><h1>{`Link to ${person.name}`}</h1><p>from Immich</p></div>
      </div>
      {note ? (
        <div className="wsf-card"><p className="wsf-note">{note}</p></div>
      ) : offered.map((group) => (
        <div key={group.server} className="wsf-card">
          {page.multiServer ? <p className="wsf-label">{group.serverName}</p> : null}
          <div className="wsf-library">
            {group.faces.map((face) => (
              <button key={face.id} type="button" disabled={busy} data-link-choice={face.id} onClick={() => onPick(face)}>
                <Ring face={face.face} name={face.immichName} />
                <b>{face.immichName}</b>
                {face.linkedTo ? <span className="wsf-linked">{`Linked to ${face.linkedTo.name}`}</span> : null}
              </button>
            ))}
          </div>
        </div>
      ))}
      {problem ? <p className="wsf-names-problem wsf-picker-problem" role="alert">{problem}</p> : null}
      {moving ? <MoveConfirm person={person} face={moving} multiServer={page.multiServer} busy={busy} onMove={onMove} onKeep={onKeep} /> : null}
    </section>
  );
}
