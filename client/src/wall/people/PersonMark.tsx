/**
 * The person mark (run ISA wall-kit F1, ISC-10): the one
 * component that draws a family member wherever the wall shows a person. It
 * stands in a girl's progress ring on the home board (TasksCard), beside each
 * name in FAMILY's Remembrall rows (WallFamily), and in each ring an event's
 * row wears (EventPeople, through FaceRing).
 *
 * `face` is the wall address of the face a parent chose for this person (a
 * crop served by the faces read, lane C). Left out, it is the face the wall's
 * panel names for them (`useWallPerson` in faces.tsx). With a face it draws
 * that picture; with none, or once the face fails to load, it draws what it
 * drew before a face was chosen: in a progress ring her letter, as the ring
 * drew it; in a FAMILY row the person in a gold ring with their letter, in
 * place of the avatar's own glyph, which the Pi cannot draw; on an event, the
 * gold ring with their letter. A person the wall's panel does not name (an
 * older server) is drawn exactly as before: the letter, or the avatar.
 *
 * A face is never a Pensieve memory: test/wall-memories.test.tsx names this
 * file among the wall's pictures that are not memories, and it would move
 * lists if it ever drew a face cut from a photo of the day.
 */
import { useEffect, useState } from 'react';
import { Avatar } from '../../ui.tsx';
import { useWallPerson } from './faces.tsx';
import { FaceRing, type FaceRingSize } from './FaceRing.tsx';
import './people.css';

export type PersonMarkProps = (
  /** Inside a progress ring: the letter, as the ring drew it. */
  | { shape: 'ring'; id: string; initial: string }
  /** A row's avatar, as FAMILY drew it. */
  | { shape: 'avatar'; id: string; glyph: string }
  /** One of the gold rings an event's row wears, at the row's size. */
  | { shape: 'event'; id: string; size: FaceRingSize }
) & {
  /** The wall address of this person's chosen face; null draws the letter or glyph; left out, the panel's. */
  face?: string | null;
};

export function PersonMark(props: PersonMarkProps) {
  const person = useWallPerson(props.id);
  const [failed, setFailed] = useState<string | null>(null);
  const chosen = props.face !== undefined ? props.face : person?.face ?? null;
  useEffect(() => { setFailed(null); }, [person, chosen]);
  const face = chosen && chosen !== failed ? chosen : null;
  const picture = face ? (
    <img
      className="wall-person-face"
      data-person-face=""
      src={face}
      alt=""
      draggable={false}
      style={{ position: 'relative', width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }}
      onError={() => setFailed(face)}
    />
  ) : null;
  if (props.shape === 'event') return person ? <FaceRing person={person} size={props.size} picture={picture} /> : null;
  if (props.shape === 'avatar') {
    if (person) return <FaceRing person={person} size="avatar" picture={picture} />;
    return picture ?? <Avatar glyph={props.glyph} />;
  }
  if (!picture) return <i>{props.initial}</i>;
  return person
    ? <span className="wall-ring-pic" role="img" aria-label={person.name}>{picture}</span>
    : <span className="wall-ring-pic">{picture}</span>;
}
