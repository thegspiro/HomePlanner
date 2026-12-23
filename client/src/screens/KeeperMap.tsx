import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import {
  api,
  isRefusal,
  type MapMapping,
  type MapMappingDevice,
  type MapMappingPatch,
  type MapRefreshReport,
  type MapRemoteDriveBy,
  type MapSpell,
  type MapSpellCandidate,
  type MapSpellPatch,
  type MapSpellZone,
} from '../api.ts';
import { edited, readSince, saveLanded, shown, type Edit } from '../draft.ts';
import { kept } from '../kept.ts';
import { MapDeviceGlyph } from './Map.tsx';
import { MapRoomFlapShell, isMapPinInteractive, roomDeviceCoords } from './Map.tsx';
import { MAP_PLAN } from '../../../server/modules/map/plan.ts';
import { MAP_HOUSE_BOX, houseCanvasStyle, type HouseBox } from './map-house.ts';
import { KeeperFloorPlan, PlanPicture } from './KeeperFloorPlan.tsx';

type FloorNumber = 1 | 2;
type MapPoint = { x: number; y: number };
type MarkerStyle = CSSProperties & {
  '--map-x': number;
  '--map-y': number;
};
type RoomMarkerStyle = CSSProperties & {
  '--map-x': number;
  '--map-y': number;
};
type RenameDraft = { entityId: string; value: string };
/** `roomId` is null when the room is whichever one the chosen point is in. */
type Placement = { entityId: string; roomId: string | null };
type DragState = {
  entityId: string;
  pointerId: number;
  bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;
  startX: number;
  startY: number;
  moved: boolean;
};
type KeeperNamesStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const KEEPER_NAMES_STORAGE_KEY = 'burrow.keeper.names';

export function readKeeperNamesPreference(storage: KeeperNamesStorage): boolean {
  return storage.getItem(KEEPER_NAMES_STORAGE_KEY) === 'true';
}

export function writeKeeperNamesPreference(
  storage: KeeperNamesStorage,
  showNames: boolean,
): void {
  storage.setItem(KEEPER_NAMES_STORAGE_KEY, String(showNames));
}

export const keeperMarkerStyle = (point: MapPoint): MarkerStyle => ({
  '--map-x': point.x,
  '--map-y': point.y,
  touchAction: 'none',
});

const floorName = (floor: FloorNumber): string => (
  floor === 1 ? 'first' : 'second'
);

function clampMapCoordinate(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(0, Math.min(100, value)) * 100) / 100;
}

function clampRoomCoordinate(value: number): number {
  if (!Number.isFinite(value)) return 2;
  return Math.round(Math.max(2, Math.min(98, value)) * 100) / 100;
}

export function keeperRoomPoint(
  bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  clientX: number,
  clientY: number,
): MapPoint {
  return {
    x: bounds.width > 0
      ? clampRoomCoordinate(((clientX - bounds.left) / bounds.width) * 100)
      : 2,
    y: bounds.height > 0
      ? clampRoomCoordinate(((clientY - bounds.top) / bounds.height) * 100)
      : 2,
  };
}

export function moveKeeperRoomPoint(
  point: MapPoint,
  key: string,
  largeStep: boolean,
): MapPoint | null {
  const moved = moveKeeperMapPoint(point, key, largeStep);
  return moved ? {
    x: clampRoomCoordinate(moved.x),
    y: clampRoomCoordinate(moved.y),
  } : null;
}

const keeperRoomMarkerStyle = (point: MapPoint): RoomMarkerStyle => ({
  '--map-x': point.x,
  '--map-y': point.y,
  touchAction: 'none',
});

export function keeperMapPoint(
  bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  clientX: number,
  clientY: number,
  box?: HouseBox,
): MapPoint {
  return {
    x: bounds.width > 0
      ? clampMapCoordinate(box
        ? (box.x + (clientX - bounds.left) / bounds.width * box.w) / MAP_PLAN.canvas.width * 100
        : ((clientX - bounds.left) / bounds.width) * 100)
      : 0,
    y: bounds.height > 0
      ? clampMapCoordinate(box
        ? (box.y + (clientY - bounds.top) / bounds.height * box.h) / MAP_PLAN.canvas.height * 100
        : ((clientY - bounds.top) / bounds.height) * 100)
      : 0,
  };
}

export function moveKeeperMapPoint(
  point: MapPoint,
  key: string,
  largeStep: boolean,
): MapPoint | null {
  const step = largeStep ? 5 : 1;
  if (key === 'ArrowLeft') {
    return { ...point, x: clampMapCoordinate(point.x - step) };
  }
  if (key === 'ArrowRight') {
    return { ...point, x: clampMapCoordinate(point.x + step) };
  }
  if (key === 'ArrowUp') {
    return { ...point, y: clampMapCoordinate(point.y - step) };
  }
  if (key === 'ArrowDown') {
    return { ...point, y: clampMapCoordinate(point.y + step) };
  }
  return null;
}

export function keeperRoomCenter(
  mapping: MapMapping,
  roomId: string,
): MapPoint | null {
  const room = mapping.floors
    .flatMap(({ rooms }) => rooms)
    .find(({ id }) => id === roomId);
  return room ? { x: room.cx, y: room.cy } : null;
}

export function keeperPlacementKey(
  point: MapPoint,
  key: string,
  largeStep: boolean,
):
  | { kind: 'move'; point: MapPoint }
  | { kind: 'commit'; point: MapPoint }
  | { kind: 'cancel' }
  | null {
  const moved = moveKeeperMapPoint(point, key, largeStep);
  if (moved) return { kind: 'move', point: moved };
  if (key === 'Enter' || key === ' ') return { kind: 'commit', point };
  if (key === 'Escape') return { kind: 'cancel' };
  return null;
}

export function mapUnsortedDevices(
  devices: readonly MapMappingDevice[],
): MapMappingDevice[] {
  return devices
    .filter((device) => device.room === null)
    .toSorted((left, right) => (
      left.display_name.localeCompare(right.display_name)
      || left.entity_id.localeCompare(right.entity_id)
    ));
}

export type MapKindFilter = MapMappingDevice['kind'] | 'all';

export const MAP_KIND_FILTERS: readonly {
  kind: MapKindFilter;
  label: string;
}[] = [
  { kind: 'all', label: 'All' },
  { kind: 'light', label: 'Lights' },
  { kind: 'switch', label: 'Switches' },
  { kind: 'media', label: 'Media' },
  { kind: 'camera', label: 'Cameras' },
  { kind: 'door', label: 'Doors' },
  { kind: 'motion', label: 'Motion' },
  { kind: 'temp', label: 'Temps' },
  { kind: 'lock', label: 'Locks' },
  { kind: 'garage', label: 'Garage doors' },
  { kind: 'fan', label: 'Fans' },
  { kind: 'climate', label: 'Thermostats' },
];

export function matchesMapFilter(
  device: Pick<MapMappingDevice, 'display_name' | 'entity_id' | 'kind'>,
  query: string,
  kind: MapKindFilter,
): boolean {
  const needle = query.trim().toLowerCase();
  return (
    (kind === 'all' || device.kind === kind)
    && (
      !needle
      || device.display_name.toLowerCase().includes(needle)
      || device.entity_id.toLowerCase().includes(needle)
    )
  );
}

export function filterMapDevices<
  T extends Pick<MapMappingDevice, 'display_name' | 'entity_id' | 'kind'>,
>(devices: readonly T[], query: string, kind: MapKindFilter): T[] {
  return devices.filter((device) => matchesMapFilter(device, query, kind));
}

type MappingGeometry = Pick<MapMapping, 'floors' | 'roomArt'>;

function cropContains(
  crop: MapMapping['roomArt'][string]['crop'],
  point: MapPoint,
): boolean {
  const artX = point.x * MAP_PLAN.canvas.width / 100;
  const artY = point.y * MAP_PLAN.canvas.height / 100;
  return (
    artX >= crop.x && artX <= crop.x + crop.w
    && artY >= crop.y && artY <= crop.y + crop.h
  );
}

/**
 * Which room owns a floor point? Inside the current room's crop the answer is
 * always "stay" — a nudge must never re-room a mark deliberately sitting
 * outside its own crop (the porch cameras live there). Outside it, the
 * smallest same-floor crop containing the point wins. Null means keep current.
 */
export function deriveRoomAtPoint(
  mapping: MappingGeometry,
  floor: FloorNumber,
  point: MapPoint,
  currentRoomId: string | null,
): string | null {
  const currentCrop = currentRoomId
    ? mapping.roomArt[currentRoomId]?.crop
    : undefined;
  if (currentCrop && cropContains(currentCrop, point)) return null;
  const rooms = mapping.floors.find((f) => f.floor === floor)?.rooms ?? [];
  const containing = rooms
    .flatMap((room) => {
      if (room.id === currentRoomId) return [];
      const crop = mapping.roomArt[room.id]?.crop;
      return crop && cropContains(crop, point)
        ? [{ id: room.id, area: crop.w * crop.h }]
        : [];
    })
    .toSorted((left, right) => left.area - right.area);
  return containing[0]?.id ?? null;
}

/** The room a point belongs to when it is inside none: the closest box on that floor. */
export function nearestRoomId(mapping: MappingGeometry, floor: FloorNumber, point: MapPoint): string | null {
  const x = point.x * MAP_PLAN.canvas.width / 100;
  const y = point.y * MAP_PLAN.canvas.height / 100;
  const away = (roomId: string) => {
    const crop = mapping.roomArt[roomId]?.crop;
    if (!crop) return Infinity;
    return Math.hypot(Math.max(crop.x - x, 0, x - crop.x - crop.w), Math.max(crop.y - y, 0, y - crop.y - crop.h));
  };
  const rooms = mapping.floors.find((candidate) => candidate.floor === floor)?.rooms ?? [];
  return rooms.map(({ id }) => id).toSorted((left, right) => away(left) - away(right))[0] ?? null;
}

/**
 * The PATCH a floor drag commits: x/y always; room plus cleared room-sheet
 * nudges only when the drag CROSSED into another room's crop. A drag that
 * begins and ends over the same foreign crop (a porch camera drawn over the
 * entry) is a nudge, not a move — its room must not change.
 */
export function composeDragPatch(
  mapping: MappingGeometry,
  device: Pick<MapMappingDevice, 'entity_id' | 'room' | 'floor'>,
  point: MapPoint,
  from?: MapPoint,
): MapMappingPatch {
  const patch: MapMappingPatch = {
    entity_id: device.entity_id,
    x: point.x,
    y: point.y,
  };
  if (device.floor !== 1 && device.floor !== 2) return patch;
  const derived = deriveRoomAtPoint(mapping, device.floor, point, device.room);
  if (!derived || derived === device.room) return patch;
  if (
    from
    && deriveRoomAtPoint(mapping, device.floor, from, device.room) === derived
  ) {
    return patch;
  }
  patch.room = derived;
  patch.floor = device.floor;
  patch.room_x = null;
  patch.room_y = null;
  return patch;
}

/** Convert a click on the cropped house plan into full-canvas map coordinates. */
export function composeFloorPlacementPoint(
  bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  clientX: number,
  clientY: number,
): MapPoint {
  return keeperMapPoint(bounds, clientX, clientY, MAP_HOUSE_BOX);
}

/** Convert both ends of a floor drag through the same visible house crop. */
export function composeFloorDragPatch(
  mapping: MappingGeometry,
  device: Pick<MapMappingDevice, 'entity_id' | 'room' | 'floor'>,
  bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  fromClient: { x: number; y: number },
  toClient: { x: number; y: number },
): MapMappingPatch {
  const from = keeperMapPoint(bounds, fromClient.x, fromClient.y, MAP_HOUSE_BOX);
  const to = keeperMapPoint(bounds, toClient.x, toClient.y, MAP_HOUSE_BOX);
  return composeDragPatch(mapping, device, to, from);
}

export function mapRoomLabel(
  mapping: MappingGeometry,
  roomId: string,
): string {
  return mapping.floors
    .flatMap((floor) => floor.rooms)
    .find((room) => room.id === roomId)?.label ?? roomId;
}

export function mapRefreshNotice(report: MapRefreshReport): string {
  if (!report.inserted && !report.renamed && !report.missing.length) {
    return 'Home Assistant answered: no new devices or name changes.';
  }
  const parts = [
    `${report.inserted} new device${report.inserted === 1 ? '' : 's'}`,
    `${report.renamed} name${report.renamed === 1 ? '' : 's'} updated`,
  ];
  if (report.missing.length) {
    parts.push(
      `${report.missing.length} no longer in Home Assistant`,
    );
  }
  return `Home Assistant answered: ${parts.join(', ')}.`;
}

export function replaceMappedDevice(
  mapping: MapMapping,
  updated: MapMappingDevice,
): MapMapping {
  return {
    ...mapping,
    devices: mapping.devices.map((device) => (
      device.entity_id === updated.entity_id ? updated : device
    )),
  };
}

export function applyMapMappingPatch(
  mapping: MapMapping,
  patch: MapMappingPatch,
): MapMapping {
  return {
    ...mapping,
    devices: mapping.devices.map((device) => {
      if (device.entity_id !== patch.entity_id) return device;
      const next = { ...device };
      if ('room' in patch) next.room = patch.room ?? null;
      if ('floor' in patch) next.floor = patch.floor ?? null;
      if ('x' in patch) next.x = patch.x ?? null;
      if ('y' in patch) next.y = patch.y ?? null;
      if ('hero' in patch && patch.hero !== undefined) next.hero = patch.hero;
      if ('room_x' in patch) next.room_x = patch.room_x ?? null;
      if ('room_y' in patch) next.room_y = patch.room_y ?? null;
      if ('hidden' in patch && patch.hidden !== undefined) next.hidden = patch.hidden;
      if ('display_name' in patch && patch.display_name !== undefined) {
        next.display_name = patch.display_name;
      }
      if ('drive_by' in patch && patch.drive_by !== undefined) {
        next.drive_by = patch.drive_by;
      }
      return next;
    }),
  };
}

/** The side panel lists the first few waiting devices; the list below has them all. */
const WAITING_SHOWN = 8;

type MapDeviceActionsProps = {
  device: MapMappingDevice;
  renaming: boolean;
  busyEntity: string | null;
  onToggleHidden: (device: MapMappingDevice) => void;
  onBeginRename: (device: MapMappingDevice) => void;
  onToggleHero?: (device: MapMappingDevice) => void;
  onOpenFineTune?: (device: MapMappingDevice) => void;
  onSendToDrawer?: (device: MapMappingDevice) => void;
};

function MapDeviceActions({
  device,
  renaming,
  busyEntity,
  onToggleHidden,
  onBeginRename,
  onToggleHero,
  onOpenFineTune,
  onSendToDrawer,
}: MapDeviceActionsProps) {
  return (
    <div className="kd-map-row-actions">
      <button
        className="kd-button btn btn-quiet"
        type="button"
        disabled={busyEntity !== null}
        onClick={() => onToggleHidden(device)}
      >
        {device.hidden ? 'Show' : 'Hide'}
      </button>
      {!renaming ? (
        <button
          className="kd-button btn btn-quiet"
          type="button"
          disabled={busyEntity !== null}
          onClick={() => onBeginRename(device)}
        >
          Rename
        </button>
      ) : null}
      {device.room !== null && onToggleHero ? (
        <button
          className="kd-button btn btn-quiet"
          type="button"
          aria-pressed={device.hero === 1}
          disabled={busyEntity !== null}
          onClick={() => onToggleHero(device)}
        >
          {device.hero === 1 ? 'Show only in its room' : 'Show on whole floor'}
        </button>
      ) : null}
      {device.room !== null && onOpenFineTune ? (
        <button
          className="kd-button btn btn-quiet"
          type="button"
          aria-label={`Fine-tune ${device.display_name} in its room`}
          disabled={busyEntity !== null}
          onClick={() => onOpenFineTune(device)}
        >
          Adjust spot in room
        </button>
      ) : null}
      {device.room !== null && onSendToDrawer ? (
        <button
          className="kd-button btn btn-quiet"
          type="button"
          aria-label={`Send ${device.display_name} back to the devices waiting for a room`}
          disabled={busyEntity !== null}
          onClick={() => onSendToDrawer(device)}
        >
          Take off map
        </button>
      ) : null}
    </div>
  );
}

type MapRenameProps = {
  rename: RenameDraft;
  busyEntity: string | null;
  onRenameChange: (value: string) => void;
  onSaveRename: () => void;
  onCancelRename: () => void;
};

function MapRename({
  rename,
  busyEntity,
  onRenameChange,
  onSaveRename,
  onCancelRename,
}: MapRenameProps) {
  return (
    <div className="kd-map-rename">
      <label className="kd-field">
        <span>Name on the map</span>
        <input
          value={rename.value}
          autoFocus
          onChange={(event) => {
            const value = event.currentTarget.value;
            onRenameChange(value);
          }}
        />
      </label>
      <div className="kd-actions">
        <button
          className="kd-button kd-button-primary btn"
          type="button"
          disabled={!rename.value.trim() || busyEntity !== null}
          onClick={onSaveRename}
        >
          Save name
        </button>
        <button
          className="kd-button btn btn-quiet"
          type="button"
          disabled={busyEntity !== null}
          onClick={onCancelRename}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function MapDriveByField({
  device,
  remoteCapable,
  busyEntity,
  onChange,
}: {
  device: MapMappingDevice;
  remoteCapable: boolean;
  busyEntity: string | null;
  onChange: (device: MapMappingDevice, driveBy: MapRemoteDriveBy) => void;
}) {
  if (device.kind !== 'media' || !remoteCapable) return null;
  return (
    <label className="kd-field kd-map-drive">
      <span>Who can control it</span>
      <select
        value={device.drive_by ?? 'adults'}
        disabled={busyEntity !== null}
        onChange={(event) => {
          const driveBy = event.currentTarget.value as MapRemoteDriveBy;
          onChange(device, driveBy);
        }}
      >
        <option value="adults">Adults only</option>
        <option value="all">Everyone</option>
      </select>
    </label>
  );
}

function KeeperRoomFineTune({
  mapping,
  device,
  previewPosition,
  busyEntity,
  onClose,
  onToggleHero,
  onReset,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onLostPointerCapture,
  onKeyDown,
}: {
  mapping: MapMapping;
  device: MapMappingDevice;
  previewPosition?: MapPoint;
  busyEntity: string | null;
  onClose: () => void;
  onToggleHero: (device: MapMappingDevice) => void;
  onReset: (device: MapMappingDevice) => void;
  onPointerDown: (event: PointerEvent<HTMLButtonElement>, device: MapMappingDevice) => void;
  onPointerMove: (event: PointerEvent<HTMLButtonElement>, device: MapMappingDevice) => void;
  onPointerUp: (event: PointerEvent<HTMLButtonElement>, device: MapMappingDevice) => void;
  onPointerCancel: (event: PointerEvent<HTMLButtonElement>, device: MapMappingDevice) => void;
  onLostPointerCapture: (event: PointerEvent<HTMLButtonElement>, device: MapMappingDevice) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, device: MapMappingDevice) => void;
}) {
  const room = mapping.floors
    .flatMap((floor) => floor.rooms)
    .find((candidate) => candidate.id === device.room);
  const roomArt = device.room ? mapping.roomArt[device.room] : undefined;
  if (!room || !roomArt) return null;

  const inventory = mapping.devices.flatMap((candidate) => {
    if (candidate.room !== device.room) return [];
    const coordinates = candidate.entity_id === device.entity_id && previewPosition
      ? previewPosition
      : roomDeviceCoords(candidate, roomArt.crop);
    return coordinates ? [{ candidate, coordinates }] : [];
  });
  const selectedCoordinates = inventory.find(({ candidate }) => (
    candidate.entity_id === device.entity_id
  ))?.coordinates;

  return (
    <MapRoomFlapShell
      roomLabel={`Fine-tune ${device.display_name}`}
      art={roomArt.art}
      crop={roomArt.wholeFloor ? roomArt.crop : undefined}
      planClassName="kd-map-room-plan"
      planFineTuneId={device.entity_id}
      closeLabel="Close room view"
      onClose={onClose}
      planChildren={inventory.map(({ candidate, coordinates }) => {
        const className = [
          'kd-map-room-marker',
          `kd-map-room-marker-${candidate.kind}`,
          candidate.hero === 1 ? 'kd-map-room-marker-hero' : '',
          candidate.entity_id === device.entity_id
            ? 'kd-map-room-marker-selected'
            : '',
        ].filter(Boolean).join(' ');
        if (candidate.entity_id !== device.entity_id) {
          return (
            <span
              key={candidate.entity_id}
              className={className}
              style={keeperRoomMarkerStyle(coordinates)}
              data-room-entity-id={candidate.entity_id}
              aria-hidden="true"
            >
              <MapDeviceGlyph kind={candidate.kind} />
            </span>
          );
        }
        return (
          <button
            key={candidate.entity_id}
            className={className}
            style={keeperRoomMarkerStyle(coordinates)}
            data-room-entity-id={candidate.entity_id}
            type="button"
            aria-label={`Fine-tune ${candidate.display_name} inside ${room.label}`}
            aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
            disabled={busyEntity !== null}
            onPointerDown={(event) => onPointerDown(event, candidate)}
            onPointerMove={(event) => onPointerMove(event, candidate)}
            onPointerUp={(event) => onPointerUp(event, candidate)}
            onPointerCancel={(event) => onPointerCancel(event, candidate)}
            onLostPointerCapture={(event) => onLostPointerCapture(event, candidate)}
            onKeyDown={(event) => onKeyDown(event, candidate)}
          >
            <MapDeviceGlyph kind={candidate.kind} />
          </button>
        );
      })}
    >
      <div className="kd-map-room-controls">
        <p>
          {selectedCoordinates
            ? `${device.display_name} · ${selectedCoordinates.x}, ${selectedCoordinates.y}`
            : device.display_name}
        </p>
        <div className="kd-actions">
          <button
            className="kd-button btn btn-quiet"
            type="button"
            aria-pressed={device.hero === 1}
            disabled={busyEntity !== null}
            onClick={() => onToggleHero(device)}
          >
            {device.hero === 1 ? 'Show only in its room' : 'Show on whole floor'}
          </button>
          <button
            className="kd-button btn btn-quiet"
            type="button"
            disabled={busyEntity !== null || (device.room_x === null && device.room_y === null)}
            onClick={() => onReset(device)}
          >
            Undo room adjustment
          </button>
        </div>
      </div>
    </MapRoomFlapShell>
  );
}

type KeeperMapEditorProps = {
  mapping: MapMapping;
  selectedFloor: FloorNumber;
  roomChoices: Readonly<Record<string, string>>;
  rename: RenameDraft | null;
  placing?: Placement | null;
  placementPoint?: MapPoint | null;
  fineTuneEntityId?: string | null;
  assetSources?: Partial<Record<FloorNumber, string>>;
  previewPositions: Readonly<Record<string, MapPoint>>;
  roomPreviewPositions?: Readonly<Record<string, MapPoint>>;
  busyEntity: string | null;
  notice: string;
  query?: string;
  kindFilter?: MapKindFilter;
  showNames?: boolean;
  refreshing?: boolean;
  missingFromHouse?: ReadonlySet<string>;
  remoteCapableEntityIds?: ReadonlySet<string>;
  onQueryChange?: (value: string) => void;
  onKindFilterChange?: (kind: MapKindFilter) => void;
  onShowNamesChange?: (showNames: boolean) => void;
  onRefresh?: () => void;
  onSendToDrawer?: (device: MapMappingDevice) => void;
  onFloorChange: (floor: FloorNumber) => void;
  onRoomChoice: (device: MapMappingDevice, roomId: string) => void;
  onBeginPlace: (device: MapMappingDevice) => void;
  /** Put a waiting mark anywhere on this floor; its room follows the point. */
  onPlaceAnywhere?: (device: MapMappingDevice) => void;
  onMoveToRoom?: (device: MapMappingDevice, roomId: string) => void;
  selectedEntityId?: string | null;
  onSelect?: (entityId: string | null) => void;
  onCancelPlace?: () => void;
  onPlanActivate?: (event: MouseEvent<HTMLButtonElement>) => void;
  onPlanKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onMarkerPointerDown: (
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) => void;
  onMarkerPointerMove: (
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) => void;
  onMarkerPointerUp: (
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) => void;
  onMarkerPointerCancel: (
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) => void;
  onMarkerLostPointerCapture: (
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) => void;
  onMarkerKeyDown: (
    event: KeyboardEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) => void;
  onToggleHero?: (device: MapMappingDevice) => void;
  onOpenFineTune?: (device: MapMappingDevice) => void;
  onCloseFineTune?: () => void;
  onResetRoomPosition?: (device: MapMappingDevice) => void;
  onRoomMarkerPointerDown?: (
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) => void;
  onRoomMarkerPointerMove?: (
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) => void;
  onRoomMarkerPointerUp?: (
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) => void;
  onRoomMarkerPointerCancel?: (
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) => void;
  onRoomMarkerLostPointerCapture?: (
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) => void;
  onRoomMarkerKeyDown?: (
    event: KeyboardEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) => void;
  onToggleHidden: (device: MapMappingDevice) => void;
  onBeginRename: (device: MapMappingDevice) => void;
  onDriveByChange?: (device: MapMappingDevice, driveBy: MapRemoteDriveBy) => void;
  onRenameChange: (value: string) => void;
  onSaveRename: () => void;
  onCancelRename: () => void;
};

export function KeeperMapEditor({
  mapping,
  selectedFloor,
  roomChoices,
  rename,
  placing = null,
  placementPoint = null,
  fineTuneEntityId = null,
  assetSources,
  previewPositions,
  roomPreviewPositions = {},
  busyEntity,
  notice,
  query = '',
  kindFilter = 'all',
  showNames = false,
  refreshing = false,
  missingFromHouse,
  remoteCapableEntityIds = new Set<string>(),
  onQueryChange = () => undefined,
  onKindFilterChange = () => undefined,
  onShowNamesChange = () => undefined,
  onRefresh,
  onSendToDrawer,
  onFloorChange,
  onRoomChoice,
  onBeginPlace,
  onPlaceAnywhere = () => undefined,
  onMoveToRoom = () => undefined,
  selectedEntityId = null,
  onSelect = () => undefined,
  onCancelPlace = () => undefined,
  onPlanActivate = () => undefined,
  onPlanKeyDown = () => undefined,
  onMarkerPointerDown,
  onMarkerPointerMove,
  onMarkerPointerUp,
  onMarkerPointerCancel,
  onMarkerLostPointerCapture,
  onMarkerKeyDown,
  onToggleHero = () => undefined,
  onOpenFineTune = () => undefined,
  onCloseFineTune = () => undefined,
  onResetRoomPosition = () => undefined,
  onRoomMarkerPointerDown = () => undefined,
  onRoomMarkerPointerMove = () => undefined,
  onRoomMarkerPointerUp = () => undefined,
  onRoomMarkerPointerCancel = () => undefined,
  onRoomMarkerLostPointerCapture = () => undefined,
  onRoomMarkerKeyDown = () => undefined,
  onToggleHidden,
  onBeginRename,
  onDriveByChange = () => undefined,
  onRenameChange,
  onSaveRename,
  onCancelRename,
}: KeeperMapEditorProps) {
  const selected = mapping.floors.find(({ floor }) => floor === selectedFloor);
  const filterActive = query.trim() !== '' || kindFilter !== 'all';
  const placed = mapping.devices.filter((device) => (
    device.floor === selectedFloor
    && device.room !== null
    && device.x !== null
    && device.y !== null
  ));
  const unsortedAll = mapUnsortedDevices(mapping.devices);
  const unsorted = filterMapDevices(unsortedAll, query, kindFilter);
  const mappedOnFloorAll = mapping.devices
    .filter((device) => device.room !== null && device.floor === selectedFloor)
    .toSorted((left, right) => (
      left.display_name.localeCompare(right.display_name)
      || left.entity_id.localeCompare(right.entity_id)
    ));
  const mappedOnFloor = filterMapDevices(mappedOnFloorAll, query, kindFilter);
  const roomLabels = new globalThis.Map(
    mapping.floors.flatMap(({ rooms }) => (
      rooms.map((room) => [room.id, room.label] as const)
    )),
  );
  const placingDevice = placing
    ? mapping.devices.find(({ entity_id }) => entity_id === placing.entityId)
    : undefined;
  const picked = placed.find(({ entity_id }) => entity_id === selectedEntityId);
  const planPicture = mapping.planPictures?.find(({ floor }) => floor === selectedFloor);
  const undrawn = mapping.planPictures !== undefined && !planPicture;
  const fineTuneDevice = fineTuneEntityId
    ? mapping.devices.find(({ entity_id }) => entity_id === fineTuneEntityId)
    : undefined;

  return (
    <section className="kd-section kd-map" aria-labelledby="kd-map-heading">
      <div className="kd-section-head">
        <div>
          <p className="label">The Marauder&apos;s Map</p>
          <h1 id="kd-map-heading">Put each device where it belongs</h1>
        </div>
        {onRefresh ? (
          <button
            className="kd-button btn btn-quiet"
            type="button"
            disabled={refreshing || busyEntity !== null}
            onClick={onRefresh}
          >
            {refreshing ? 'Checking Home Assistant…' : 'Check for new devices'}
          </button>
        ) : null}
      </div>

      <p className="kd-notice" role="status" aria-live="polite" aria-atomic="true">
        {notice}
      </p>

      <div className="kd-map-floor-picker" role="group" aria-label="Map floor">
        {([1, 2] as const).map((floor) => (
          <button
            key={floor}
            type="button"
            aria-pressed={selectedFloor === floor}
            onClick={() => onFloorChange(floor)}
          >
            {floor === 1 ? 'First floor' : 'Second floor'}
          </button>
        ))}
      </div>

      <div className="card kd-card kd-map-filter">
        <label className="kd-field kd-map-filter-search">
          <span>Find a device</span>
          <input
            type="search"
            value={query}
            placeholder="name or Home Assistant ID…"
            onChange={(event) => onQueryChange(event.currentTarget.value)}
          />
        </label>
        <div
          className="kd-map-filter-kinds"
          role="group"
          aria-label="Filter devices by kind"
        >
          {MAP_KIND_FILTERS.map(({ kind, label }) => (
            <button
              key={kind}
              type="button"
              aria-pressed={kindFilter === kind}
              onClick={() => onKindFilterChange(kind)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="card kd-card kd-map-board">
        <div className="kd-map-board-head">
          <div>
            <p className="label">{floorName(selectedFloor)} floor</p>
            <h2>{mapping.planPictures ? '3. Place your devices' : 'Drag a device to move it'}</h2>
          </div>
          <div className="kd-map-board-note">
            <p id="kd-map-placement-help">
            {placing
              ? `Choose a point for ${placingDevice?.display_name ?? 'this device'}.`
              : `${placed.length} placed on this floor`}
            </p>
            <button
              className="kd-map-names-switch"
              type="button"
              role="switch"
              aria-checked={showNames}
              onClick={() => onShowNamesChange(!showNames)}
            >
              <span>Show names</span>
              <span className="kd-map-names-track" aria-hidden="true">
                <span className="kd-map-names-knob" />
              </span>
            </button>
            {placing ? (
              <button
                className="kd-button btn btn-quiet"
                type="button"
                disabled={busyEntity !== null}
                onClick={onCancelPlace}
              >
                Cancel placement
              </button>
            ) : null}
          </div>
        </div>
        <div className="kd-map-board-grid">
        <div
          className="kd-map-plan"
          style={{ aspectRatio: `${MAP_HOUSE_BOX.w} / ${MAP_HOUSE_BOX.h}` }}
          data-map-floor={selectedFloor}
          data-placing={placing ? 'true' : 'false'}
        >
          <div className="kd-map-plan-canvas" style={houseCanvasStyle(MAP_PLAN.canvas)}>
          {undrawn ? null : planPicture ? (
            <PlanPicture url={planPicture.url} alt={`Your ${floorName(selectedFloor)} floor plan`} />
          ) : <img
            src={assetSources?.[selectedFloor] ?? MAP_PLAN.floors[selectedFloor].image}
            alt={`Illustrated ${floorName(selectedFloor)} floor map. Rooms: ${
              selected?.rooms.map((room) => room.label).join(', ') ?? ''
            }.`}
            width={MAP_PLAN.canvas.width}
            height={MAP_PLAN.canvas.height}
          />}
          {planPicture ? selected?.rooms.map((room) => (
            <span key={room.id} className="kd-map-room-name" style={keeperMarkerStyle({ x: room.cx, y: room.cy })} aria-hidden="true">{room.label}</span>
          )) : null}
          {placed.map((device) => {
            const point = previewPositions[device.entity_id] ?? {
              x: device.x!,
              y: device.y!,
            };
            const dimmed =
              filterActive && !matchesMapFilter(device, query, kindFilter);
            return (
              <Fragment key={device.entity_id}>
                <button
                  className={[
                    'kd-map-marker',
                    `kd-map-marker-${device.kind}`,
                    device.hidden ? 'kd-map-marker-ghost' : '',
                    dimmed ? 'kd-map-marker-dim' : '',
                    device.entity_id === picked?.entity_id ? 'kd-map-marker-picked' : '',
                  ].filter(Boolean).join(' ')}
                  type="button"
                  style={keeperMarkerStyle(point)}
                  data-entity-id={device.entity_id}
                  aria-label={`Move ${device.display_name}${
                    device.hidden ? ' (hidden from everyone’s map)' : ''
                  }. Use arrow keys for precise placement, or press for its settings`}
                  aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
                  title={`${device.display_name} (${device.entity_id}) · drag to reposition`}
                  aria-pressed={device.entity_id === picked?.entity_id}
                  disabled={busyEntity !== null}
                  onClick={() => onSelect(device.entity_id)}
                  onPointerDown={(event) => { onSelect(device.entity_id); onMarkerPointerDown(event, device); }}
                  onPointerMove={(event) => onMarkerPointerMove(event, device)}
                  onPointerUp={(event) => onMarkerPointerUp(event, device)}
                  onPointerCancel={(event) => onMarkerPointerCancel(event, device)}
                  onLostPointerCapture={(event) => onMarkerLostPointerCapture(event, device)}
                  onKeyDown={(event) => onMarkerKeyDown(event, device)}
                >
                  <MapDeviceGlyph kind={device.kind} />
                </button>
                {showNames ? (
                  <span
                    className={[
                      'kd-map-marker-name',
                      `kd-map-marker-name-${point.x >= 50 ? 'left' : 'right'}`,
                      dimmed ? 'kd-map-marker-name-dim' : '',
                    ].filter(Boolean).join(' ')}
                    style={keeperMarkerStyle(point)}
                    data-map-name-for={device.entity_id}
                    aria-hidden="true"
                  >
                    {device.display_name}
                  </span>
                ) : null}
              </Fragment>
            );
          })}
          {placing && placementPoint && placingDevice ? (
            <button
              type="button"
              className="kd-map-place-target"
              aria-label={`Choose where to place ${placingDevice.display_name}`}
              aria-describedby="kd-map-placement-help"
              aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Enter Space Escape"
              autoFocus
              disabled={busyEntity !== null}
              onClick={onPlanActivate}
              onKeyDown={onPlanKeyDown}
            >
              <span
                className={[
                  'kd-map-marker',
                  `kd-map-marker-${placingDevice.kind}`,
                  'kd-map-placement-cursor',
                ].join(' ')}
                style={keeperMarkerStyle(placementPoint)}
                aria-hidden="true"
              >
                <MapDeviceGlyph kind={placingDevice.kind} />
              </span>
            </button>
          ) : null}
          </div>
          {undrawn ? <p className="kd-plan-undrawn">Add a picture of this floor above to place devices on it.</p> : null}
        </div>
        <aside className="kd-map-picked" aria-label="The selected device">
          {picked ? (
            <>
              <div className="kd-map-picked-head">
                <h3>{picked.display_name}</h3>
                <button className="kd-button btn btn-quiet" type="button" onClick={() => onSelect(null)}>Close</button>
              </div>
              <dl className="kd-map-picked-facts">
                <dt>Home Assistant ID</dt>
                <dd>{picked.entity_id}</dd>
              </dl>
              <label className="kd-field">
                <span>Room</span>
                <select
                  value={picked.room ?? ''}
                  disabled={busyEntity !== null}
                  onChange={(event) => {
                    const roomId = event.currentTarget.value;
                    onMoveToRoom(picked, roomId);
                  }}
                >
                  {mapping.floors.flatMap((floor) => floor.rooms.map((room) => (
                    <option key={room.id} value={room.id}>{room.label} · {floorName(floor.floor)} floor</option>
                  )))}
                </select>
              </label>
              <MapDriveByField
                device={picked}
                remoteCapable={remoteCapableEntityIds.has(picked.entity_id)}
                busyEntity={busyEntity}
                onChange={onDriveByChange}
              />
              <MapDeviceActions
                device={picked}
                renaming={rename?.entityId === picked.entity_id}
                busyEntity={busyEntity}
                onToggleHidden={onToggleHidden}
                onBeginRename={onBeginRename}
                onToggleHero={onToggleHero}
                onOpenFineTune={onOpenFineTune}
                onSendToDrawer={onSendToDrawer}
              />
              {rename?.entityId === picked.entity_id ? (
                <MapRename
                  rename={rename}
                  busyEntity={busyEntity}
                  onRenameChange={onRenameChange}
                  onSaveRename={onSaveRename}
                  onCancelRename={onCancelRename}
                />
              ) : null}
              <p className="kd-map-drawer-help">
                “Show on whole floor” keeps a device in view on the whole-floor Map. Other devices show when you open their room.
              </p>
            </>
          ) : (
            <p className="kd-map-drawer-help">Tap a device to see its settings here. Drag it to its real spot.</p>
          )}
          <div className="kd-map-waiting">
            <h3>Waiting for a spot <span>{unsortedAll.length}</span></h3>
            {unsorted.slice(0, WAITING_SHOWN).map((device) => (
              <div key={device.entity_id} className="kd-map-waiting-row">
                <span><strong>{device.display_name}</strong><small>{device.entity_id}</small></span>
                <button
                  className="kd-button btn btn-quiet"
                  type="button"
                  aria-label={`Place ${device.display_name} on the ${floorName(selectedFloor)} floor`}
                  disabled={busyEntity !== null || !selected?.rooms.length}
                  onClick={() => onPlaceAnywhere(device)}
                >
                  Place
                </button>
              </div>
            ))}
            {unsorted.length > WAITING_SHOWN ? <p className="kd-map-drawer-help">{unsorted.length - WAITING_SHOWN} more in the list below.</p> : null}
            {unsorted.length > 0 && !selected?.rooms.length ? <p className="kd-map-drawer-help">Box a room on this floor first.</p> : null}
          </div>
        </aside>
        </div>
      </div>

      <div className="card kd-card kd-map-placed">
        <div className="kd-card-title">
          <div>
            <p className="label">On the map</p>
            <h2>Devices on the {floorName(selectedFloor)} floor</h2>
          </div>
          <span className="kd-state">
            {filterActive
              ? `${mappedOnFloor.length} of ${mappedOnFloorAll.length} on the map`
              : `${mappedOnFloorAll.length} on the map`}
          </span>
        </div>
        <p className="kd-map-drawer-help">
          To change a device&apos;s room, pick the room and choose “Move on map”.
          “Take off map” puts it back with the devices waiting for a room.
          Hidden devices stay in this list so you can show them again. With a
          keyboard, arrow keys move the selected device one step; hold Shift
          for five.
        </p>
        <div className="kd-map-placed-list">
          {mappedOnFloor.map((device) => {
            const renaming = rename?.entityId === device.entity_id;
            const choice = roomChoices[device.entity_id] ?? device.room ?? '';
            return (
              <article className="kd-map-placed-row" key={device.entity_id}>
                <div className="kd-map-device-name">
                  <span className={`kd-map-kind kd-map-kind-${device.kind}`} aria-hidden="true">
                    <MapDeviceGlyph kind={device.kind} />
                  </span>
                  <span>
                    <strong>{device.display_name}</strong>
                    <small>
                      {roomLabels.get(device.room!) ?? device.room}
                      {' · '}
                      {device.entity_id}
                      {device.hidden ? ' · hidden from everyone’s map' : ' · visible'}
                      {missingFromHouse?.has(device.entity_id)
                        ? ' · no longer in Home Assistant'
                        : ''}
                    </small>
                  </span>
                  <MapDriveByField
                    device={device}
                    remoteCapable={remoteCapableEntityIds.has(device.entity_id)}
                    busyEntity={busyEntity}
                    onChange={onDriveByChange}
                  />
                </div>

                <label className="kd-field kd-map-room">
                  <span>Room</span>
                  <select
                    value={choice}
                    disabled={busyEntity !== null}
                    onChange={(event) => {
                      const roomId = event.currentTarget.value;
                      onRoomChoice(device, roomId);
                    }}
                  >
                    {mapping.floors.flatMap((floor) => (
                      floor.rooms.map((room) => (
                        <option key={room.id} value={room.id}>
                          {room.label} · {floorName(floor.floor)} floor
                        </option>
                      ))
                    ))}
                  </select>
                </label>

                <div className="kd-map-unsorted-actions">
                  <button
                    className="kd-button btn btn-quiet"
                    type="button"
                    disabled={!choice || busyEntity !== null}
                    onClick={() => onBeginPlace(device)}
                  >
                    Move on map
                  </button>
                  <MapDeviceActions
                    device={device}
                    renaming={renaming}
                    busyEntity={busyEntity}
                    onToggleHidden={onToggleHidden}
                    onBeginRename={onBeginRename}
                    onToggleHero={onToggleHero}
                    onOpenFineTune={onOpenFineTune}
                    onSendToDrawer={onSendToDrawer}
                  />
                </div>

                {renaming && rename ? (
                  <MapRename
                    rename={rename}
                    busyEntity={busyEntity}
                    onRenameChange={onRenameChange}
                    onSaveRename={onSaveRename}
                    onCancelRename={onCancelRename}
                  />
                ) : null}
              </article>
            );
          })}
          {mappedOnFloorAll.length === 0 ? (
            <p className="meta">No devices on this floor yet.</p>
          ) : mappedOnFloor.length === 0 ? (
            <p className="meta">No devices on this floor match your search.</p>
          ) : null}
        </div>
      </div>

      <div className="card kd-card kd-map-drawer">
        <div className="kd-card-title">
          <div>
            <p className="label">Not on the map yet</p>
            <h2>Devices waiting for a room</h2>
          </div>
          <span className="kd-state">
            {filterActive
              ? `${unsorted.length} of ${unsortedAll.length} waiting`
              : `${unsortedAll.length} waiting`}
          </span>
        </div>
        <p className="kd-map-drawer-help">
          Pick a room, choose “Place on map”, then tap the right spot. Hide a
          device you never want on the map; it stays in this list.
        </p>
        <div className="kd-map-drawer-list">
          {unsorted.map((device) => {
            const choice = roomChoices[device.entity_id] ?? '';
            const renaming = rename?.entityId === device.entity_id;
            return (
              <article className="kd-map-drawer-row" key={device.entity_id}>
                <div className="kd-map-device-name">
                  <span className={`kd-map-kind kd-map-kind-${device.kind}`} aria-hidden="true">
                    <MapDeviceGlyph kind={device.kind} />
                  </span>
                  <span>
                    <strong>{device.display_name}</strong>
                    <small>
                      {device.kind} · {device.entity_id}
                      {device.hidden ? ' · hidden from everyone’s map' : ''}
                      {missingFromHouse?.has(device.entity_id)
                        ? ' · no longer in Home Assistant'
                        : ''}
                    </small>
                  </span>
                  <MapDriveByField
                    device={device}
                    remoteCapable={remoteCapableEntityIds.has(device.entity_id)}
                    busyEntity={busyEntity}
                    onChange={onDriveByChange}
                  />
                </div>

                <label className="kd-field kd-map-room">
                  <span>Room</span>
                  <select
                    value={choice}
                    disabled={busyEntity !== null}
                    onChange={(event) => {
                      const roomId = event.currentTarget.value;
                      onRoomChoice(device, roomId);
                    }}
                  >
                    <option value="">Pick a room…</option>
                    {mapping.floors.flatMap((floor) => (
                      floor.rooms.map((room) => (
                        <option key={room.id} value={room.id}>
                          {room.label} · {floorName(floor.floor)} floor
                        </option>
                      ))
                    ))}
                  </select>
                </label>

                <div className="kd-map-unsorted-actions">
                  <button
                    className="kd-button kd-button-primary btn"
                    type="button"
                    disabled={!choice || busyEntity !== null}
                    onClick={() => onBeginPlace(device)}
                  >
                    Place on map
                  </button>
                  <MapDeviceActions
                    device={device}
                    renaming={renaming}
                    busyEntity={busyEntity}
                    onToggleHidden={onToggleHidden}
                    onBeginRename={onBeginRename}
                  />
                </div>

                {renaming && rename ? (
                  <MapRename
                    rename={rename}
                    busyEntity={busyEntity}
                    onRenameChange={onRenameChange}
                    onSaveRename={onSaveRename}
                    onCancelRename={onCancelRename}
                  />
                ) : null}
              </article>
            );
          })}
          {mapping.devices.length === 0 ? (
            <p className="meta">No devices yet. Choose “Check for new devices” above to bring them in from Home Assistant.</p>
          ) : unsortedAll.length === 0 ? (
            <p className="meta">Every device has a room.</p>
          ) : unsorted.length === 0 ? (
            <p className="meta">No waiting devices match your search.</p>
          ) : null}
        </div>
      </div>
      {fineTuneDevice ? (
        <KeeperRoomFineTune
          mapping={mapping}
          device={fineTuneDevice}
          previewPosition={roomPreviewPositions[fineTuneDevice.entity_id]}
          busyEntity={busyEntity}
          onClose={onCloseFineTune}
          onToggleHero={onToggleHero}
          onReset={onResetRoomPosition}
          onPointerDown={onRoomMarkerPointerDown}
          onPointerMove={onRoomMarkerPointerMove}
          onPointerUp={onRoomMarkerPointerUp}
          onPointerCancel={onRoomMarkerPointerCancel}
          onLostPointerCapture={onRoomMarkerLostPointerCapture}
          onKeyDown={onRoomMarkerKeyDown}
        />
      ) : null}
    </section>
  );
}

export function KeeperSpellsManager({
  spells,
  zones,
  candidates,
  query,
  busySpell,
  notice,
  onQueryChange,
  onAdd,
  onEdit,
  onRemove,
}: {
  spells: readonly MapSpell[];
  zones: readonly MapSpellZone[];
  candidates: readonly MapSpellCandidate[];
  query: string;
  busySpell: number | string | null;
  notice?: string;
  onQueryChange: (value: string) => void;
  onAdd: (candidate: MapSpellCandidate) => void;
  onEdit: (spell: MapSpell, patch: MapSpellPatch) => void;
  onRemove: (spell: MapSpell) => void;
}) {
  const registered = new Set(spells.map((spell) => spell.entity_id));
  const needle = query.trim().toLowerCase();
  const available = candidates.filter((candidate) => (
    !registered.has(candidate.entity_id)
    && (
      !needle
      || candidate.display_name.toLowerCase().includes(needle)
      || candidate.entity_id.toLowerCase().includes(needle)
    )
  ));
  const busy = busySpell !== null;

  function submitEdit(event: FormEvent<HTMLFormElement>, spell: MapSpell) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const zone = String(data.get('zone') ?? '');
    onEdit(spell, {
      display_name: String(data.get('display_name') ?? ''),
      glyph: String(data.get('glyph') ?? ''),
      cast_by: data.get('cast_by') === 'all' ? 'all' : 'adults',
      zone: zone === '' ? null : zone,
    });
  }

  return (
    <section className="card kd-card kd-map-spells" aria-labelledby="kd-map-spells-heading">
      <div className="kd-card-title">
        <div>
          <p className="label">Spells</p>
          <h2 id="kd-map-spells-heading">Choose the spells on the Map</h2>
        </div>
        <span className="kd-state">{spells.length} added</span>
      </div>
      <p className="kd-map-spells-help">
        A spell is a button on the Map that runs a Home Assistant scene, script,
        or automation. Only the ones you add here appear on the Map.
      </p>
      {notice ? <p className="kd-notice" role="status">{notice}</p> : null}

      <div className="kd-map-spells-grid">
        <div className="kd-map-spellbook" aria-label="Spells on the Map">
          <h3>On the Map</h3>
          {spells.map((spell, index) => (
            <form
              className="kd-map-spell-row"
              key={`${spell.id}:${spell.display_name}:${spell.glyph}:${spell.cast_by}:${spell.zone ?? ''}`}
              onSubmit={(event) => submitEdit(event, spell)}
            >
              <label className="kd-field kd-map-spell-glyph">
                <span>Symbol</span>
                <input
                  name="glyph"
                  defaultValue={spell.glyph}
                  maxLength={8}
                  aria-label={`Symbol for ${spell.display_name}`}
                  disabled={busy}
                />
              </label>
              <label className="kd-field kd-map-spell-name">
                <span>Name</span>
                <input
                  name="display_name"
                  defaultValue={spell.display_name}
                  maxLength={80}
                  disabled={busy}
                />
                <small>{spell.entity_id}</small>
              </label>
              <label className="kd-field kd-map-spell-audience">
                <span>Who can use it</span>
                <select name="cast_by" defaultValue={spell.cast_by} disabled={busy}>
                  <option value="adults">Adults only</option>
                  <option value="all">Everyone</option>
                </select>
              </label>
              <label className="kd-field kd-map-spell-zone">
                <span>Where it applies</span>
                <select name="zone" defaultValue={spell.zone ?? ''} disabled={busy}>
                  <option value="">The whole house</option>
                  <optgroup label="Areas">
                    {zones.filter((zone) => zone.kind === 'area').map((zone) => (
                      <option key={zone.id} value={zone.id}>{zone.label}</option>
                    ))}
                  </optgroup>
                  <optgroup label="Rooms">
                    {zones.filter((zone) => zone.kind === 'room').map((zone) => (
                      <option key={zone.id} value={zone.id}>{zone.label}</option>
                    ))}
                  </optgroup>
                </select>
              </label>
              <div className="kd-map-spell-actions">
                <button
                  className="kd-button btn btn-quiet"
                  type="button"
                  aria-label={`Move ${spell.display_name} up`}
                  disabled={busy || index === 0}
                  onClick={() => onEdit(spell, { sort: index - 1 })}
                >
                  ↑
                </button>
                <button
                  className="kd-button btn btn-quiet"
                  type="button"
                  aria-label={`Move ${spell.display_name} down`}
                  disabled={busy || index === spells.length - 1}
                  onClick={() => onEdit(spell, { sort: index + 1 })}
                >
                  ↓
                </button>
                <button className="kd-button kd-button-primary btn" type="submit" disabled={busy}>
                  Save
                </button>
                <button
                  className="kd-button btn btn-quiet btn-danger"
                  type="button"
                  aria-label={`Remove ${spell.display_name}`}
                  disabled={busy}
                  onClick={() => onRemove(spell)}
                >
                  Remove
                </button>
              </div>
            </form>
          ))}
          {spells.length === 0 ? (
            <p className="meta">No spells yet. Add one from the list of Home Assistant items.</p>
          ) : null}
        </div>

        <div className="kd-map-spell-browser">
          <h3>Add from Home Assistant</h3>
          <label className="kd-field">
            <span>Find a scene, script, or automation</span>
            <input
              type="search"
              value={query}
              placeholder="Search by name…"
              onChange={(event) => onQueryChange(event.currentTarget.value)}
            />
          </label>
          <div className="kd-map-spell-candidates">
            {available.map((candidate) => (
              <article className="kd-map-spell-candidate" key={candidate.entity_id}>
                <span>
                  <strong>{candidate.display_name}</strong>
                  <small>{candidate.domain} · {candidate.entity_id}</small>
                </span>
                <button
                  className="kd-button kd-button-primary btn"
                  type="button"
                  aria-label={`Add ${candidate.display_name}`}
                  disabled={busy}
                  onClick={() => onAdd(candidate)}
                >
                  Add
                </button>
              </article>
            ))}
            {available.length === 0 ? (
              <p className="meta">
                {candidates.length === 0
                  ? 'Choose “Check for new devices” above to load them from Home Assistant.'
                  : 'Nothing left to add matches this search.'}
              </p>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

export function KeeperMapArea({
  assetSources,
}: {
  assetSources?: Partial<Record<FloorNumber, string>>;
} = {}) {
  // Only the mapping is kept. The live devices (the state read below) are never kept, so which rows are remote
  // capable waits for the fresh answer and draws nothing until it arrives.
  const [mapping, setMapping] = useState<MapMapping | null>(() => kept(() => api.mapMapping()) ?? null);
  const [selectedFloor, setSelectedFloor] = useState<FloorNumber>(1);
  const leaveRoomDraft = useRef<(() => boolean) | null>(null);
  const [roomChoices, setRoomChoices] = useState<Record<string, string>>({});
  // The rename holds only what the Keeper typed; the field shows the device's name as the server has it until then
  // (draft.ts), so a rename opened on the kept map follows the fresh one and no answer replaces typed letters.
  const [renameEdit, setRenameEdit] = useState<{ entityId: string; edit: Edit<string> } | null>(null);
  const [placing, setPlacing] = useState<Placement | null>(null);
  const [placementPoint, setPlacementPoint] = useState<MapPoint | null>(null);
  const [fineTuneEntityId, setFineTuneEntityId] = useState<string | null>(null);
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
  const [previewPositions, setPreviewPositions] = useState<Record<string, MapPoint>>({});
  const [roomPreviewPositions, setRoomPreviewPositions] = useState<Record<string, MapPoint>>({});
  const [busyEntity, setBusyEntity] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<MapKindFilter>('all');
  const [showNames, setShowNamesState] = useState(() => (
    readKeeperNamesPreference(localStorage)
  ));
  const [refreshing, setRefreshing] = useState(false);
  const [spellQuery, setSpellQuery] = useState('');
  const [busySpell, setBusySpell] = useState<number | string | null>(null);
  const [missingFromHouse, setMissingFromHouse] = useState<ReadonlySet<string>>(
    new Set<string>(),
  );
  const [remoteCapableEntityIds, setRemoteCapableEntityIds] = useState<ReadonlySet<string>>(
    new Set<string>(),
  );
  const busyRef = useRef(false);
  // An answer to a map read sent before the last successful write here never lands: it is read again (draft.ts).
  const saves = useRef(0);
  const dragRef = useRef<DragState | null>(null);
  const roomDragRef = useRef<DragState | null>(null);

  function setShowNames(next: boolean) {
    writeKeeperNamesPreference(localStorage, next);
    setShowNamesState(next);
  }

  useEffect(() => {
    let live = true;
    readSince(saves, () => Promise.all([api.mapMapping(), api.mapState()]))
      .then(([nextMapping, nextState]) => {
        if (!live) return;
        setMapping(nextMapping);
        setRemoteCapableEntityIds(new Set(
          nextState.devices.flatMap((device) => (
            device.kind === 'media' && device.extra?.remote
              ? [device.entity_id]
              : []
          )),
        ));
      })
      .catch((error: unknown) => {
        if (!live) return;
        if (isRefusal(error)) setMapping(null);     // a refused page comes down; any other failure keeps it (ISC-94, ISC-36)
        setNotice(mapKeeperMessage(error));
      });
    return () => {
      live = false;
    };
  }, []);

  function clearPreview(entityId: string) {
    setPreviewPositions((current) => {
      if (!(entityId in current)) return current;
      const next = { ...current };
      delete next[entityId];
      return next;
    });
  }

  function clearRoomPreview(entityId: string) {
    setRoomPreviewPositions((current) => {
      if (!(entityId in current)) return current;
      const next = { ...current };
      delete next[entityId];
      return next;
    });
  }

  async function save(
    patch: MapMappingPatch,
    success: (updated: MapMappingDevice) => string,
    rollback?: () => void,
  ): Promise<MapMappingDevice | null> {
    if (busyRef.current) return null;
    const entityId = patch.entity_id;
    const previous = mapping?.devices.find((device) => device.entity_id === entityId);
    if (!previous) return null;
    busyRef.current = true;
    setBusyEntity(entityId);
    setNotice('');
    setMapping((current) => current ? applyMapMappingPatch(current, patch) : current);
    // Counted as it is sent as well as when it lands: the map shows the change before the answer, and a read landing
    // in between would take the change off the map until the answer put it back.
    saveLanded(saves);
    try {
      const updated = await api.updateMapMapping(patch);
      saveLanded(saves);
      setMapping((current) => current ? replaceMappedDevice(current, updated) : current);
      clearPreview(entityId);
      clearRoomPreview(entityId);
      setNotice(success(updated));
      return updated;
    } catch (error) {
      setMapping((current) => current ? replaceMappedDevice(current, previous) : current);
      clearPreview(entityId);
      clearRoomPreview(entityId);
      rollback?.();
      setNotice(mapKeeperMessage(error));
      return null;
    } finally {
      busyRef.current = false;
      setBusyEntity(null);
    }
  }

  function beginDrag(
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) {
    if (busyRef.current || placing) {
      event.stopPropagation();
      return;
    }
    const plan = event.currentTarget.closest<HTMLElement>('.kd-map-plan');
    if (!plan) return;
    const bounds = plan.getBoundingClientRect();
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    event.stopPropagation();
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(pointerId);
    } catch {
      // Pointer capture is a reliability aid, not a prerequisite. Synthetic
      // pointers and older WebKit surfaces can reject it while still sending
      // the move/up events needed to finish the drag.
    }
    dragRef.current = {
      entityId: device.entity_id,
      pointerId,
      bounds,
      startX,
      startY,
      moved: false,
    };
  }

  function moveDrag(
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) {
    const drag = dragRef.current;
    if (
      !drag
      || drag.entityId !== device.entity_id
      || drag.pointerId !== event.pointerId
    ) {
      return;
    }
    const point = keeperMapPoint(drag.bounds, event.clientX, event.clientY, MAP_HOUSE_BOX);
    const moved = (
      Math.abs(event.clientX - drag.startX) > 2
      || Math.abs(event.clientY - drag.startY) > 2
    );
    drag.moved = drag.moved || moved;
    const entityId = device.entity_id;
    event.stopPropagation();
    event.preventDefault();
    setPreviewPositions((current) => ({ ...current, [entityId]: point }));
  }

  function endDrag(
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) {
    const drag = dragRef.current;
    if (
      !drag
      || drag.entityId !== device.entity_id
      || drag.pointerId !== event.pointerId
    ) {
      return;
    }
    const point = keeperMapPoint(drag.bounds, event.clientX, event.clientY, MAP_HOUSE_BOX);
    const moved = drag.moved;
    const pointerId = drag.pointerId;
    const entityId = device.entity_id;
    dragRef.current = null;
    event.stopPropagation();
    releaseMapPointer(event.currentTarget, pointerId);
    if (!moved) {
      clearPreview(entityId);
      return;
    }
    const patch = mapping
      ? composeFloorDragPatch(
          mapping,
          device,
          drag.bounds,
          { x: drag.startX, y: drag.startY },
          { x: event.clientX, y: event.clientY },
        )
      : { entity_id: entityId, x: point.x, y: point.y };
    const movedInto = patch.room && mapping
      ? mapRoomLabel(mapping, patch.room)
      : null;
    void save(
      patch,
      (updated) => (
        movedInto
          ? `${updated.display_name} moved into the ${movedInto}.`
          : `${updated.display_name} is in its new spot.`
      ),
    );
  }

  function cancelDrag(
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) {
    const drag = dragRef.current;
    if (!drag || drag.entityId !== device.entity_id) return;
    const pointerId = drag.pointerId;
    const entityId = device.entity_id;
    dragRef.current = null;
    event.stopPropagation();
    releaseMapPointer(event.currentTarget, pointerId);
    clearPreview(entityId);
  }

  function moveWithKeyboard(
    event: KeyboardEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) {
    if (busyRef.current || placing || device.x === null || device.y === null) return;
    const point = moveKeeperMapPoint(
      { x: device.x, y: device.y },
      event.key,
      event.shiftKey,
    );
    if (!point) return;
    event.preventDefault();
    event.stopPropagation();
    void save(
      { entity_id: device.entity_id, x: point.x, y: point.y },
      (updated) => `${updated.display_name} is in its new spot.`,
    );
  }

  function beginRoomDrag(
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) {
    if (busyRef.current) return;
    const plan = event.currentTarget.closest<HTMLElement>('.kd-map-room-plan');
    if (!plan) return;
    const pointerId = event.pointerId;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(pointerId);
    } catch {
      // The room sheet keeps working when synthetic pointers or older WebKit
      // decline capture, matching the floor-drag reliability contract.
    }
    roomDragRef.current = {
      entityId: device.entity_id,
      pointerId,
      bounds: plan.getBoundingClientRect(),
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
  }

  function moveRoomDrag(
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) {
    const drag = roomDragRef.current;
    if (
      !drag
      || drag.entityId !== device.entity_id
      || drag.pointerId !== event.pointerId
    ) return;
    const point = keeperRoomPoint(drag.bounds, event.clientX, event.clientY);
    drag.moved = drag.moved
      || Math.abs(event.clientX - drag.startX) > 2
      || Math.abs(event.clientY - drag.startY) > 2;
    const entityId = device.entity_id;
    event.preventDefault();
    setRoomPreviewPositions((current) => ({ ...current, [entityId]: point }));
  }

  function endRoomDrag(
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) {
    const drag = roomDragRef.current;
    if (
      !drag
      || drag.entityId !== device.entity_id
      || drag.pointerId !== event.pointerId
    ) return;
    const point = keeperRoomPoint(drag.bounds, event.clientX, event.clientY);
    const moved = drag.moved;
    const pointerId = drag.pointerId;
    roomDragRef.current = null;
    releaseMapPointer(event.currentTarget, pointerId);
    if (!moved) {
      clearRoomPreview(device.entity_id);
      return;
    }
    void save(
      { entity_id: device.entity_id, room_x: point.x, room_y: point.y },
      (updated) => `${updated.display_name} has its new spot in the room.`,
    );
  }

  function cancelRoomDrag(
    event: PointerEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) {
    const drag = roomDragRef.current;
    if (!drag || drag.entityId !== device.entity_id) return;
    const pointerId = drag.pointerId;
    roomDragRef.current = null;
    releaseMapPointer(event.currentTarget, pointerId);
    clearRoomPreview(device.entity_id);
  }

  function moveRoomWithKeyboard(
    event: KeyboardEvent<HTMLButtonElement>,
    device: MapMappingDevice,
  ) {
    if (busyRef.current || !mapping || !device.room) return;
    const art = mapping.roomArt[device.room];
    if (!art) return;
    const current = roomPreviewPositions[device.entity_id]
      ?? roomDeviceCoords(device, art.crop);
    if (!current) return;
    const point = moveKeeperRoomPoint(current, event.key, event.shiftKey);
    if (!point) return;
    event.preventDefault();
    void save(
      { entity_id: device.entity_id, room_x: point.x, room_y: point.y },
      (updated) => `${updated.display_name} has its new spot in the room.`,
    );
  }

  function toggleHero(device: MapMappingDevice) {
    void save(
      { entity_id: device.entity_id, hero: device.hero === 1 ? 0 : 1 },
      (updated) => (
        updated.hero === 1
          ? `${updated.display_name} now shows on the whole floor.`
          : `${updated.display_name} now shows only in its room.`
      ),
    );
  }

  function resetRoomPosition(device: MapMappingDevice) {
    void save(
      { entity_id: device.entity_id, room_x: null, room_y: null },
      (updated) => `${updated.display_name} is back to its usual spot in the room.`,
    );
  }

  function sendToDrawer(device: MapMappingDevice) {
    setFineTuneEntityId((current) => (
      current === device.entity_id ? null : current
    ));
    void save(
      {
        entity_id: device.entity_id,
        room: null,
        floor: null,
        x: null,
        y: null,
        room_x: null,
        room_y: null,
      },
      (updated) => `${updated.display_name} is off the map and waiting for a room.`,
    );
  }

  async function askTheHouse() {
    if (busyRef.current || refreshing) return;
    setRefreshing(true);
    setNotice('');
    try {
      const report = await api.refreshMapMapping();
      const next = await api.mapMapping();
      setMapping(next);
      setMissingFromHouse(new Set(report.missing));
      setNotice(mapRefreshNotice(report));
    } catch (error) {
      setNotice(mapKeeperMessage(error));
    } finally {
      setRefreshing(false);
    }
  }

  function replaceSpell(updated: MapSpell) {
    setMapping((current) => current ? {
      ...current,
      spells: current.spells
        .map((spell) => spell.id === updated.id ? updated : spell)
        .toSorted((left, right) => left.sort - right.sort || left.id - right.id),
    } : current);
  }

  async function addSpell(candidate: MapSpellCandidate) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusySpell(candidate.entity_id);
    setNotice('');
    try {
      const spell = await api.addMapSpell({ entity_id: candidate.entity_id });
      saveLanded(saves);
      setMapping((current) => current ? {
        ...current,
        spells: [...current.spells, spell]
          .toSorted((left, right) => left.sort - right.sort || left.id - right.id),
      } : current);
      setNotice(`${spell.display_name} is now on the Map.`);
    } catch (error) {
      setNotice(mapKeeperMessage(error));
    } finally {
      busyRef.current = false;
      setBusySpell(null);
    }
  }

  async function editSpell(spell: MapSpell, patch: MapSpellPatch) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusySpell(spell.id);
    setNotice('');
    try {
      const updated = await api.updateMapSpell(spell.id, patch);
      saveLanded(saves);
      replaceSpell(updated);
      if ('sort' in patch) {
        const refreshed = await api.mapMapping();
        setMapping(refreshed);
        setNotice(`${updated.display_name} moved in the list.`);
      } else {
        setNotice(`${updated.display_name} has been updated.`);
      }
    } catch (error) {
      setNotice(mapKeeperMessage(error));
    } finally {
      busyRef.current = false;
      setBusySpell(null);
    }
  }

  async function removeSpell(spell: MapSpell) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusySpell(spell.id);
    setNotice('');
    try {
      await api.removeMapSpell(spell.id);
      saveLanded(saves);
      setMapping((current) => current ? {
        ...current,
        spells: current.spells
          .filter((candidate) => candidate.id !== spell.id)
          .map((candidate, sort) => ({ ...candidate, sort })),
      } : current);
      setNotice(`${spell.display_name} is off the Map.`);
    } catch (error) {
      setNotice(mapKeeperMessage(error));
    } finally {
      busyRef.current = false;
      setBusySpell(null);
    }
  }

  function beginPlace(device: MapMappingDevice) {
    const roomId = roomChoices[device.entity_id] ?? device.room ?? undefined;
    const floor = mapping?.floors.find((candidate) => (
      candidate.rooms.some((room) => room.id === roomId)
    ))?.floor;
    const point = mapping && roomId ? keeperRoomCenter(mapping, roomId) : null;
    if (!roomId || !floor || !point || !mayTurnTo(floor)) return;
    setSelectedFloor(floor);
    setPlacing({ entityId: device.entity_id, roomId });
    setPlacementPoint(point);
    setNotice(
      `Choose a point on the ${floorName(floor)} floor for ${device.display_name}. `
      + 'Use the arrow keys and Enter, or tap the map.',
    );
  }

  function placeAnywhere(device: MapMappingDevice) {
    setPlacing({ entityId: device.entity_id, roomId: null });
    setPlacementPoint({
      x: (MAP_HOUSE_BOX.x + MAP_HOUSE_BOX.w / 2) / MAP_PLAN.canvas.width * 100,
      y: (MAP_HOUSE_BOX.y + MAP_HOUSE_BOX.h / 2) / MAP_PLAN.canvas.height * 100,
    });
    setNotice(`Tap where ${device.display_name} belongs, or use the arrow keys and Enter.`);
  }

  function moveToRoom(device: MapMappingDevice, roomId: string) {
    const floor = mapping?.floors.find((candidate) => candidate.rooms.some((room) => room.id === roomId));
    const point = mapping && keeperRoomCenter(mapping, roomId);
    if (!mapping || !floor || !point || !mayTurnTo(floor.floor)) return;
    setSelectedFloor(floor.floor);
    void save(
      { entity_id: device.entity_id, room: roomId, floor: floor.floor, x: point.x, y: point.y, room_x: null, room_y: null },
      (updated) => `${updated.display_name} moved into the ${mapRoomLabel(mapping, roomId)}. Drag it to its real spot.`,
    );
  }

  /** The room editor above shares this floor, and turning it would drop a room that is not saved yet. */
  function mayTurnTo(floor: FloorNumber): boolean {
    if (floor === selectedFloor || !leaveRoomDraft.current || leaveRoomDraft.current()) return true;
    setNotice('Save or cancel the room you are drawing first.');
    return false;
  }

  function showFloor(floor: FloorNumber) {
    if (!mayTurnTo(floor)) return;
    setSelectedFloor(floor);
    setFineTuneEntityId(null);
    setSelectedEntityId(null);
    cancelPlacement();
  }

  function cancelPlacement() {
    setPlacing(null);
    setPlacementPoint(null);
    setNotice('');
  }

  function commitPlacement(point: MapPoint) {
    if (!mapping || !placing || busyRef.current) return;
    const floor = mapping.floors.find(({ floor }) => floor === selectedFloor);
    // The tapped point outranks the picked room: landing squarely inside a
    // different room's crop places the mark THERE, so room never goes stale.
    const derived = deriveRoomAtPoint(
      mapping,
      selectedFloor,
      point,
      placing.roomId,
    );
    const wanted = derived ?? placing.roomId ?? nearestRoomId(mapping, selectedFloor, point);
    const room = floor?.rooms.find(({ id }) => id === wanted)
      ?? floor?.rooms.find(({ id }) => id === placing.roomId);
    if (!room) return;
    const placement = placing;
    const device = mapping.devices.find(({ entity_id }) => entity_id === placement.entityId);
    // On a house's own plan a new light or speaker shows on the whole floor, like the ones an area brings in.
    // One a Keeper has placed before keeps the choice made for it.
    const shows = mapping.planPictures && device?.room === null && device.placed_by === null && isMapPinInteractive(device);
    setSelectedEntityId(placement.entityId);
    setPlacing(null);
    setPlacementPoint(null);
    void save(
      {
        entity_id: placement.entityId,
        room: room.id,
        floor: selectedFloor,
        x: point.x,
        y: point.y,
        room_x: null,
        room_y: null,
        hidden: false,
        ...(shows ? { hero: 1 as const } : {}),
      },
      (updated) => `${updated.display_name} is now placed in ${room.label}.`,
      () => {
        setPlacing(placement);
        setPlacementPoint(point);
      },
    );
  }

  function activatePlacement(event: MouseEvent<HTMLButtonElement>) {
    if (!placementPoint) return;
    if (event.detail === 0) {
      commitPlacement(placementPoint);
      return;
    }
    const plan = typeof event.currentTarget.closest === 'function'
      ? event.currentTarget.closest<HTMLElement>('.kd-map-plan')
      : null;
    const bounds = (plan ?? event.currentTarget).getBoundingClientRect();
    commitPlacement(composeFloorPlacementPoint(bounds, event.clientX, event.clientY));
  }

  function placeWithKeyboard(event: KeyboardEvent<HTMLButtonElement>) {
    if (!placementPoint || busyRef.current) return;
    const action = keeperPlacementKey(placementPoint, event.key, event.shiftKey);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action.kind === 'move') {
      setPlacementPoint(action.point);
      setNotice(
        `Position ${action.point.x}, ${action.point.y}. `
        + 'Press Enter to place it or Escape to cancel.',
      );
      return;
    }
    if (action.kind === 'cancel') {
      cancelPlacement();
      return;
    }
    commitPlacement(action.point);
  }

  if (!mapping) {
    return (
      <section className="kd-section kd-map" aria-labelledby="kd-map-heading">
        <div className="kd-section-head">
          <div>
            <p className="label">The Marauder&apos;s Map</p>
            <h1 id="kd-map-heading">Put each device where it belongs</h1>
          </div>
        </div>
        {notice ? (
          <p className="kd-notice" role="alert">{notice}</p>
        ) : (
          <p className="meta">Opening the map drawer…</p>
        )}
      </section>
    );
  }

  const renamedDevice = renameEdit ? mapping.devices.find((device) => device.entity_id === renameEdit.entityId) : undefined;
  const rename: RenameDraft | null = renameEdit
    ? { entityId: renameEdit.entityId, value: shown(renameEdit.edit, renamedDevice?.display_name ?? '') }
    : null;

  return (
    <Fragment>
      <section className="kd-section kd-map">
        <KeeperFloorPlan
          mapping={mapping}
          floor={selectedFloor}
          onFloor={showFloor}
          leave={leaveRoomDraft}
          onMapping={(next) => {
            saveLanded(saves);
            setMapping(next);
          }}
        />
      </section>
      <KeeperMapEditor
      mapping={mapping}
      selectedFloor={selectedFloor}
      roomChoices={roomChoices}
      rename={rename}
      placing={placing}
      placementPoint={placementPoint}
      fineTuneEntityId={fineTuneEntityId}
      assetSources={assetSources}
      previewPositions={previewPositions}
      roomPreviewPositions={roomPreviewPositions}
      busyEntity={busyEntity ?? (busySpell !== null ? 'spell' : null)}
      notice={notice}
      query={query}
      kindFilter={kindFilter}
      showNames={showNames}
      refreshing={refreshing}
      missingFromHouse={missingFromHouse}
      remoteCapableEntityIds={remoteCapableEntityIds}
      onQueryChange={setQuery}
      onKindFilterChange={setKindFilter}
      onShowNamesChange={setShowNames}
      onRefresh={() => void askTheHouse()}
      onSendToDrawer={sendToDrawer}
      onFloorChange={showFloor}
      selectedEntityId={selectedEntityId}
      onSelect={setSelectedEntityId}
      onPlaceAnywhere={placeAnywhere}
      onMoveToRoom={moveToRoom}
      onRoomChoice={(device, roomId) => {
        const entityId = device.entity_id;
        setRoomChoices((current) => ({ ...current, [entityId]: roomId }));
      }}
      onBeginPlace={beginPlace}
      onCancelPlace={cancelPlacement}
      onPlanActivate={activatePlacement}
      onPlanKeyDown={placeWithKeyboard}
      onMarkerPointerDown={beginDrag}
      onMarkerPointerMove={moveDrag}
      onMarkerPointerUp={endDrag}
      onMarkerPointerCancel={cancelDrag}
      onMarkerLostPointerCapture={cancelDrag}
      onMarkerKeyDown={moveWithKeyboard}
      onToggleHero={toggleHero}
      onOpenFineTune={(device) => setFineTuneEntityId(device.entity_id)}
      onCloseFineTune={() => setFineTuneEntityId(null)}
      onResetRoomPosition={resetRoomPosition}
      onRoomMarkerPointerDown={beginRoomDrag}
      onRoomMarkerPointerMove={moveRoomDrag}
      onRoomMarkerPointerUp={endRoomDrag}
      onRoomMarkerPointerCancel={cancelRoomDrag}
      onRoomMarkerLostPointerCapture={cancelRoomDrag}
      onRoomMarkerKeyDown={moveRoomWithKeyboard}
      onToggleHidden={(device) => {
        void save(
          { entity_id: device.entity_id, hidden: !device.hidden },
          (updated) => (
            updated.hidden
              ? `${updated.display_name} is hidden from everyone’s map.`
              : `${updated.display_name} is visible again.`
          ),
        );
      }}
      onBeginRename={(device) => {
        setRenameEdit({ entityId: device.entity_id, edit: null });
      }}
      onDriveByChange={(device, driveBy) => {
        void save(
          { entity_id: device.entity_id, drive_by: driveBy },
          (updated) => (
            updated.drive_by === 'all'
              ? `Everyone can control ${updated.display_name}.`
              : `Only adults can control ${updated.display_name}.`
          ),
        );
      }}
      onRenameChange={(value) => {
        setRenameEdit((current) => current ? { ...current, edit: edited(value) } : current);
      }}
      onSaveRename={() => {
        if (!rename?.value.trim()) return;
        const draft = rename;
        const sent = renameEdit?.edit ?? null;
        void save(
          { entity_id: draft.entityId, display_name: draft.value.trim() },
          (updated) => `${updated.display_name} has its new name on the map.`,
        ).then((updated) => {
          // Saved: the rename closes, unless the Keeper typed on while it was in flight.
          if (updated) setRenameEdit((current) => current && current.edit === sent ? null : current);
        });
      }}
      onCancelRename={() => setRenameEdit(null)}
      />
      <KeeperSpellsManager
        spells={mapping.spells}
        zones={mapping.spellZones}
        candidates={mapping.spellEntities}
        query={spellQuery}
        busySpell={busySpell}
        notice={notice}
        onQueryChange={setSpellQuery}
        onAdd={(candidate) => void addSpell(candidate)}
        onEdit={(spell, patch) => void editSpell(spell, patch)}
        onRemove={(spell) => void removeSpell(spell)}
      />
    </Fragment>
  );
}

function mapKeeperMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'The map settings did not load.';
}

function releaseMapPointer(
  target: HTMLButtonElement,
  pointerId: number,
): void {
  try {
    if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
  } catch {
    // Capture may already be gone after pointercancel/lostpointercapture.
  }
}
