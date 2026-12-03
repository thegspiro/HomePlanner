import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  Children,
  isValidElement,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MapDevice, MapRemoteCommand } from '../client/src/api.ts';
import { MAP_PLAN } from '../server/modules/map/plan.ts';
import {
  MapDeviceControl,
  MapRemoteCard,
  MapRemoteModalView,
} from '../client/src/screens/Map.tsx';
import {
  MAP_FLOOR_PIN_GAP,
  MAP_PIN_FAN_RADIUS,
  roomPinGap,
  fanMapPins,
  type MapPinGap,
  type MapPinInput,
} from '../client/src/screens/map-pins.ts';

const GAP: MapPinGap = { x: 10, y: 20 };
const MEDIA_ENTITY = 'media.study';
const REMOTE_MEDIA_DEVICE: MapDevice = {
  entity_id: MEDIA_ENTITY,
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
    remote: {
      entity_id: 'remote.study',
      drive_by: 'all',
      may_drive: true,
      now_playing: null,
    },
  },
};
const PLAIN_MEDIA_DEVICE: MapDevice = {
  ...REMOTE_MEDIA_DEVICE,
  extra: {
    title: 'Concerning Hobbits',
    artist: 'Howard Shore',
  },
};
type DeviceControlElement = ReactElement<{
  'aria-label': string;
  onClick: () => void;
  style: Record<string, number | string>;
}>;
type ModalBackdropElement = ReactElement<{
  children: ReactNode;
  onClick: (event: { target: unknown; currentTarget: unknown }) => void;
}>;
type ModalDialogElement = ReactElement<{
  children: ReactNode;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}>;
const PIN_CORPUS: readonly MapPinInput[] = [
  { id: 'a', x: 0, y: 0, interactive: true },
  { id: 'b', x: 0, y: 0, interactive: true },
  { id: 'c', x: 9, y: 0, interactive: true },
];

describe("Marauder's Map pin fan model", () => {
  test('the fixture corpus is non-empty', () => {
    expect(PIN_CORPUS.length).toBeGreaterThan(0);
  });

  test('empty input returns an empty map', () => {
    expect(fanMapPins([], GAP)).toEqual(new Map());
  });

  test('a single interactive pin gets no offset', () => {
    expect(fanMapPins([PIN_CORPUS[0]!], GAP)).toEqual(new Map());
  });

  test('two coincident interactive pins fan left and right', () => {
    const offsets = fanMapPins(PIN_CORPUS.slice(0, 2), GAP);
    const left = offsets.get('a');
    const right = offsets.get('b');

    expect(offsets.size).toBe(2);
    expect(left).toBeDefined();
    expect(right).toBeDefined();
    expect(right!.x - left!.x).toBe(2 * MAP_PIN_FAN_RADIUS);
    expect(right!.y).toBe(left!.y);
  });

  test('pins just outside the collision ellipse remain still', () => {
    const pins: MapPinInput[] = [
      { id: 'a', x: 0, y: 0, interactive: true },
      { id: 'b', x: GAP.x * 1.01, y: 0, interactive: true },
    ];

    expect(fanMapPins(pins, GAP)).toEqual(new Map());
  });

  test('pins just inside the collision ellipse fan apart', () => {
    const pins: MapPinInput[] = [
      { id: 'a', x: 0, y: 0, interactive: true },
      { id: 'b', x: GAP.x * 0.99, y: 0, interactive: true },
    ];

    expect(fanMapPins(pins, GAP).size).toBe(2);
  });

  test('a non-interactive pin neither moves nor obstructs an interactive pin', () => {
    const pins: MapPinInput[] = [
      { id: 'interactive', x: 5, y: 5, interactive: true },
      { id: 'label', x: 5, y: 5, interactive: false },
    ];

    expect(fanMapPins(pins, GAP)).toEqual(new Map());
  });

  test('a transitive three-pin chain forms one fan at 120-degree spacing', () => {
    const pins: MapPinInput[] = [
      { id: 'a', x: 0, y: 0, interactive: true },
      { id: 'b', x: 9, y: 0, interactive: true },
      { id: 'c', x: 18, y: 0, interactive: true },
    ];

    // Radius widens to ceil(44 / (2 sin(pi/3))) + 1 = 27 for a three-ring so
    // adjacent members clear the 44px floor (2026-08-24 live fix).
    expect([...fanMapPins(pins, GAP)]).toEqual([
      ['a', { x: -27, y: 0 }],
      ['b', { x: 13.5, y: -23.38 }],
      ['c', { x: 13.5, y: 23.38 }],
    ]);
  });

  test('a pair fans AWAY from each other by position, not by id order (found on live: the TV light sits to the right of the Apple TV)', () => {
    // ids sort light < media, but the light's base is to the RIGHT of the media pin.
    const pins = [
      { id: 'media_player.starter_living_tv', x: 92.25, y: 31.62, interactive: true },
      { id: 'light.living_room_tv_light', x: 93.98, y: 29.84, interactive: true },
    ];
    const offsets = fanMapPins(pins, GAP);
    expect(offsets.size).toBe(2);
    const media = offsets.get('media_player.starter_living_tv')!;
    const light = offsets.get('light.living_room_tv_light')!;
    expect(media.x).toBeLessThan(0);
    expect(light.x).toBeGreaterThan(0);
    // 44px boxes: final centres must sit at least 44px apart in nominal pixels.
    const px = (pin: { x: number }, off: { x: number }) => (pin.x / GAP.x) * 44 + off.x;
    expect(Math.abs(px(pins[1]!, light) - px(pins[0]!, media))).toBeGreaterThanOrEqual(44);
  });

  test('a four-pin fan keeps every pair at least 44px apart (a 24px radius cannot)', () => {
    const pins = Array.from({ length: 4 }, (_, i) => ({ id: `light.same_${i}`, x: 45, y: 65, interactive: true }));
    const offsets = [...fanMapPins(pins, GAP).values()];
    expect(offsets).toHaveLength(4);
    for (let i = 0; i < offsets.length; i += 1) {
      for (let j = i + 1; j < offsets.length; j += 1) {
        const d = Math.hypot(offsets[i]!.x - offsets[j]!.x, offsets[i]!.y - offsets[j]!.y);
        expect(d).toBeGreaterThanOrEqual(44);
      }
    }
  });

  test('reversing input order produces the identical ordered result', () => {
    const forward = fanMapPins(PIN_CORPUS, GAP);
    const reversed = fanMapPins([...PIN_CORPUS].reverse(), GAP);

    expect([...reversed]).toEqual([...forward]);
  });

  test('the input array and its pins are not mutated', () => {
    const pins: MapPinInput[] = PIN_CORPUS.map((pin) => ({ ...pin }));
    const before = pins.map((pin) => ({ ...pin }));

    fanMapPins(pins, GAP);

    expect(pins).toEqual(before);
  });

  test('the non-empty gap corpus has positive axes', () => {
    const gaps = [MAP_FLOOR_PIN_GAP, roomPinGap({ w: 450, h: 375 })];

    expect(gaps.length).toBeGreaterThan(0);
    for (const gap of gaps) {
      expect(gap.x).toBeGreaterThan(0);
      expect(gap.y).toBeGreaterThan(0);
    }
    expect(MAP_FLOOR_PIN_GAP.y).toBeCloseTo(44 / (610 * MAP_PLAN.canvas.height / MAP_PLAN.canvas.width) * 100);
    expect(roomPinGap({ w: 100, h: 200 }).y).toBeCloseTo(44 / (830 * 2) * 100);
    expect(roomPinGap({ w: 200, h: 100 }).y).toBeCloseTo(44 / (830 / 2) * 100);
  });
});

describe("Marauder's Map remote media pin", () => {
  test('a remote handler owns the badge, label, and click route', () => {
    const remoteOpens: MapDevice[] = [];
    const mediaOpens: MapDevice[] = [];
    const control = MapDeviceControl({
      device: REMOTE_MEDIA_DEVICE,
      onRemoteOpen: (device) => remoteOpens.push(device),
      onMediaOpen: (device) => mediaOpens.push(device),
    }) as DeviceControlElement | null;
    if (!control) throw new Error('the remote media pin did not render');

    expect(renderToStaticMarkup(control)).toContain('map-device-remote-badge');
    expect(control.props['aria-label']).toBe('Open the remote for Study music');
    control.props.onClick();
    expect(remoteOpens).toEqual([REMOTE_MEDIA_DEVICE]);
    expect(mediaOpens).toEqual([]);
  });

  test('remote metadata without a handler keeps the legacy media route', () => {
    const mediaOpens: MapDevice[] = [];
    const control = MapDeviceControl({
      device: REMOTE_MEDIA_DEVICE,
      onMediaOpen: (device) => mediaOpens.push(device),
    }) as DeviceControlElement | null;
    if (!control) throw new Error('the media pin did not render');

    expect(renderToStaticMarkup(control)).not.toContain('map-device-remote-badge');
    expect(control.props['aria-label']).toBe('Open now playing for Study music');
    control.props.onClick();
    expect(mediaOpens).toEqual([REMOTE_MEDIA_DEVICE]);
  });

  test('media without remote metadata has no badge with or without a handler', () => {
    const withoutHandler = MapDeviceControl({
      device: PLAIN_MEDIA_DEVICE,
    });
    const withHandler = MapDeviceControl({
      device: PLAIN_MEDIA_DEVICE,
      onRemoteOpen: () => undefined,
    });

    expect(renderToStaticMarkup(withoutHandler)).not.toContain('map-device-remote-badge');
    expect(renderToStaticMarkup(withHandler)).not.toContain('map-device-remote-badge');
  });

  test('fan offsets leave the original percentage coordinates intact', () => {
    const control = MapDeviceControl({
      device: REMOTE_MEDIA_DEVICE,
      fan: { x: -24, y: 12.5 },
    }) as DeviceControlElement | null;
    if (!control) throw new Error('the fanned media pin did not render');

    expect(control.props.style['--map-x']).toBe(33);
    expect(control.props.style['--map-y']).toBe(84);
    expect(control.props.style['--map-fan-x']).toBe('-24px');
    expect(control.props.style['--map-fan-y']).toBe('12.5px');
  });

  test('an unfanned pin emits no fan custom properties', () => {
    const control = MapDeviceControl({
      device: REMOTE_MEDIA_DEVICE,
    }) as DeviceControlElement | null;
    if (!control) throw new Error('the media pin did not render');

    expect(control.props.style).not.toHaveProperty('--map-fan-x');
    expect(control.props.style).not.toHaveProperty('--map-fan-y');
  });

  test('the non-empty map CSS slice preserves the remote pin guards', () => {
    const css = readFileSync(
      new URL('../client/src/app.css', import.meta.url),
      'utf8',
    );
    const marker = "/* ---------------- the Marauder's Map ---------------- */";

    expect(css.length).toBeGreaterThan(0);
    expect(css).toContain(marker);
    const mapCss = css.slice(css.indexOf(marker));
    expect(mapCss.length).toBeGreaterThan(2_000);
    expect(mapCss).toContain('.map-device-remote-badge');
    expect(mapCss).toMatch(/\.map-device\s*\{[^}]*z-index:\s*3/s);
    expect(mapCss).toMatch(
      /\.map-device\s*\{[^}]*min-width:\s*44px[^}]*min-height:\s*44px/s,
    );
    expect(mapCss).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
    expect(mapCss).not.toMatch(/transition:[^;]*background/);
  });
});

describe("Marauder's Map remote modal", () => {
  const renderModal = ({
    mayDrive = true,
    problem,
    onCommand = () => undefined,
    onClose = () => undefined,
  }: {
    mayDrive?: boolean;
    problem?: string;
    onCommand?: (command: MapRemoteCommand) => void;
    onClose?: () => void;
  } = {}) => MapRemoteModalView({
    device: REMOTE_MEDIA_DEVICE,
    remote: {
      ...REMOTE_MEDIA_DEVICE.extra!.remote!,
      may_drive: mayDrive,
    },
    busy: false,
    problem,
    onCommand,
    onClose,
  }) as ModalBackdropElement;

  test('the modal exposes its dialog and title contract', () => {
    const html = renderToStaticMarkup(renderModal());

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="map-remote-modal-title"');
    expect(html).toContain('id="map-remote-modal-title"');
    expect(html).toContain('Close ×');
  });

  test('only a direct backdrop click closes the modal', () => {
    let closes = 0;
    const modal = renderModal({ onClose: () => { closes += 1; } });
    const backdrop = {};

    modal.props.onClick({ target: {}, currentTarget: backdrop });
    expect(closes).toBe(0);
    modal.props.onClick({ target: backdrop, currentTarget: backdrop });
    expect(closes).toBe(1);
  });

  test('Escape closes through the shared room-flap key handler', () => {
    let closes = 0;
    let prevented = false;
    const modal = renderModal({ onClose: () => { closes += 1; } });
    const dialog = Children.only(modal.props.children) as ModalDialogElement;

    dialog.props.onKeyDown({
      key: 'Escape',
      defaultPrevented: false,
      preventDefault: () => { prevented = true; },
    } as KeyboardEvent<HTMLElement>);

    expect(prevented).toBe(true);
    expect(closes).toBe(1);
  });

  test('the modal preserves the locked Keeper note and command problem alert', () => {
    const html = renderToStaticMarkup(renderModal({
      mayDrive: false,
      problem: 'Let’s give the house a moment.',
    }));

    expect(html).toContain('Ask the Keeper to let you drive the TV');
    expect(html).toContain('class="map-remote-problem"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('Let’s give the house a moment.');
  });

  test('the modal forwards every card command with its media mark', () => {
    const received: Array<[MapDevice['entity_id'], MapRemoteCommand]> = [];
    const modal = renderModal({
      onCommand: (command) => received.push([
        REMOTE_MEDIA_DEVICE.entity_id,
        command,
      ]),
    });
    const dialog = Children.only(modal.props.children) as ModalDialogElement;
    const remoteCard = Children.toArray(dialog.props.children).find((candidate) => (
      isValidElement(candidate) && candidate.type === MapRemoteCard
    )) as ReactElement<{
      onCommand: (command: MapRemoteCommand) => void;
    }> | undefined;

    expect(remoteCard).toBeDefined();
    remoteCard!.props.onCommand('home');
    expect(received).toEqual([[MEDIA_ENTITY, 'home']]);
  });
});

describe("Marauder's Map remote CSS honesty", () => {
  test('the non-empty modal stylesheet corpus preserves every CSS guard', () => {
    const batchCss = readFileSync(
      new URL('../client/src/map-batch.css', import.meta.url),
      'utf8',
    );
    const appCss = readFileSync(
      new URL('../client/src/app.css', import.meta.url),
      'utf8',
    );
    const mapMarker = "/* ---------------- the Marauder's Map ---------------- */";
    const mapMarkerIndex = appCss.indexOf(mapMarker);
    const mapCss = mapMarkerIndex >= 0 ? appCss.slice(mapMarkerIndex) : '';
    const modalRule = batchCss.match(/\.map-remote-modal\s*\{([^}]*)\}/s)?.[1] ?? '';
    const backdropRule = batchCss.match(/\.map-remote-modal-backdrop\s*\{([^}]*)\}/s)?.[1] ?? '';
    const closeRule = batchCss.match(/\.map-remote-modal-close\s*\{([^}]*)\}/s)?.[1] ?? '';
    const shortViewportBlock = batchCss.match(
      /@media\s*\(max-height:\s*560px\)\s*\{[\s\S]*?\n\}/,
    )?.[0] ?? '';

    expect(batchCss.length).toBeGreaterThan(2_000);
    expect(modalRule.length).toBeGreaterThan(0);
    expect(modalRule.length).toBeGreaterThan(0);
    expect(modalRule).toMatch(/overflow:\s*visible/);
    expect(modalRule.length).toBeGreaterThan(0);
    expect(modalRule).not.toMatch(/max-height\s*:/);

    expect(batchCss.length).toBeGreaterThan(2_000);
    expect(backdropRule.length).toBeGreaterThan(0);
    expect(backdropRule.length).toBeGreaterThan(0);
    expect(backdropRule).toMatch(/z-index:\s*60/);

    expect(batchCss.length).toBeGreaterThan(2_000);
    expect(closeRule.length).toBeGreaterThan(0);
    expect(closeRule.length).toBeGreaterThan(0);
    expect(closeRule).toMatch(/min-height:\s*44px/);

    expect(batchCss.length).toBeGreaterThan(2_000);
    expect(shortViewportBlock.length).toBeGreaterThan(0);
    expect(shortViewportBlock.length).toBeGreaterThan(0);
    expect(shortViewportBlock).toContain('.map-remote-modal');

    expect(batchCss.length).toBeGreaterThan(2_000);
    expect(batchCss).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
    expect(batchCss.length).toBeGreaterThan(2_000);
    expect(batchCss).not.toMatch(/transition:[^;]*background/);

    expect(appCss.length).toBeGreaterThan(2_000);
    expect(mapMarkerIndex).toBeGreaterThanOrEqual(0);
    expect(mapCss.length).toBeGreaterThan(2_000);
    expect(mapCss).toContain('.map-room-flap-remote');
  });
});
