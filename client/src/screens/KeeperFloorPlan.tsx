import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactElement, type RefObject } from 'react';
import { api, type MapMapping, type MapPlanAreas, type MapPlanRoom, type MapRoomCrop } from '../api.ts';
import { MAP_PLAN } from '../../../server/modules/map/plan.ts';
import { prepareFloorPlan } from './floor-plan-image.ts';
import { MAP_HOUSE_BOX, houseCanvasStyle } from './map-house.ts';

type Floor = 1 | 2;
type Point = { x: number; y: number };
export type RoomDraft = MapRoomCrop & { id: string | null; label: string; ha_area: string | null; dirty: boolean };
type Corner = 'nw' | 'ne' | 'sw' | 'se';
type Drag =
  | { kind: 'draw'; pointerId: number; from: Point; box: null }
  // `from` is the corner that stays; `grip` is how far from the moving corner its handle was pressed.
  | { kind: 'corner'; pointerId: number; from: Point; grip: Point; box: MapRoomCrop }
  | { kind: 'move'; pointerId: number; from: Point; box: MapRoomCrop };

const CORNERS: readonly Corner[] = ['nw', 'ne', 'sw', 'se'];
const CORNER_WORDS: Record<Corner, string> = { nw: 'top left', ne: 'top right', sw: 'bottom left', se: 'bottom right' };
/** The smallest box worth keeping (server/modules/map/floor-plan.ts refuses a smaller one). */
export const MIN_ROOM_SIDE = 24;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const tidy = (value: number) => Math.round(value * 10) / 10;

/** A screen point in canvas pixels. A drag may leave the board, so it is not held to the house here. */
export function planPoint(bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, clientX: number, clientY: number): Point {
  const box = MAP_HOUSE_BOX;
  const share = (at: number, start: number, length: number) => (length > 0 ? (at - start) / length : 0);
  return { x: box.x + share(clientX, bounds.left, bounds.width) * box.w, y: box.y + share(clientY, bounds.top, bounds.height) * box.h };
}

const onHouse = ({ x, y }: Point): Point => ({
  x: clamp(x, MAP_HOUSE_BOX.x, MAP_HOUSE_BOX.x + MAP_HOUSE_BOX.w),
  y: clamp(y, MAP_HOUSE_BOX.y, MAP_HOUSE_BOX.y + MAP_HOUSE_BOX.h),
});

export function boxBetween(a: Point, b: Point): MapRoomCrop {
  return { x: tidy(Math.min(a.x, b.x)), y: tidy(Math.min(a.y, b.y)), w: tidy(Math.abs(a.x - b.x)), h: tidy(Math.abs(a.y - b.y)) };
}

export function movedBox(box: MapRoomCrop, dx: number, dy: number): MapRoomCrop {
  const house = MAP_HOUSE_BOX;
  return { ...box, x: tidy(clamp(box.x + dx, house.x, house.x + house.w - box.w)), y: tidy(clamp(box.y + dy, house.y, house.y + house.h - box.h)) };
}

/** An arrow key moves the box; with Shift it moves the bottom right corner instead. */
export function keyedBox(box: MapRoomCrop, key: string, resize: boolean): MapRoomCrop | null {
  const [dx, dy] = key === 'ArrowLeft' ? [-5, 0] : key === 'ArrowRight' ? [5, 0] : key === 'ArrowUp' ? [0, -5] : key === 'ArrowDown' ? [0, 5] : [0, 0];
  if (!dx && !dy) return null;
  if (!resize) return movedBox(box, dx, dy);
  const house = MAP_HOUSE_BOX;
  return {
    ...box,
    w: tidy(clamp(box.w + dx, MIN_ROOM_SIDE, house.x + house.w - box.x)),
    h: tidy(clamp(box.h + dy, MIN_ROOM_SIDE, house.y + house.h - box.y)),
  };
}

const cornerPoint = (box: MapRoomCrop, corner: Corner): Point => ({
  x: corner === 'nw' || corner === 'sw' ? box.x : box.x + box.w,
  y: corner === 'nw' || corner === 'ne' ? box.y : box.y + box.h,
});
const OPPOSITE: Record<Corner, Corner> = { nw: 'se', ne: 'sw', sw: 'ne', se: 'nw' };

const boxStyle = ({ x, y, w, h }: MapRoomCrop): CSSProperties => ({
  left: `${x / MAP_PLAN.canvas.width * 100}%`,
  top: `${y / MAP_PLAN.canvas.height * 100}%`,
  width: `${w / MAP_PLAN.canvas.width * 100}%`,
  height: `${h / MAP_PLAN.canvas.height * 100}%`,
});

/** The uploaded picture where the family Map draws its ink. */
export function PlanPicture({ url, alt }: { url: string; alt: string }): ReactElement {
  return <img className="kd-plan-picture" src={url} alt={alt} style={boxStyle(MAP_HOUSE_BOX)} draggable={false} />;
}

const floorWords = (floor: Floor) => (floor === 1 ? 'first floor' : 'second floor');
const words = (error: unknown) => (error instanceof Error ? error.message : 'The house did not answer.');

export function savedWords(label: string, placed: number, kept = 0): string {
  const saved = placed === 0 ? `${label} is saved.` : `${label} is saved, with ${placed} ${placed === 1 ? 'device' : 'devices'} from Home Assistant in it.`;
  if (kept === 0) return saved;
  return `${saved} ${kept} ${kept === 1 ? 'device' : 'devices'} you placed on the earlier map ${kept === 1 ? 'waits' : 'wait'} for a spot below.`;
}

/** What a press at `at` takes hold of: a corner, a whole box, or the start of a new one. */
export function heldBox(pointerId: number, at: Point, box: MapRoomCrop | null, corner?: Corner): Drag {
  if (!box) return { kind: 'draw', pointerId, from: onHouse(at), box: null };
  if (!corner) return { kind: 'move', pointerId, from: at, box };
  const moving = cornerPoint(box, corner);
  return { kind: 'corner', pointerId, from: cornerPoint(box, OPPOSITE[corner]), grip: { x: at.x - moving.x, y: at.y - moving.y }, box };
}

/** What the box becomes as the pointer moves: null while a new box is too small to be a drag. */
export function draggedBox(held: Drag, at: Point): MapRoomCrop | null {
  if (held.kind === 'move') return movedBox(held.box, at.x - held.from.x, at.y - held.from.y);
  if (held.kind === 'corner') {
    return boxBetween(held.from, onHouse({ x: at.x - held.grip.x, y: at.y - held.grip.y }));
  }
  const box = boxBetween(held.from, onHouse(at));
  return box.w > 4 || box.h > 4 ? box : null;
}

/** Add the house's own floor plan and box its rooms. Devices are placed on the board below it (KeeperMap.tsx). */
export function KeeperFloorPlan({ mapping, floor, onFloor, onMapping, leave }: {
  mapping: MapMapping;
  floor: Floor;
  onFloor: (floor: Floor) => void;
  onMapping: (mapping: MapMapping) => void;
  /** Filled in here, asked by the device board before it turns to the other floor. */
  leave?: RefObject<(() => boolean) | null>;
}): ReactElement {
  const picture = mapping.planPictures?.find((candidate) => candidate.floor === floor);
  const rooms = mapping.planRooms?.filter((room) => room.floor === floor) ?? [];
  const uploaded = Boolean(mapping.planPictures);
  const [draft, setDraft] = useState<RoomDraft | null>(null);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [asking, setAsking] = useState<'picture' | 'room' | null>(null);
  const [areas, setAreas] = useState<MapPlanAreas | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const drag = useRef<Drag | null>(null);

  useEffect(() => {
    if (!uploaded) return;
    let live = true;
    api.mapPlanAreas().then(
      (answer) => { if (live) setAreas(answer); },
      () => { if (live) setAreas({ connected: false, areas: [] }); },
    );
    return () => { live = false; };
  }, [uploaded]);

  useEffect(() => {
    setDraft(null);
    setAsking(null);
  }, [floor]);

  async function run(doing: string, work: () => Promise<string>) {
    if (busy) return;
    setBusy(doing);
    setNotice('');
    setAsking(null);
    try {
      setNotice(await work());
    } catch (error) {
      setNotice(words(error));
    } finally {
      setBusy('');
    }
  }

  const sendPicture = (source: Blob, turn: boolean) => run(turn ? 'Turning the picture…' : 'Inking the picture…', async () => {
    const { picture: plain, ink } = await prepareFloorPlan(source, turn);
    onMapping(await api.uploadMapPlan(floor, plain, ink));
    return turn ? 'The picture is turned.' : `The ${floorWords(floor)} has its picture. Now drag a box across each room.`;
  });

  const turnPicture = () => run('Turning the picture…', async () => {
    const answer = await fetch(picture!.url, { credentials: 'same-origin' });
    if (!answer.ok) throw new Error('The picture could not be read back.');
    const { picture: plain, ink } = await prepareFloorPlan(await answer.blob(), true);
    onMapping(await api.uploadMapPlan(floor, plain, ink));
    return 'The picture is turned.';
  });

  const removePicture = () => run('Removing the picture…', async () => {
    onMapping(await api.removeMapPlan(floor));
    setDraft(null);
    return 'The picture is off the Map. Its rooms are kept for when you add one again.';
  });

  const saveRoom = () => run('Saving the room…', async () => {
    const { id, label, x, y, w, h, ha_area } = draft!;
    const room = { label: label.trim(), x, y, w, h, ha_area };
    const saved = id === null ? await api.addMapPlanRoom({ floor, ...room }) : await api.updateMapPlanRoom(id, room);
    onMapping(saved.mapping);
    setDraft(null);
    return savedWords(room.label, saved.placed, saved.kept);
  });

  const deleteRoom = () => run('Deleting the room…', async () => {
    const { id, label } = draft!;
    onMapping((await api.removeMapPlanRoom(id!)).mapping);
    setDraft(null);
    return `${label} is gone. Its devices wait for a spot.`;
  });

  const edit = (change: Partial<RoomDraft>) => setDraft((current) => (current ? { ...current, ...change, dirty: true } : current));
  const blank = (box: MapRoomCrop): RoomDraft => ({ ...box, id: null, label: '', ha_area: null, dirty: true });

  /** An unsaved room is never dropped by a tap somewhere else. */
  function mayLeaveDraft(): boolean {
    if (!draft?.dirty) return true;
    setNotice('Save this room or cancel it first.');
    return false;
  }

  useEffect(() => {
    if (!leave) return;
    leave.current = mayLeaveDraft;
    return () => { leave.current = null; };
  });

  function begin(event: PointerEvent<HTMLElement>, box: MapRoomCrop | null, corner?: Corner) {
    if (event.button !== 0 || busy) return;
    const board = event.currentTarget.closest<HTMLElement>('.kd-plan-board');
    if (!board) return;
    const at = planPoint(board.getBoundingClientRect(), event.clientX, event.clientY);
    event.preventDefault();
    event.stopPropagation();
    try { board.setPointerCapture(event.pointerId); } catch { /* the board still hears the moves over it */ }
    drag.current = heldBox(event.pointerId, at, box, corner);
  }

  function move(event: PointerEvent<HTMLElement>) {
    const held = drag.current;
    if (!held || held.pointerId !== event.pointerId) return;
    const at = planPoint(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY);
    const box = draggedBox(held, at);
    if (held.kind === 'draw') {
      // Drawn back to where it began, a new box is no box.
      setDraft((current) => (!box ? null : current?.id === null ? { ...current, ...box } : blank(box)));
      return;
    }
    // A press that never leaves its place is a tap, not an edit; one that comes back is followed back.
    setDraft((current) => (!current || !box || (box.x === current.x && box.y === current.y && box.w === current.w && box.h === current.h)
      ? current : { ...current, ...box, dirty: true }));
  }

  function end(event: PointerEvent<HTMLElement>) {
    const held = drag.current;
    if (!held || held.pointerId !== event.pointerId) return;
    drag.current = null;
    if (held.kind === 'move') return;
    setDraft((current) => {
      if (!current || (current.w >= MIN_ROOM_SIDE && current.h >= MIN_ROOM_SIDE)) return current;
      // A slip of the finger is not a room; a corner dragged too far goes back.
      return held.kind === 'corner' ? { ...current, ...held.box } : null;
    });
  }

  function nudge(event: KeyboardEvent<HTMLElement>) {
    if (!draft || busy) return;
    const box = keyedBox(draft, event.key, event.shiftKey);
    if (!box) return;
    event.preventDefault();
    edit(box);
  }

  const open = (room: MapPlanRoom) => {
    if (draft?.id === room.id) return true;
    if (!mayLeaveDraft()) return false;
    setNotice('');
    setAsking(null);
    setDraft({ id: room.id, label: room.label, ha_area: room.ha_area, x: room.x, y: room.y, w: room.w, h: room.h, dirty: false });
    return true;
  };

  const addByHand = () => {
    if (!mayLeaveDraft()) return;
    const { x, y, w, h } = MAP_HOUSE_BOX;
    setDraft(blank({ x: tidy(x + w * .35), y: tidy(y + h * .35), w: tidy(w * .3), h: tidy(h * .3) }));
  };

  const taken = new Set(mapping.planRooms?.filter((room) => room.id !== draft?.id).map((room) => room.ha_area));
  const areaKnown = !draft?.ha_area || areas?.areas.some((area) => area.id === draft.ha_area);

  return (
    <section className="card kd-card kd-plan" aria-labelledby="kd-plan-heading">
      <div className="kd-card-title">
        <div>
          <p className="label">Your own house</p>
          <h2 id="kd-plan-heading">{picture ? `Your ${floorWords(floor)}` : `Add your ${floorWords(floor)}`}</h2>
        </div>
        <div className="kd-map-floor-picker kd-plan-floors" role="group" aria-label="Floor plan floor">
          {([1, 2] as const).map((each) => (
            <button key={each} type="button" aria-pressed={floor === each} disabled={Boolean(busy)}
              onClick={() => { if (each !== floor && mayLeaveDraft()) onFloor(each); }}>
              {each === 1 ? 'First floor' : 'Second floor'}
            </button>
          ))}
        </div>
      </div>
      <p className="kd-notice" role="status" aria-live="polite">{busy || notice}</p>
      <input
        ref={file}
        className="kd-plan-file"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-label={`Choose a picture of the ${floorWords(floor)}`}
        tabIndex={-1}
        onChange={(event) => {
          const input = event.currentTarget;
          const chosen = input.files?.[0];
          input.value = '';
          if (chosen) void sendPicture(chosen, false);
        }}
      />

      <div className={`kd-plan-grid${picture ? '' : ' is-empty'}`}>
        {picture ? (
          <div
            className="kd-map-plan kd-plan-board"
            style={{ aspectRatio: `${MAP_HOUSE_BOX.w} / ${MAP_HOUSE_BOX.h}` }}
            onPointerDown={(event) => { if (mayLeaveDraft()) { setDraft(null); begin(event, null); } }}
            onPointerMove={move}
            onPointerUp={(event) => { move(event); end(event); }}
            onPointerCancel={end}
          >
            <div className="kd-map-plan-canvas" style={houseCanvasStyle(MAP_PLAN.canvas)}>
              <PlanPicture url={picture.url} alt={`Your ${floorWords(floor)} plan`} />
              {rooms.filter((room) => room.id !== draft?.id).map((room) => (
                <button key={room.id} type="button" className="kd-plan-room" style={boxStyle(room)} data-plan-room={room.id}
                  aria-label={`Edit ${room.label}`} disabled={Boolean(busy)}
                  onPointerDown={(event) => { event.stopPropagation(); if (open(room)) begin(event, room); }}
                  onClick={() => { open(room); }}>
                  <span>{room.label}</span>
                </button>
              ))}
              {draft ? (
                <div className="kd-plan-room is-picked" style={boxStyle(draft)} data-plan-draft="" tabIndex={0} role="group"
                  aria-label={`${draft.label || 'New room'} box. Arrow keys move it, Shift and arrow keys resize it`}
                  onKeyDown={nudge}
                  onPointerDown={(event) => begin(event, draft)}>
                  <span>{draft.label || 'New room'}</span>
                  {CORNERS.map((corner) => (
                    <span key={corner} className={`kd-plan-corner is-${corner}`} title={`Drag the ${CORNER_WORDS[corner]} corner`} data-plan-corner={corner}
                      onPointerDown={(event) => begin(event, draft, corner)} />
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="kd-plan-side">
          <h3>1. Add your floor plan</h3>
          <p>PNG, JPG or WebP, one picture for each floor. A photo of a drawing works.</p>
          {uploaded ? null : (
            <p>The first picture replaces the sample house on the Map. Devices you already placed wait in the list below until
              they have a new spot. Remove the picture and the old house comes back as it was.</p>
          )}
          <div className="kd-actions">
            <button type="button" className={`kd-button btn ${picture ? 'btn-quiet' : 'kd-button-primary'}`} disabled={Boolean(busy)} onClick={() => file.current?.click()}>
              {picture ? 'Replace picture' : 'Choose a picture'}
            </button>
            {picture ? (
              <>
                <button type="button" className="kd-button btn btn-quiet" disabled={Boolean(busy) || rooms.length > 0} onClick={() => void turnPicture()}>Turn 90°</button>
                <button type="button" className="kd-button btn btn-quiet" disabled={Boolean(busy)} onClick={() => setAsking('picture')}>Remove</button>
              </>
            ) : null}
          </div>
          {picture && rooms.length > 0 ? <p className="kd-plan-hint">You can only turn the picture before you draw rooms on it.</p> : null}
          {asking === 'picture' ? (
            <div className="kd-plan-ask" role="group" aria-label="Remove the picture">
              <p>Take this picture off the Map? Your rooms and device spots are kept.</p>
              <div className="kd-actions">
                <button type="button" className="kd-button btn btn-quiet btn-danger" onClick={() => void removePicture()}>Remove picture</button>
                <button type="button" className="kd-button btn btn-quiet" onClick={() => setAsking(null)}>Keep it</button>
              </div>
            </div>
          ) : null}

          {picture ? (
            <>
              <h3>2. Draw a box around each room</h3>
              {draft ? (
                <form className="kd-plan-form" onSubmit={(event) => { event.preventDefault(); void saveRoom(); }}>
                  <label className="kd-field">
                    <span>Room name</span>
                    <input value={draft.label} maxLength={40} required disabled={Boolean(busy)}
                      onChange={(event) => { const label = event.currentTarget.value; edit({ label }); }} />
                  </label>
                  <label className="kd-field">
                    <span>Home Assistant area</span>
                    <select value={draft.ha_area ?? ''} disabled={Boolean(busy) || !areas?.connected}
                      onChange={(event) => {
                        const id = event.currentTarget.value || null;
                        const name = areas?.areas.find((area) => area.id === id)?.name;
                        edit({ ha_area: id, ...(name && !draft.label.trim() ? { label: name.slice(0, 40) } : {}) });
                      }}>
                      <option value="">None</option>
                      {areaKnown ? null : <option value={draft.ha_area!}>{draft.ha_area}</option>}
                      {areas?.areas.map((area) => (
                        <option key={area.id} value={area.id} disabled={taken.has(area.id)}>
                          {area.name} ({area.devices} {area.devices === 1 ? 'device' : 'devices'})
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="kd-plan-hint">
                    {!areas ? 'Asking Home Assistant for its areas…'
                      : areas.connected ? 'Devices in this area start in this room when you save.'
                      : 'Home Assistant is not answering, so its areas are not listed. You can add one later.'}
                  </p>
                  <div className="kd-actions">
                    {draft.id ? <button type="button" className="kd-button btn btn-quiet" disabled={Boolean(busy)} onClick={() => setAsking('room')}>Delete room</button> : null}
                    <button type="button" className="kd-button btn btn-quiet" disabled={Boolean(busy)} onClick={() => { setDraft(null); setNotice(''); setAsking(null); }}>Cancel</button>
                    <button type="submit" className="kd-button kd-button-primary btn" disabled={Boolean(busy) || !draft.label.trim()}>Save room</button>
                  </div>
                  {asking === 'room' ? (
                    <div className="kd-plan-ask" role="group" aria-label="Delete the room">
                      <p>Delete {draft.label}? Its devices go back to waiting for a spot.</p>
                      <div className="kd-actions">
                        <button type="button" className="kd-button btn btn-quiet btn-danger" onClick={() => void deleteRoom()}>Delete it</button>
                        <button type="button" className="kd-button btn btn-quiet" onClick={() => setAsking(null)}>Keep it</button>
                      </div>
                    </div>
                  ) : null}
                </form>
              ) : (
                <>
                  <p>Drag across a room to draw its box, then name it. Tap a box to change it.</p>
                  <button type="button" className="kd-button btn btn-quiet" disabled={Boolean(busy)} onClick={addByHand}>Add a box without dragging</button>
                </>
              )}
              <p className="kd-plan-hint">{rooms.length === 0 ? 'No rooms on this floor yet.' : `${rooms.length} ${rooms.length === 1 ? 'room' : 'rooms'} on this floor. Place your devices below.`}</p>
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
