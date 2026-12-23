import type {
  CSSProperties,
  KeyboardEvent,
  ReactElement,
  Ref,
} from 'react';
import { useState } from 'react';
import {
  api,
  type MapDevice,
  type MapPanelBlock,
  type MapSpell,
  type MapSpellVerb,
  type MapSpellZone,
} from '../api.ts';
import type { AnswerOrder } from '../answer-order.ts';
import { MAP_PLAN } from '../../../server/modules/map/plan.ts';
import { MAP_HOUSE_BOX, houseCanvasStyle } from './map-house.ts';
import {
  MAP_FOOTPRINT_PATH,
  MAP_POLL_MS,
  MapDogPair,
  MapDeviceGlyph,
  MapPresentation,
  MapSpellsStrip,
  isMapTopDevice,
  mapRoomRegion,
  mapPollDelay,
  patchMapDeviceState,
  type MapSnapshotCard,
} from './Map.tsx';

/**
 * Run a command and fail it when the house refused it: a refusal (a device's
 * cooldown, the house's budget) arrives as HTTP 200 carrying ok: false and the
 * house's own words for why.
 */
export async function houseTook(command: () => Promise<unknown>): Promise<void> {
  const answer = await command() as { ok?: boolean; message?: string } | undefined;
  if (answer?.ok === false) throw new Error(answer.message || 'The house would not take that.');
}

export function PanelMapSpellsCaster({
  spells,
  zones,
}: {
  spells: readonly MapSpell[];
  zones: readonly MapSpellZone[];
}) {
  const [busySpell, setBusySpell] = useState<string | null>(null);
  const [problem, setProblem] = useState('');

  async function cast(spell: MapSpell, verb: MapSpellVerb) {
    setProblem('');
    setBusySpell(spell.entity_id);
    try {
      await houseTook(() => api.panelCastMapSpell(spell.entity_id, verb));
    } catch (error) {
      setProblem(
        error instanceof Error ? error.message : 'That spell would not answer.',
      );
    } finally {
      setBusySpell(null);
    }
  }

  return (
    <MapSpellsStrip
      spells={spells}
      zones={zones}
      busyEntityId={busySpell}
      problem={problem}
      onCast={(spell, verb) => void cast(spell, verb)}
    />
  );
}

type MapPosition = CSSProperties & {
  '--map-x': number;
  '--map-y': number;
};
type MapMiniFootprintPosition = CSSProperties & {
  '--map-step': number;
};

const position = (x: number, y: number): MapPosition => ({
  '--map-x': x,
  '--map-y': y,
});

export function panelMapStateFromBlock(
  block: MapPanelBlock | undefined,
): MapPanelBlock | null {
  return block ?? null;
}

type PanelMapToggleOptions = {
  device: MapDevice;
  setState: (
    update: (current: MapPanelBlock | null) => MapPanelBlock | null,
  ) => void;
  setProblem: (message: string) => void;
  setBusy: (entityId: string, busy: boolean) => void;
  command: (state: 'on' | 'off') => Promise<unknown>;
  /**
   * Asked only when the command fails: has the screen shown something newer
   * for this device since the tap (a read asked after it)? Then that newer
   * state stays, and the failure only tells its reason.
   */
  newerShown: () => boolean;
};

/**
 * Asks for the state the tapped control names ("Turn off" over a lit candle),
 * never a toggle, so a picture older than the house cannot turn a light the
 * wrong way (ISC-190), and shows that state at once. A failed command puts back
 * the state from the tap, unless something newer has been shown since.
 */
export async function runPanelMapToggle({
  device,
  setState,
  setProblem,
  setBusy,
  command,
  newerShown,
}: PanelMapToggleOptions): Promise<boolean> {
  const entityId = device.entity_id;
  const previousState = device.state;
  const asked = previousState === 'on' ? 'off' : 'on';
  setProblem('');
  setState((current) => (
    current ? patchMapDeviceState(current, entityId, asked) : current
  ));
  setBusy(entityId, true);
  try {
    await command(asked);
    return true;
  } catch (error) {
    if (!newerShown()) {
      setState((current) => (
        current
          ? patchMapDeviceState(current, entityId, previousState)
          : current
      ));
    }
    setProblem(
      error instanceof Error ? error.message : 'That candle would not answer.',
    );
    return false;
  } finally {
    setBusy(entityId, false);
  }
}

type PanelMapPollingOptions = {
  visibility: () => DocumentVisibilityState;
  schedule: (run: () => void, delay: number) => number;
  cancel: (timer: number) => void;
  subscribe: (listener: () => void) => () => void;
  /**
   * The order of every answer that writes this map state (the view's own
   * reads and commands share it): a poll's answer is applied, and its success
   * or failure reported, only when nothing newer has been shown or has failed
   * since it was asked. Two polls can overlap when the page becomes visible mid-poll.
   */
  order: AnswerOrder;
  load: () => Promise<MapPanelBlock>;
  apply: (state: MapPanelBlock) => void;
  onSuccess: () => void;
  onFailure: (error: unknown) => void;
};

export function startPanelMapPolling({
  visibility,
  schedule,
  cancel,
  subscribe,
  order,
  load,
  apply,
  onSuccess,
  onFailure,
}: PanelMapPollingOptions): () => void {
  let stopped = false;
  let timer: number | null = null;

  const clearPoll = () => {
    if (timer !== null) cancel(timer);
    timer = null;
  };
  const refresh = async () => {
    const asked = order.ask();
    try {
      const next = await load();
      if (stopped || !order.show(asked)) return;
      apply(next);
      onSuccess();
    } catch (error) {
      // A failure takes its place in the order like an answer: an older read landing after it is not shown.
      if (!stopped && order.show(asked)) onFailure(error);
    }
  };
  const schedulePoll = () => {
    const delay = mapPollDelay(visibility());
    if (stopped || delay === null || timer !== null) return;
    timer = schedule(() => {
      timer = null;
      void refresh().finally(schedulePoll);
    }, delay);
  };
  const refreshWhenVisible = () => {
    clearPoll();
    if (mapPollDelay(visibility()) === null) return;
    void refresh().finally(schedulePoll);
  };

  const unsubscribe = subscribe(refreshWhenVisible);
  schedulePoll();
  return () => {
    stopped = true;
    clearPoll();
    unsubscribe();
  };
}

export function restorePanelMapFocus(opener: HTMLElement | null): void {
  window.requestAnimationFrame(() => {
    if (opener?.isConnected) opener.focus();
  });
}

/**
 * The opened Map is hosted in THE HOUSE's body beside the wall's own Home, so
 * it holds no focus: Escape goes home, and Tab moves on through the page.
 */
function panelMapDialogKey(
  event: KeyboardEvent<HTMLElement>,
  onCollapse: () => void,
): void {
  if (event.defaultPrevented) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    onCollapse();
  }
}

function deviceActive(device: MapDevice): boolean {
  return (
    device.state === 'on'
    || device.state === 'playing'
    || device.extra?.open === true
  );
}

function MiniFloor({
  floor,
  dogs,
  floors,
  devices,
  roomArt,
  housePlan,
  assetBase,
  assetSources,
  onExpand,
}: {
  floor: MapPanelBlock['floors'][number];
  dogs: MapPanelBlock['dogs'];
  floors: MapPanelBlock['floors'];
  devices: MapDevice[];
  roomArt: MapPanelBlock['roomArt'];
  housePlan?: MapPanelBlock['housePlan'];
  assetBase: string;
  assetSources?: Partial<Record<1 | 2, string>>;
  onExpand: (opener: HTMLButtonElement) => void;
}) {
  const floorName = floor.floor === 1 ? 'First floor' : 'Second floor';
  const visibleDevices = devices.filter((device) => (
    isMapTopDevice(device) && device.x !== null && device.y !== null
  ));
  const activeCount = devices.filter(deviceActive).length;
  return (
    <button
      type="button"
      className="map-panel-open"
      aria-label={`Open the full Marauder's Map: ${floorName}, ${activeCount} active ${activeCount === 1 ? 'mark' : 'marks'}`}
      onClick={(event) => onExpand(event.currentTarget)}
    >
      <span className="map-panel-mini-title">{floorName}</span>
      <span className="map-panel-mini-plan" data-map-floor={floor.floor} style={{ aspectRatio: `${MAP_HOUSE_BOX.w} / ${MAP_HOUSE_BOX.h}` }}>
        <span className="map-panel-mini-canvas" style={houseCanvasStyle(MAP_PLAN.canvas)}>
        <img
          src={housePlan?.[floor.floor] ?? assetSources?.[floor.floor] ?? MAP_PLAN.floors[floor.floor].image}
          alt=""
          width={MAP_PLAN.canvas.width}
          height={MAP_PLAN.canvas.height}
        />
        {floor.rooms.flatMap((room) => {
          const crop = roomArt[room.id]?.crop;
          if (!crop) return [];
          const lit = devices.some((device) => (
            device.kind === 'light'
            && device.room === room.id
            && device.state === 'on'
          ));
          return [(
            <span
              key={`wash:${room.id}`}
              className={`map-panel-mini-wash${lit ? ' map-panel-mini-wash-active' : ''}`}
              style={mapRoomRegion(crop)}
              data-map-wash-room={room.id}
              aria-hidden="true"
            />
          )];
        })}
        {floor.rooms.flatMap((room) => {
          const crop = roomArt[room.id]?.crop;
          if (!crop) return [];
          const active = devices.some((device) => (
            device.kind === 'motion'
            && device.room === room.id
            && device.state === 'on'
          ));
          if (!active && !room.motionRecent) return [];
          return [(
            <span
              key={`footprints:${room.id}`}
              className={`map-panel-mini-footprints${active ? ' map-panel-mini-footprints-active' : ''}`}
              style={mapRoomRegion(crop)}
              data-map-footprints-room={room.id}
              aria-hidden="true"
            >
              {Array.from({ length: 4 }, (_, index) => (
                <span
                  key={index}
                  className="map-panel-mini-footprint"
                  style={{ '--map-step': index } as MapMiniFootprintPosition}
                >
                  <svg viewBox="0 0 9 15"><path d={MAP_FOOTPRINT_PATH} /></svg>
                </span>
              ))}
            </span>
          )];
        })}
        {visibleDevices.map((device) => (
            <span
              key={device.entity_id}
              className={[
                'map-panel-mini-marker',
                `map-panel-mini-${device.kind}`,
                deviceActive(device) ? 'map-panel-mini-active map-device-active' : '',
                device.kind === 'media' && device.state === 'playing'
                  ? 'map-device-playing'
                  : '',
              ].filter(Boolean).join(' ')}
              style={position(device.x!, device.y!)}
              data-entity-id={device.entity_id}
              aria-hidden="true"
            >
              <MapDeviceGlyph kind={device.kind} state={device.state} />
            </span>
          ))}
        <MapDogPair
          dogs={dogs}
          floors={floors}
          roomArt={roomArt}
          floor={floor.floor}
          compact
        />
        </span>
      </span>
    </button>
  );
}

export function PanelMapView({
  state,
  expanded,
  busyDevices,
  problem,
  assetBase = '/map',
  assetSources,
  dialogRef,
  onExpand,
  onCollapse,
  onToggle,
  activeMediaId = null,
  activeClusterIds = null,
  snapshotCard = null,
  onCameraOpen,
  onMediaOpen,
  onClusterOpen,
  onMediaAction,
  openRoomId,
  onRoomOpen,
  onRoomClose,
  onCloseCard,
  compactSpells = true,
}: {
  state: MapPanelBlock;
  expanded: boolean;
  busyDevices: ReadonlySet<string>;
  problem: string;
  assetBase?: string;
  assetSources?: Partial<Record<1 | 2, string>>;
  dialogRef?: Ref<HTMLElement>;
  onExpand: (opener: HTMLButtonElement) => void;
  onCollapse: () => void;
  onToggle: (device: MapDevice) => void;
  activeMediaId?: string | null;
  activeClusterIds?: readonly string[] | null;
  snapshotCard?: MapSnapshotCard | null;
  onCameraOpen?: (device: MapDevice) => void;
  onMediaOpen?: (device: MapDevice) => void;
  onClusterOpen?: (devices: readonly MapDevice[]) => void;
  onMediaAction?: (device: MapDevice, action: 'play' | 'pause') => void;
  openRoomId?: string | null;
  onRoomOpen?: (roomId: string) => void;
  onRoomClose?: () => void;
  onCloseCard?: () => void;
  compactSpells?: boolean;
}): ReactElement {
  if (!expanded) {
    return (
      <section className="map-panel-compact" aria-label="The Marauder's Map">
        <div className="map-panel-heading">
          <p className="label">The Marauder's Map</p>
          <p>The house is awake.</p>
        </div>
        <div className="map-panel-mini-grid">
          {state.floors.filter(({ floor }) => !state.housePlan || state.housePlan[floor]).map((floor) => (
            <MiniFloor
              key={floor.floor}
              floor={floor}
              dogs={state.dogs}
              floors={state.floors}
              devices={state.devices.filter(
                (device) => device.floor === floor.floor,
              )}
              roomArt={state.roomArt}
              housePlan={state.housePlan}
              assetBase={assetBase}
              assetSources={assetSources}
              onExpand={onExpand}
            />
          ))}
          {compactSpells ? <div className="map-panel-spells-slot">
            <PanelMapSpellsCaster spells={state.spells} zones={state.spellZones} />
          </div> : null}
        </div>
      </section>
    );
  }

  return (
    <section
      ref={dialogRef}
      className="map-panel-full"
      role="dialog"
      aria-modal="true"
      aria-labelledby="map-panel-title"
      tabIndex={-1}
      onKeyDown={(event) => panelMapDialogKey(event, onCollapse)}
    >
      <button type="button" className="map-panel-close" onClick={onCollapse}>
        Back to wall
      </button>
      <MapPresentation
        state={state}
        problem={problem}
        titleId="map-panel-title"
        title="The Marauder's Map"
        renderLabelsAsHtml
        assetSources={assetSources}
        busyDevices={busyDevices}
        activeMediaId={activeMediaId}
        activeClusterIds={activeClusterIds}
        snapshotCard={snapshotCard}
        onToggle={onToggle}
        onCameraOpen={onCameraOpen}
        onMediaOpen={onMediaOpen}
        onClusterOpen={onClusterOpen}
        onMediaAction={onMediaAction}
        openRoomId={openRoomId}
        onRoomOpen={onRoomOpen}
        onRoomClose={onRoomClose}
        onCloseCard={onCloseCard}
        spellStrip={<PanelMapSpellsCaster spells={state.spells} zones={state.spellZones} />}
      />
    </section>
  );
}

export { MAP_POLL_MS };
