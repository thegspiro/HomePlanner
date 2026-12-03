import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MAP_PLAN } from '../server/modules/map/plan.ts';
import { CHRISTMAS_THEMES, themeBlock, tokenThemes } from './fixtures/christmas-looks.ts';
import {
  api,
  mapCameraSnapshotUrl,
  mapCameraStreamUrl,
  readMapCameraStream,
  type MapDevice,
  type MapState,
} from '../client/src/api.ts';
import {
  MAP_CAMERA_SNAPSHOT_REFRESH_MS,
  MAP_POLL_MS,
  FloorPlan,
  MapCameraModalView,
  MapDeviceControl,
  MapDeviceGlyph,
  MapView,
  applyConfirmedMapEntity,
  mapPollDelay,
  optimisticMapToggle,
  patchMapDeviceState,
  startMapCameraSnapshotRefresh,
  startMapCameraStreamSession,
} from '../client/src/screens/Map.tsx';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
type DeviceControlElement = ReactElement<{
  'aria-pressed'?: boolean;
  onClick: () => void;
}>;

const state: MapState = {
  dogs: { room: 'living', at: null, mode: 'den' },
  spells: [],
  spellZones: [],
  roomArt: {
    kitchen: {
      crop: { x: 40, y: 40, w: 340, h: 390 },
      art: '/map/rooms/kitchen.webp',
    },
    study: {
      crop: { x: 30, y: 460, w: 550, h: 160 },
      art: '/map/rooms/study.webp',
    },
  },
  floors: [
    {
      floor: 1,
      rooms: [
        {
          id: 'kitchen',
          label: 'Kitchen',
          cx: 18,
          cy: 25,
          temp: 71.4,
          motionRecent: true,
        },
      ],
    },
    {
      floor: 2,
      rooms: [{ id: 'study', label: 'Study', cx: 17, cy: 84 }],
    },
  ],
  devices: [
    {
      entity_id: 'light.starter_kitchen',
      kind: 'light',
      room: 'kitchen',
      floor: 1,
      x: 18,
      y: 25,
      hero: 1,
      room_x: null,
      room_y: null,
      display_name: 'Kitchen candle',
      state: 'off',
    },
    {
      entity_id: 'camera.hallway',
      kind: 'camera',
      room: 'study',
      floor: 2,
      x: 45,
      y: 92,
      hero: 1,
      room_x: null,
      room_y: null,
      display_name: 'Study eye',
      state: 'idle',
    },
    {
      entity_id: 'media.study',
      kind: 'media',
      room: 'study',
      floor: 2,
      x: 33,
      y: 84,
      hero: 1,
      room_x: null,
      room_y: null,
      display_name: 'Study music',
      state: 'playing',
      extra: {
        title: 'Concerning Hobbits',
        artist: 'Howard Shore',
      },
    },
    {
      entity_id: 'binary_sensor.guest_door',
      kind: 'door',
      room: 'kitchen',
      floor: 1,
      x: 36,
      y: 64,
      hero: 0,
      room_x: null,
      room_y: null,
      display_name: 'Guest door',
      state: 'on',
      extra: { open: true },
    },
    {
      entity_id: 'binary_sensor.starter_kitchen_motion',
      kind: 'motion',
      room: 'kitchen',
      floor: 1,
      x: 20,
      y: 28,
      hero: 0,
      room_x: null,
      room_y: null,
      display_name: 'Kitchen motion',
      state: 'on',
    },
    {
      entity_id: 'light.kitchen_nonhero',
      kind: 'light',
      room: 'kitchen',
      floor: 1,
      x: 26,
      y: 31,
      hero: 0,
      room_x: null,
      room_y: null,
      display_name: 'Kitchen hidden light',
      state: 'on',
    },
    {
      entity_id: 'switch.kitchen',
      kind: 'switch',
      room: 'kitchen',
      floor: 1,
      x: 28,
      y: 25,
      hero: 1,
      room_x: null,
      room_y: null,
      display_name: 'Kitchen lever',
      state: 'off',
    },
  ],
};

function mapView(overrides: Partial<Parameters<typeof MapView>[0]> = {}) {
  return MapView({
    state,
    problem: '',
    ...overrides,
  });
}

function findElement(
  node: ReactNode,
  predicate: (element: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>> {
  const pending = Children.toArray(node);
  while (pending.length) {
    const candidate = pending.shift();
    if (!isValidElement<Record<string, unknown>>(candidate)) continue;
    if (predicate(candidate)) return candidate;
    pending.push(...Children.toArray(candidate.props.children as ReactNode));
  }
  throw new Error('expected React element was not rendered');
}

describe("Marauder's Map Phase 7 live layer", () => {
  test('a candle click flips immediately and POSTs the toggle command', async () => {
    const originalFetch = globalThis.fetch;
    const requests: Array<{ path: string; method: string; body: unknown }> = [];
    globalThis.fetch = (async (input, init) => {
      requests.push({
        path: String(input),
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return Response.json({ ok: true });
    }) as typeof fetch;

    let current = state;
    let request: Promise<Record<string, unknown>> | null = null;
    const candle = MapDeviceControl({
      device: state.devices[0]!,
      onToggle: (device) => {
        current = optimisticMapToggle(current, device.entity_id);
        request = api.mapDeviceToggle(device.entity_id);
      },
    }) as DeviceControlElement | null;
    if (!candle) throw new Error('the candle did not render');

    try {
      expect(candle.type).toBe('button');
      expect(candle.props['aria-pressed']).toBe(false);
      (candle.props.onClick as () => void)();
      expect(current.devices[0]?.state).toBe('on');
      if (!request) throw new Error('the candle click made no request');
      await request;
    } finally {
      globalThis.fetch = originalFetch;
    }

    expect(requests).toEqual([
      {
        path: '/api/m/map/toggle',
        method: 'POST',
        body: { entity_id: 'light.starter_kitchen' },
      },
    ]);
    expect(mapPollDelay('visible')).toBe(MAP_POLL_MS);
    expect(mapPollDelay('hidden')).toBeNull();
    const map = source('client/src/screens/Map.tsx');
    expect(map.indexOf('optimisticMapToggle(current, entityId)')).toBeLessThan(
      map.indexOf('await api.mapDeviceToggle(entityId)'),
    );

    const polledWhilePending = {
      ...current,
      devices: current.devices.map((device) => (
        device.entity_id === 'media.study'
          ? { ...device, state: 'paused' }
          : device
      )),
    };
    const rolledBack = patchMapDeviceState(
      polledWhilePending,
      'light.starter_kitchen',
      'off',
    );
    expect(rolledBack.devices.find(
      (device) => device.entity_id === 'light.starter_kitchen',
    )?.state).toBe('off');
    expect(rolledBack.devices.find(
      (device) => device.entity_id === 'media.study',
    )?.state).toBe('paused');
  });

  test('confirmed toggle and media responses replace their optimistic device rows', async () => {
    const originalFetch = globalThis.fetch;
    const confirmedCandle = { ...state.devices[0]!, state: 'off' };
    const confirmedMedia = {
      ...state.devices[2]!,
      state: 'paused',
      extra: {
        title: 'The Breaking of the Fellowship',
        artist: 'Howard Shore',
      },
    };
    globalThis.fetch = (async (input) => Response.json(
      String(input).endsWith('/toggle')
        ? { ok: true, entity: confirmedCandle }
        : { ok: true, entity: confirmedMedia },
    )) as typeof fetch;

    let current = optimisticMapToggle(state, confirmedCandle.entity_id);
    try {
      expect(current.devices[0]?.state).toBe('on');
      const toggleResult = await api.mapDeviceToggle(confirmedCandle.entity_id);
      if (!toggleResult.ok || !toggleResult.entity) {
        throw new Error('toggle response did not carry the confirmed candle');
      }
      current = applyConfirmedMapEntity(current, toggleResult.entity);
      expect(current.devices[0]).toBe(toggleResult.entity);
      expect(current.devices[0]).toEqual(confirmedCandle);

      const mediaResult = await api.controlMapMedia(confirmedMedia.entity_id, 'pause');
      if (!mediaResult.ok || !mediaResult.entity) {
        throw new Error('media response did not carry the confirmed player');
      }
      current = applyConfirmedMapEntity(current, mediaResult.entity);
      expect(current.devices[2]).toBe(mediaResult.entity);
      expect(current.devices[2]).toEqual(confirmedMedia);
      expect(current.devices[2]?.extra).toEqual(confirmedMedia.extra);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const unknown = { ...confirmedCandle, entity_id: 'light.unknown' };
    expect(applyConfirmedMapEntity(current, unknown)).toBe(current);

    const map = source('client/src/screens/Map.tsx');
    const toggleHandler = map.slice(
      map.indexOf('async function toggleDevice'),
      map.indexOf('async function controlMedia'),
    );
    const mediaHandler = map.slice(
      map.indexOf('async function controlMedia'),
      map.indexOf('async function castMapSpell'),
    );
    for (const handler of [toggleHandler, mediaHandler]) {
      // A refusal arrives as HTTP 200 with ok:false — the handler must show
      // the house's own message, never swallow it.
      expect(handler).toContain('if (!result.ok)');
      expect(handler).toContain('setProblem(result.message');
      expect(handler.indexOf(
        'applyConfirmedMapEntity(current, confirmedEntity)',
      )).toBeLessThan(handler.indexOf('await refreshAfterAction()'));
    }
    // The toggle's optimistic flip must step back on a refusal, not linger.
    expect(
      toggleHandler.indexOf('patchMapDeviceState(current, entityId, previousState)'),
    ).toBeLessThan(toggleHandler.indexOf('} catch (error) {'));
  });

  test('the house renders without a cover and its first load awaits only Map state', () => {
    const html = renderToStaticMarkup(mapView());
    expect(html).toContain('map-floors');
    expect(html).toContain('Kitchen candle');
    expect(html).not.toContain('map-cover');
    expect(html).not.toContain('map-seal');
    expect(html).not.toContain('Mischief Managed');

    const mapSource = source('client/src/screens/Map.tsx');
    const firstLoad = mapSource.slice(
      mapSource.indexOf('const refreshState = useCallback'),
      mapSource.indexOf('  useEffect(() => {\n    let stopped = false;'),
    );
    expect(firstLoad.length).toBeGreaterThan(200);
    expect(firstLoad.match(/\bawait\b/g)).toHaveLength(1);
    expect(firstLoad.match(/api\.\w+\(/g)).toEqual(['api.mapState(']);
    expect(firstLoad).toContain('void refreshState()');
    expect(firstLoad).not.toContain('fetch(');
    expect(mapSource).not.toContain('swearMapOath');
  });

  test('the camera snapshot stays unfetched until its eye is tapped', async () => {
    const originalFetch = globalThis.fetch;
    const requests: Array<{ path: string; method: string }> = [];
    let request: Promise<Blob> | null = null;
    globalThis.fetch = (async (input, init) => {
      requests.push({
        path: String(input),
        method: init?.method ?? 'GET',
      });
      return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
        headers: { 'content-type': 'image/jpeg' },
      });
    }) as typeof fetch;

    const camera = MapDeviceControl({
      device: state.devices[1]!,
      onCameraOpen: (device) => {
        request = api.mapDeviceSnapshot(device.entity_id);
      },
    }) as DeviceControlElement | null;
    if (!camera) throw new Error('the camera did not render');

    try {
      expect(requests).toHaveLength(0);
      expect(renderToStaticMarkup(mapView())).not.toContain('map-live-card-image');
      camera.props.onClick();
      const sent = request as Promise<Blob> | null;
      if (!sent) throw new Error('the eye click made no snapshot request');
      const blob = await sent;
      expect(blob.type).toBe('image/jpeg');
    } finally {
      globalThis.fetch = originalFetch;
    }

    expect(requests).toEqual([
      {
        path: '/api/m/map/snapshot/camera.hallway',
        method: 'GET',
      },
    ]);
    const opened = renderToStaticMarkup(mapView({
      snapshotCard: {
        entityId: 'camera.hallway',
        name: 'Study eye',
        src: 'blob:study-eye',
        loading: false,
        problem: '',
      },
    }));
    expect(opened).toContain('src="blob:study-eye"');
    expect(opened).toContain('A live look through Study eye');
  });

  test('a hero camera calls the camera contract without opening its room', () => {
    const events: string[] = [];
    const floor = FloorPlan({
      floor: { ...state.floors[1]!, devices: state.devices.slice(1, 3) },
      dogs: state.dogs,
      floors: state.floors,
      roomArt: state.roomArt,
      renderLabelsAsHtml: false,
      busyDevices: new Set(),
      activeMediaId: null,
      snapshotEntityId: null,
      onCameraOpen: (device) => events.push(`camera:${device.entity_id}`),
      onRoomOpen: (roomId) => events.push(`room:${roomId}`),
    });
    const cameraComponent = findElement(
      floor,
      (element) => element.type === MapDeviceControl
        && (element.props.device as MapDevice).entity_id === 'camera.hallway',
    );
    const camera = MapDeviceControl(
      cameraComponent.props as Parameters<typeof MapDeviceControl>[0],
    ) as DeviceControlElement | null;
    if (!camera) throw new Error('the hero camera did not render');
    (camera.props.onClick as () => void)();
    expect(events).toEqual(['camera:camera.hallway']);
  });

  test('camera stream failure falls back to cache-busted snapshots refreshed every two seconds', () => {
    const camera = state.devices[1]!;
    let streamErrors = 0;
    const streamView = MapCameraModalView({
      device: camera,
      roomLabel: 'Study',
      liveFrameUrl: 'blob:live-camera-frame',
      usingSnapshot: false,
      snapshotRevision: 0,
      onStreamError: () => { streamErrors += 1; },
      onClose: () => undefined,
      onRoomOpen: () => undefined,
    });
    const streamImage = findElement(
      streamView,
      (element) => element.props.className === 'map-camera-modal-feed',
    );
    expect(streamImage.props.src).toBe('blob:live-camera-frame');
    (streamImage.props.onError as () => void)();
    expect(streamErrors).toBe(1);

    const fallback = renderToStaticMarkup(MapCameraModalView({
      device: camera,
      roomLabel: 'Study',
      liveFrameUrl: null,
      usingSnapshot: true,
      snapshotRevision: 17,
      onStreamError: () => undefined,
      onClose: () => undefined,
      onRoomOpen: () => undefined,
    }));
    expect(fallback).toContain(
      mapCameraSnapshotUrl(camera.entity_id, 17).replace('&', '&amp;'),
    );

    let scheduledDelay = 0;
    let refresh: (() => void) | undefined;
    let cancelled = false;
    let revisions = 0;
    const cleanup = startMapCameraSnapshotRefresh({
      schedule: (callback, delay) => {
        refresh = callback;
        scheduledDelay = delay;
        return 41;
      },
      cancel: (handle) => { cancelled = handle === 41; },
      onRefresh: () => { revisions += 1; },
    });
    expect(MAP_CAMERA_SNAPSHOT_REFRESH_MS).toBe(2_000);
    expect(scheduledDelay).toBe(MAP_CAMERA_SNAPSHOT_REFRESH_MS);
    refresh?.();
    refresh?.();
    expect(revisions).toBe(2);
    cleanup();
    expect(cancelled).toBe(true);
  });

  test('the client reads MJPEG frames and clean close or failure activates fallback', async () => {
    const camera = state.devices[1]!;
    const jpeg = new Uint8Array([0xff, 0xd8, 0x4d, 0x41, 0x50, 0xff, 0xd9]);
    const frames: Blob[] = [];
    let requested = '';
    await readMapCameraStream(
      camera.entity_id,
      (frame) => frames.push(frame),
      undefined,
      (async (input) => {
        requested = String(input);
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('--eye\r\nContent-Type: image/jpeg\r\n\r\n'));
            controller.enqueue(jpeg.slice(0, 3));
            controller.enqueue(jpeg.slice(3));
            controller.enqueue(new TextEncoder().encode('\r\n--eye--\r\n'));
            controller.close();
          },
        }), {
          headers: { 'content-type': 'multipart/x-mixed-replace; boundary=eye' },
        });
      }) as typeof fetch,
    );
    expect(requested).toBe(mapCameraStreamUrl(camera.entity_id));
    expect(frames).toHaveLength(1);
    expect(new Uint8Array(await frames[0]!.arrayBuffer())).toEqual(jpeg);

    let closeStream!: () => void;
    const cleanClose = new Promise<void>((resolve) => { closeStream = resolve; });
    const fallbacks: string[] = [];
    const published: string[] = [];
    const revoked: string[] = [];
    const cleanupClosed = startMapCameraStreamSession({
      read: (onFrame) => {
        onFrame(new Blob([jpeg], { type: 'image/jpeg' }));
        return cleanClose;
      },
      createObjectUrl: () => 'blob:frame-1',
      revokeObjectUrl: (url) => revoked.push(url),
      onFrameUrl: (url) => published.push(url),
      onFallback: () => fallbacks.push('closed'),
    });
    expect(published).toEqual(['blob:frame-1']);
    closeStream();
    await cleanClose;
    await Promise.resolve();
    expect(fallbacks).toEqual(['closed']);
    cleanupClosed();
    expect(revoked).toEqual(['blob:frame-1']);

    let failStream!: (error: Error) => void;
    const failed = new Promise<void>((_resolve, reject) => { failStream = reject; });
    const cleanupFailed = startMapCameraStreamSession({
      read: () => failed,
      createObjectUrl: () => 'blob:unused',
      revokeObjectUrl: () => undefined,
      onFrameUrl: () => undefined,
      onFallback: () => fallbacks.push('failed'),
    });
    failStream(new Error('camera disconnected'));
    await failed.catch(() => undefined);
    await Promise.resolve();
    expect(fallbacks).toEqual(['closed', 'failed']);
    cleanupFailed();
  });

  test('an unavailable camera is named honestly and renders no feed image', () => {
    const unavailable: MapDevice = { ...state.devices[1]!, state: 'unavailable' };
    const html = renderToStaticMarkup(MapCameraModalView({
      device: unavailable,
      roomLabel: 'Study',
      liveFrameUrl: null,
      usingSnapshot: false,
      snapshotRevision: 0,
      onStreamError: () => undefined,
      onClose: () => undefined,
      onRoomOpen: () => undefined,
    }));
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('Study eye');
    expect(html).toContain('This camera is unavailable right now.');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('/stream/');
    expect(html).not.toContain('/snapshot/');
    expect(html).toContain('Open the Study room');
  });

  test('hero objects, all-light washes, footprints, doors, temperature chips, and media stay alive', () => {
    const html = renderToStaticMarkup(mapView({
      activeMediaId: 'media.study',
    }));
    expect(html).toContain('Concerning Hobbits');
    expect(html).toContain('by Howard Shore');
    expect(html).toContain('Pause the music');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain(
      'map-device map-device-media map-device-active map-device-button',
    );
    expect(html).not.toContain('map-device-remote-badge');
    expect(html).toContain('map-gramophone');
    expect(html).toContain('map-gramophone-notes');
    expect(html.match(/class="map-gramophone-note"/g)).toHaveLength(6);
    expect(html).toContain('map-device-playing');
    expect(html).toContain('aria-expanded="true"');
    const liveHtml = renderToStaticMarkup(mapView());
    expect(liveHtml).toContain(
      'map-footprints map-footprints-active',
    );
    expect(liveHtml).toContain('class="map-footprint"');
    expect(liveHtml).toContain('class="map-room-wash map-room-wash-active"');
    expect(liveHtml).toContain('data-map-wash-room="kitchen"');
    expect(liveHtml).toContain('data-map-crop="40 40 340 390"');
    expect(liveHtml.match(/class="map-footprint"/g)).toHaveLength(6);
    expect(liveHtml).not.toContain('light.kitchen_nonhero');
    expect(liveHtml).not.toContain('binary_sensor.starter_kitchen_motion');
    expect(liveHtml).toContain('class="map-temp-chip" aria-hidden="true">71°');
    expect(liveHtml).toContain('map-door-leaf');
    expect(liveHtml).toContain('Guest door: open');
    expect(renderToStaticMarkup(mapView({
      state: {
        ...state,
        devices: state.devices.map((device) => (
          device.kind === 'motion' ? { ...device, state: 'off' } : device
        )),
      },
    }))).toContain('map-footprints map-footprints-recent');
    const activeWithoutRecentFlag = renderToStaticMarkup(mapView({
      state: {
        ...state,
        floors: state.floors.map((floor) => ({
          ...floor,
          rooms: floor.rooms.map((room) => ({ ...room, motionRecent: false })),
        })),
      },
    }));
    expect(activeWithoutRecentFlag).toContain('map-footprints map-footprints-active');
    const darkRoomHtml = renderToStaticMarkup(mapView({
      state: {
        ...state,
        devices: state.devices.map((device) => (
          device.kind === 'light' ? { ...device, state: 'off' } : device
        )),
      },
    }));
    expect(darkRoomHtml).toContain('class="map-room-wash"');
    expect(darkRoomHtml).not.toContain('map-room-wash-active');
    const quietRoomHtml = renderToStaticMarkup(mapView({
      state: {
        ...state,
        floors: state.floors.map((floor) => ({
          ...floor,
          rooms: floor.rooms.map((room) => ({ ...room, motionRecent: false })),
        })),
        devices: state.devices.map((device) => (
          device.kind === 'motion' ? { ...device, state: 'off' } : device
        )),
      },
    }));
    expect(quietRoomHtml).not.toContain('map-footprints');
    expect(renderToStaticMarkup(mapView({
      problem: 'That candle would not answer.',
    }))).toContain('That candle would not answer.');

    const leverHtml = renderToStaticMarkup(MapDeviceControl({
      device: state.devices.find((device) => device.kind === 'switch')!,
    }));
    expect(leverHtml).toContain('map-lever');
    expect(leverHtml).toContain('map-lever-arm');
    expect(leverHtml).toContain('map-lever-knob');
    expect(leverHtml).not.toContain('map-candle-flame');
    const candleHtml = renderToStaticMarkup(MapDeviceControl({
      device: state.devices[0]!,
    }));
    expect(candleHtml).toContain('map-candle-halo');
    expect(candleHtml).toContain('map-candle-stick');
    expect(candleHtml).toContain('map-candle-wick');
    expect(candleHtml).toContain('map-candle-flame');
    const eyeHtml = renderToStaticMarkup(MapDeviceControl({
      device: state.devices[1]!,
    }));
    expect(eyeHtml).toContain('map-eye-lid');
    expect(eyeHtml).toContain('map-eye-iris');
    const pausedGramophone = renderToStaticMarkup(MapDeviceControl({
      device: { ...state.devices[2]!, state: 'paused' },
    }));
    expect(pausedGramophone.match(/class="map-gramophone-note"/g)).toHaveLength(3);
    expect(pausedGramophone).not.toContain('map-device-playing');

    const map = source('client/src/screens/Map.tsx');
    expect(map.length).toBeGreaterThan(0);
    const removedMapTokens = ['clusterMapDevices', 'Nearby enchantments', '✦'];
    expect(removedMapTokens.length).toBeGreaterThan(0);
    for (const token of removedMapTokens) expect(map).not.toContain(token);
    expect(map).toContain('mapPollDelay(document.visibilityState)');
    expect(map).toContain("document.addEventListener('visibilitychange'");

    const css = source('client/src/app.css');
    const mapCss = css.slice(css.indexOf("/* ---------------- the Marauder's Map ---------------- */"));
    expect(mapCss.length).toBeGreaterThan(0);
    const removedCssTokens = ['map-motion-shimmer', 'map-device-cluster', 'map-cluster-'];
    expect(removedCssTokens.length).toBeGreaterThan(0);
    for (const token of removedCssTokens) expect(mapCss).not.toContain(token);
    expect(css).toMatch(
      /\.map-footprints-recent\s*\{[^}]*animation:\s*map-footprints-recent\s+30s/s,
    );
    expect(css).toContain('@keyframes map-footprint-step');
    expect(css).toContain('@keyframes map-gramophone-note');
    expect(css).toMatch(
      /\.map-device-playing\s+\.map-gramophone-note\s*\{[^}]*animation:\s*map-gramophone-note/s,
    );
    expect(css).toMatch(
      /\.map-room-wash\s*\{[^}]*pointer-events:\s*none[^}]*transition:\s*opacity\s+\.8s/s,
    );
    expect(css).toMatch(/\.map-footprints\s*\{[^}]*pointer-events:\s*none/s);
    expect(css).toMatch(
      /\.map-door-leaf\s*\{[^}]*transition:\s*transform\s+\.5s/s,
    );
    expect(css).toMatch(
      /\.map-device\s*\{[^}]*pointer-events:\s*none/s,
    );
    expect(css).toMatch(
      /\.map-device-button\s*\{[^}]*pointer-events:\s*auto/s,
    );
    expect(css).toMatch(
      /\.map-media-action\s*\{[^}]*background-color:\s*var\(--accent\);[^}]*color:\s*var\(--surface\)/s,
    );
    expect(map).toContain("if (event.key === 'Escape')");
    expect(map).toContain('opener?.isConnected');
  });

  test('the shared motion mark stays distinct while the top map legend uses static swatches', () => {
    const motionHtml = renderToStaticMarkup(MapDeviceGlyph({ kind: 'motion' }));
    expect(motionHtml).toContain('map-motion-mark');
    expect(motionHtml).not.toContain('map-temp-mark');

    const html = renderToStaticMarkup(mapView());
    expect(html).not.toContain('data-entity-id="binary_sensor.starter_kitchen_motion"');
    const legend = html.match(/<div class="map-legend"[\s\S]*?<\/div>/)?.[0];
    expect(legend).toBeDefined();
    expect(legend).toContain('map-legend-candle-lit');
    expect(legend).toContain('map-legend-candle-sleeping');
    expect(legend).toContain('map-legend-eye');
    expect(legend).toContain('map-legend-gramophone');
    expect(legend).toContain('map-legend-footprint');
    expect(legend).not.toContain('◉');
    expect(legend).not.toContain('♪');

    const keeper = source('client/src/screens/KeeperMap.tsx');
    expect(keeper).toContain("import { MapDeviceGlyph } from './Map.tsx'");

    const css = source('client/src/app.css');
    expect(css).toMatch(/\.map-motion-mark\s*\{[^}]*fill:\s*var\(--ink-2\)/s);
    const legendCss = css.slice(
      css.indexOf('.map-legend {'),
      css.indexOf('.map-room-flap-backdrop {'),
    );
    expect(legendCss.length).toBeGreaterThan(0);
    for (const swatch of [
      '.map-legend-candle-lit',
      '.map-legend-candle-sleeping',
      '.map-legend-eye',
      '.map-legend-gramophone',
      '.map-legend-footprint',
    ]) expect(legendCss).toContain(swatch);
    expect(legendCss).not.toContain('animation:');
  });

  test('house art and devices are immediately visible with no reveal animation', () => {
    expect(renderToStaticMarkup(mapView())).toContain('class="map-screen"');
    expect(renderToStaticMarkup(mapView({ still: true }))).toContain('class="map-screen map-still"');
    const css = source('client/src/app.css');
    const batchCss = source('client/src/map-batch.css');
    expect(css).not.toContain('.map-revealing');
    expect(batchCss).not.toContain('.map-revealing');
    expect(css).not.toContain('@keyframes map-ink-spread');
    expect(css).toMatch(/\.map-still \.map-floor-art\s*\{[^}]*mask-image:\s*none/s);
    expect(css).toMatch(/\.map-still \.map-floor-art\s*\{[^}]*opacity:\s*1/s);
    expect(css).toMatch(
      /\.map-still \.map-device-active \.map-candle-flame,[\s\S]*?\.map-still \.map-device-playing \.map-gramophone-note,[\s\S]*?\.map-still \.map-footprints-recent\s*\{[^}]*animation:\s*none/s,
    );

    // One --wash and one --candle-halo per theme block, every theme read from
    // tokens.css itself (Christmas ISC-50), the three Christmas looks among them.
    const tokens = source('design/tokens.css');
    const themes = tokenThemes(tokens);
    expect(themes).toEqual(expect.arrayContaining(['base', 'halloween', ...CHRISTMAS_THEMES]));
    expect(tokens.match(/--wash:/g)).toHaveLength(themes.length);
    expect(tokens.match(/--candle-halo:/g)).toHaveLength(themes.length);
    for (const theme of themes) {
      expect(themeBlock(theme, tokens), theme).toMatch(/--wash:/);
      expect(themeBlock(theme, tokens), theme).toMatch(/--candle-halo:/);
    }
  });
});
