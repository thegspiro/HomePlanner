import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { WallMap, wallMapCardAt, wallMapFloors } from '../client/src/wall/map/WallMap.tsx';
import type { MapLiveState, MapMapping, MapPanelBlock } from '../client/src/api.ts';
import { KeeperMapEditor, nearestRoomId } from '../client/src/screens/KeeperMap.tsx';
import { KeeperFloorPlan, MIN_ROOM_SIDE, boxBetween, draggedBox, heldBox, keyedBox, movedBox, planPoint, savedWords } from '../client/src/screens/KeeperFloorPlan.tsx';
import { MapPresentation, MapRoomFlapShell, uploadedRoomLabel } from '../client/src/screens/Map.tsx';
import { inkPixels, planPictureBox } from '../client/src/screens/floor-plan-image.ts';
import { MAP_HOUSE_BOX } from '../client/src/screens/map-house.ts';
import { layoutFloor, roomRect } from '../client/src/wall/map/marks.ts';
import { WallMapFloor } from '../client/src/wall/map/WallMapFloor.tsx';

const INK = '/api/panel/m/map/plan/abc';
const ROOMS = [
  { id: 'r-office', floor: 1 as const, label: 'Office', x: 150, y: 150, w: 320, h: 300, ha_area: 'office' },
  { id: 'r-den', floor: 1 as const, label: 'Television Room', x: 520, y: 150, w: 300, h: 300, ha_area: null },
];
const roomArt = Object.fromEntries(ROOMS.map(({ id, x, y, w, h }) => [id, { crop: { x, y, w, h }, art: INK, wholeFloor: true as const }]));
const floors = [
  { floor: 1 as const, rooms: ROOMS.map(({ id, label, x, y, w, h }) => ({ id, label, cx: (x + w / 2) / 10.67, cy: (y + h / 2) / 10.67, someone: true })) },
  { floor: 2 as const, rooms: [] },
];
const lamp = (id: string, x: number, y: number, room = 'r-office') => ({
  entity_id: `light.${id}`, kind: 'light' as const, room, floor: 1 as const, x, y, display_name: id, hero: 1 as const, room_x: null, room_y: null, state: 'on',
});
const state: MapPanelBlock = {
  floors, roomArt, housePlan: { 1: INK, 2: null },
  devices: [lamp('desk', 20, 20), lamp('shelf', 40, 38)],
  dogs: { room: 'living', at: null, mode: 'den' }, spells: [], spellZones: [],
};
const nothing = () => undefined;

describe('the ink', () => {
  function picture(shade: (x: number, y: number) => number, side = 96): Uint8ClampedArray {
    const pixels = new Uint8ClampedArray(side * side * 4);
    for (let y = 0; y < side; y += 1) for (let x = 0; x < side; x += 1) pixels.set([shade(x, y), shade(x, y), shade(x, y), 255], (y * side + x) * 4);
    inkPixels(pixels, side, side);
    return pixels;
  }
  const alpha = (pixels: Uint8ClampedArray, x: number, y: number, side = 96) => pixels[(y * side + x) * 4 + 3]!;
  const wall = (x: number) => x >= 46 && x <= 49;

  test('keeps the lines and drops the paper', () => {
    const drawn = picture((x) => (wall(x) ? 30 : 250));
    expect(alpha(drawn, 47, 50)).toBeGreaterThan(200);
    expect(alpha(drawn, 10, 50)).toBe(0);
    expect([...drawn.slice(0, 3)]).toEqual([0x3a, 0x22, 0x13]);
  });

  test('a shadow across a photo is not ink, and the line in it still is', () => {
    const drawn = picture((x, y) => (wall(x) ? .25 : 1) * (240 - y * .5));
    for (const y of [5, 48, 90]) {
      expect(alpha(drawn, 15, y)).toBe(0);
      expect(alpha(drawn, 80, y)).toBe(0);
      expect(alpha(drawn, 47, y)).toBeGreaterThan(200);
    }
  });

  test('white lines on a dark ground are turned over', () => {
    const drawn = picture((x) => (wall(x) ? 235 : 25));
    expect(alpha(drawn, 47, 50)).toBeGreaterThan(200);
    expect(alpha(drawn, 10, 50)).toBe(0);
  });

  test('a picture is centred on the house and never stretched', () => {
    for (const [w, h] of [[800, 560], [300, 900]] as const) {
      const box = planPictureBox(w, h);
      expect(box.w / box.h).toBeCloseTo(w / h, 6);
      expect(box.x + box.w / 2).toBeCloseTo(MAP_HOUSE_BOX.x + MAP_HOUSE_BOX.w / 2, 6);
      expect(box.w).toBeLessThanOrEqual(MAP_HOUSE_BOX.w + .001);
      expect(box.h).toBeLessThanOrEqual(MAP_HOUSE_BOX.h + .001);
    }
  });
});

describe('room boxes', () => {
  const house = MAP_HOUSE_BOX;
  test('stay on the plan however they are dragged', () => {
    const bounds = { left: 100, top: 50, width: 400, height: 440 };
    expect(planPoint(bounds, 100, 490)).toEqual({ x: house.x, y: house.y + house.h });
    const away = planPoint(bounds, 0, 9_999);
    // A new box, and a corner gripped 12 px inside its handle, both reach the edge and stop there.
    const drawn = draggedBox(heldBox(1, { x: 300, y: 300 }, null), away)!;
    const room = { x: 200, y: 200, w: 100, h: 80 };
    const resized = draggedBox(heldBox(1, { x: 212, y: 268 }, room, 'sw'), away)!;
    for (const box of [drawn, resized]) {
      expect(box.x).toBeCloseTo(house.x, 0);
      expect(box.y + box.h).toBeCloseTo(house.y + house.h, 0);
      expect(box.x + box.w).toBeCloseTo(300, 0);
    }
    expect(boxBetween({ x: 300, y: 200 }, { x: 150, y: 260 })).toEqual({ x: 150, y: 200, w: 150, h: 60 });
    const box = { x: 200, y: 200, w: 100, h: 80 };
    expect(movedBox(box, -9_999, 9_999)).toMatchObject({ x: 127, w: 100, h: 80 });
    expect(keyedBox(box, 'ArrowRight', false)).toEqual({ ...box, x: 205 });
    expect(keyedBox(box, 'ArrowDown', true)).toEqual({ ...box, h: 85 });
    expect(keyedBox({ ...box, w: MIN_ROOM_SIDE }, 'ArrowLeft', true)!.w).toBe(MIN_ROOM_SIDE);
    expect(keyedBox(box, 'Tab', false)).toBeNull();
  });

  test('a long name breaks or shrinks to stay in its box', () => {
    expect(uploadedRoomLabel('Den', { x: 0, y: 0, w: 200, h: 100 })).toMatchObject({ size: undefined });
    expect(uploadedRoomLabel('Primary Bedroom', { x: 0, y: 0, w: 130, h: 100 }).lines).toEqual(['Primary', 'Bedroom']);
    expect(uploadedRoomLabel('Conservatory', { x: 0, y: 0, w: 60, h: 100 }).size).toBe('tiny');
  });

  test('a point outside every box belongs to the closest room', () => {
    expect(nearestRoomId({ floors, roomArt }, 1, { x: 80, y: 60 })).toBe('r-den');
    expect(nearestRoomId({ floors, roomArt }, 2, { x: 80, y: 60 })).toBeNull();
  });

  test('what saving says', () => {
    expect(savedWords('Office', 0)).toBe('Office is saved.');
    expect(savedWords('Office', 1)).toBe('Office is saved, with 1 device from Home Assistant in it.');
    expect(savedWords('Office', 0, 2)).toBe('Office is saved. 2 devices you placed on the earlier map wait for a spot below.');
  });

  test('a box follows the pointer back to where it began', () => {
    const box = { x: 200, y: 200, w: 100, h: 80 };
    const from = { x: 250, y: 240 };
    const move = heldBox(1, from, box);
    expect(draggedBox(move, { x: 290, y: 240 })).toEqual({ ...box, x: 240 });
    expect(draggedBox(move, from)).toEqual(box);
    const draw = heldBox(1, from, null);
    expect(draggedBox(draw, { x: 300, y: 300 })).toEqual({ x: 250, y: 240, w: 50, h: 60 });
    expect(draggedBox(draw, { x: 252, y: 241 })).toBeNull();
  });

  test('a tap off the middle of a corner handle leaves the box as it was', () => {
    const box = { x: 200, y: 200, w: 100, h: 80 };
    for (const [corner, x, y] of [['nw', 206, 195], ['ne', 294, 207], ['sw', 193, 274], ['se', 291, 271]] as const) {
      const held = heldBox(1, { x, y }, box, corner);
      expect(draggedBox(held, { x, y })).toEqual(box);
    }
    expect(draggedBox(heldBox(1, { x: 291, y: 271 }, box, 'se'), { x: 311, y: 261 })).toEqual({ ...box, w: 120, h: 70 });
  });
});

const mapping: MapMapping = {
  floors, roomArt, housePlan: { 1: '/api/media/ink', 2: null },
  planPictures: [{ floor: 1, url: '/api/media/picture' }], planRooms: ROOMS,
  devices: [
    { ...lamp('desk', 20, 20), hidden: false, placed_by: null, named_by: null, updated_at: '' },
    { ...lamp('porch', 0, 0), room: null, floor: null, x: null, y: null, hidden: false, placed_by: null, named_by: null, updated_at: '' },
  ],
  spells: [], spellZones: [], spellEntities: [],
};
const editor = (extra: object = {}, map = mapping) => renderToStaticMarkup(
  <KeeperMapEditor mapping={map} selectedFloor={1} roomChoices={{}} rename={null} previewPositions={{}} busyEntity={null} notice=""
    onFloorChange={nothing} onRoomChoice={nothing} onBeginPlace={nothing} onMarkerPointerDown={nothing} onMarkerPointerMove={nothing}
    onMarkerPointerUp={nothing} onMarkerPointerCancel={nothing} onMarkerLostPointerCapture={nothing} onMarkerKeyDown={nothing}
    onToggleHidden={nothing} onBeginRename={nothing} onRenameChange={nothing} onSaveRename={nothing} onCancelRename={nothing} {...extra} />,
);

describe("the Keeper's page", () => {
  test('invites a first picture, and says what it replaces', () => {
    const { housePlan: _h, planPictures: _p, planRooms: _r, ...plain } = mapping;
    const markup = renderToStaticMarkup(<KeeperFloorPlan mapping={plain} floor={1} onFloor={nothing} onMapping={nothing} />);
    expect(markup).toContain('Choose a picture');
    expect(markup).toContain('replaces the sample house');
    expect(markup).not.toContain('Draw a box around each room');
  });

  test('shows the picture as uploaded, with a box over each room', () => {
    const markup = renderToStaticMarkup(<KeeperFloorPlan mapping={mapping} floor={1} onFloor={nothing} onMapping={nothing} />);
    expect(markup).toContain('src="/api/media/picture"');
    expect(markup.match(/data-plan-room=/g)).toHaveLength(2);
    expect(markup).toContain('You can only turn the picture before you draw rooms on it.');
  });

  test('keeps a mark\'s settings beside the plan, never over its neighbours', () => {
    const quiet = editor();
    expect(quiet).toContain('Tap a device to see its settings here');
    expect(quiet).not.toContain('kd-map-marker-hero-toggle');
    expect(quiet).toMatch(/Waiting for a spot <span>1<\/span>/);
    const plan = (markup: string) => markup.slice(markup.indexOf('class="kd-map-plan"'), markup.indexOf('<aside'));
    const picked = editor({ selectedEntityId: 'light.desk', onSendToDrawer: nothing });
    expect(picked).toContain('<dd>light.desk</dd>');
    for (const action of ['Hide', 'Rename', 'Take off map']) {
      expect(picked.slice(picked.indexOf('<aside'), picked.indexOf('</aside>'))).toContain(action);
      expect(plan(picked)).not.toContain(`>${action}<`);
    }
  });
});

describe('the family Map', () => {
  const map = (live: MapLiveState) => renderToStaticMarkup(
    <MapPresentation state={live} problem="" titleId="t" title="Map" renderLabelsAsHtml={false} busyDevices={new Set()} activeMediaId={null} activeClusterIds={null} snapshotCard={null} />,
  );
  test('draws the uploaded ink with its own names, and no switch to a floor that is not there', () => {
    const markup = map(state);
    expect(markup).toContain(`src="${INK}"`);
    expect(markup).not.toContain('/map/flat-f');
    expect(markup).not.toContain('map-scribble');
    expect(markup).toContain('Office');
    expect(markup).not.toContain('Second floor');
    expect(map({ ...state, housePlan: { 1: INK, 2: `${INK}2` } })).toContain('Second floor');
  });

  test('a room opens on its own box of the floor', () => {
    const markup = renderToStaticMarkup(<MapRoomFlapShell roomLabel="Office" art={INK} crop={{ x: 106.7, y: 213.4, w: 533.5, h: 266.75 }} onClose={nothing} />);
    expect(markup).toContain('aspect-ratio:533.5 / 266.75');
    expect(markup).toContain('width:200%;height:400%;left:-20%;top:-80%');
  });
});

describe('the wall', () => {
  const floor = (n: 1 | 2, shown: MapPanelBlock = state) => renderToStaticMarkup(WallMapFloor({
    floor: n, state: shown, busy: new Set(), ink: 'rest', width: 660, height: 820, onLamp: nothing, onSwitch: nothing, onCamera: nothing, onMedia: nothing, onHome: nothing,
  }));

  test('draws the uploaded ink alone, and says when a floor has none', () => {
    expect(floor(1)).toContain(`src="${INK}"`);
    expect(floor(1)).not.toContain('src="/map/');
    expect(floor(1)).not.toContain('wmf-ink-lines');
    expect(floor(2)).toContain('No floor plan here yet');
  });

  const wall = (shown: MapPanelBlock) => renderToStaticMarkup(<WallMap state={shown} busy={new Set()} ink="rest" round={0} onReplay={nothing}
    card={null} cardPlace={null} lostLine="" refusalLine="" spellBusy={null} onCast={nothing} onLamp={nothing} onSwitch={nothing} onCamera={nothing} onMedia={nothing} onHome={nothing} />);
  const heads = (markup: string) => [...markup.matchAll(/data-wall-map-floor-head="(\d)"/g)].map((found) => found[1]);

  test('has a page only for a floor with a picture, and that page takes the whole width', () => {
    const one = wall(state);
    expect(heads(one)).toEqual(['1']);
    expect(one).toContain('wall-map-floor-alone');
    expect(one).not.toContain('No floor plan here yet');
    expect(heads(wall({ ...state, housePlan: { 1: null, 2: INK } }))).toEqual(['2']);
    const both = wall({ ...state, housePlan: { 1: INK, 2: `${INK}2` } });
    expect(heads(both)).toEqual(['1', '2']);
    expect(both).not.toContain('wall-map-floor-alone');
    // The house that ships has two floors.
    const { housePlan: _plan, ...packed } = state;
    expect(wallMapFloors(packed)).toEqual([1, 2]);
    expect(wallMapFloors({ closed: true, housePlan: { 1: null, 2: null } })).toEqual([1]);
  });

  test('a card on the only floor opens beside its mark and stays on the sheet', () => {
    for (const x of [40, 420, 800]) {
      const at = wallMapCardAt({ floor: 2, anchor: { x, y: 300 } }, false, true);
      const mark = 560 + 244 + x;
      expect(at.left >= mark + 56 || at.left + 520 <= mark - 56).toBe(true);
      expect(at.left).toBeGreaterThanOrEqual(8);
      expect(at.left + 520).toBeLessThanOrEqual(1888 - 8);
    }
    // Two floors keep the places they had.
    expect(wallMapCardAt({ floor: 2 })).toEqual({ left: 1224 + (664 - 520) / 2, top: 230 });
  });

  test('a screen outside the wall\'s networks is told so, and is not shown the sample house', () => {
    const closed: MapPanelBlock = {
      closed: true, floors: [{ floor: 1, rooms: [] }, { floor: 2, rooms: [] }], roomArt: {}, housePlan: { 1: null, 2: null },
      devices: [], spells: [], spellZones: [], dogs: { room: '', at: null, mode: 'den' },
    };
    for (const n of [1, 2] as const) {
      expect(floor(n, closed)).toContain('BURROW_WALL_NETS');
      expect(floor(n, closed)).not.toContain('src="/map/');
      expect(floor(n, closed)).not.toContain('wmf-ink-lines');
    }
  });

  for (const turn of ['upright', 'sideways'] as const) {
    test(`names, marks and footprints stand in the uploaded rooms, ${turn}`, () => {
      const layout = layoutFloor(state, 1, 660, 820, turn);
      expect(layout.marks).toHaveLength(2);
      expect(layout.dogs).toBeNull();
      expect(layout.labels.map(({ room }) => room)).toEqual(['r-office', 'r-den']);
      const inside = (room: string, x: number, y: number) => {
        const rect = roomRect(layout.geometry, room)!;
        return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
      };
      for (const label of layout.labels) expect(inside(label.room, label.x, label.y)).toBe(true);
      expect(layout.prints.map(({ room }) => room)).toEqual(['r-office', 'r-den']);
      for (const { room, prints } of layout.prints) for (const print of prints) expect(inside(room, print.x, print.y)).toBe(true);
    });
  }

  test('footprints follow a room whose box moved under the same id', () => {
    const before = layoutFloor(state, 1, 660, 820).prints[0]!;
    const moved = { ...state, roomArt: { ...roomArt, 'r-office': { ...roomArt['r-office']!, crop: { x: 150, y: 600, w: 320, h: 300 } } } };
    expect(layoutFloor(moved, 1, 660, 820).prints[0]!.prints[0]!.y).toBeGreaterThan(before.prints[0]!.y + 200);
  });
});
