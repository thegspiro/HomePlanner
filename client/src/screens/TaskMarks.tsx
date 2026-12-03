/**
 * The task lists' two marks (run ISA wall-kit F8: ISC-70, ISC-120), drawn the
 * same on the phone, the desk and the kitchen wall, where the Pi has no emoji font:
 *
 *   TaskPictureMark  a task's painted picture from the kit (`task/<key>.svg`, kit.ts), the key decided by
 *                    shared/tasks-pictures.ts from what the task stores: a key draws itself, an old glyph
 *                    its key, anything else the painted fallback `any`. A file that fails to load falls back
 *                    to `any` too, and only if that fails as well is nothing drawn: never a glyph.
 *   TaskPersonMark   a person in a gold ring: the face a parent chose (PersonMark), else her letter.
 *
 * The picture is the kit's file at the size asked, so a list can hold the youngest girls' pictures at
 * 96 px or more (ISC-74). It asks for its file at low priority, which also keeps a page rendered on the
 * server from preloading every task's picture. No inline style: the tasks screens hold none (tasks-ui).
 */
import { useState } from 'react';
import { taskPicture, TASK_PICTURE_FALLBACK } from '../../../shared/tasks-pictures.ts';
import { kitPicture } from '../wall/kit/kit.ts';
import { PersonMark } from '../wall/people/PersonMark.tsx';
import './tasks-wall-list.css';

export type TaskPictureMarkProps = {
  /** What the task stores (a key, or an older glyph). */
  picture: string | null | undefined;
  /** The task's name: an old generic glyph draws the keyword pick of it. */
  name: string;
  /** Its width and height in CSS px. */
  size: number;
  /** The cream card (default) or the jewel ground. */
  on?: 'card' | 'ground';
  /** True: the picture fills its parent's box (an older picture box sized by CSS), not `size`. */
  fill?: boolean;
};

export function TaskPictureMark({ picture, name, size, on = 'card', fill = false }: TaskPictureMarkProps) {
  const key = taskPicture(picture, name);
  const [failed, setFailed] = useState<string[]>([]);
  const drawn = [key, TASK_PICTURE_FALLBACK].map((each) => kitPicture('task', each, on)).find((each) => each && !failed.includes(each.src)) ?? null;
  return (
    <span className="tasks-kit-picture" data-task-picture={key} data-fill={fill ? '' : undefined} aria-hidden="true">
      {drawn ? <img className="tasks-kit-img" src={drawn.src} alt={drawn.label} width={size} height={size} draggable={false} fetchPriority="low"
        onError={() => setFailed((was) => [...was, drawn.src])} /> : null}
    </span>
  );
}

/** The sizes a person's mark is drawn at (tasks-wall-list.css holds one rule for each). */
export type TaskPersonSize = 40 | 48 | 56 | 84 | 96 | 236;

/** A person's mark in a gold ring, `size` px across: her chosen face, or her first letter. */
export function TaskPersonMark({ id, name, size }: { id: string; name: string; size: TaskPersonSize }) {
  return (
    <span className="tasks-person-mark" data-person={id} data-size={size} role="img" aria-label={name}>
      <PersonMark shape="ring" id={id} initial={(name.trim()[0] ?? '?').toUpperCase()} />
    </span>
  );
}
