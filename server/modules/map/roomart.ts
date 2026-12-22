export type RoomCrop = { x: number; y: number; w: number; h: number };

export type RoomArt = {
  crop: RoomCrop;
  art: string;
  /** `art` is the whole floor on the Map's canvas, and the close-up is its `crop` (floor-plan.ts). */
  wholeFloor?: true;
};

import { MAP_PLAN } from './plan.ts';

// Each painted close-up is cropped from its floor at the generated plan box.
export const ROOM_ART: Record<string, RoomArt> = Object.fromEntries(
  Object.entries(MAP_PLAN.rooms).map(([id, room]) => [
    id, { crop: room.crop, art: `/map/rooms/${id}.webp` },
  ]),
);

type RoomCoordinateDevice = {
  room?: string | null;
  x: number;
  y: number;
  room_x: number | null;
  room_y: number | null;
};

const clamp = (value: number): number => Math.max(2, Math.min(98, value));

export function roomCoords(
  device: RoomCoordinateDevice,
  crop: RoomCrop,
): { x: number; y: number } | null {
  if (device.room === null) return null;
  const derivedX = (device.x * MAP_PLAN.canvas.width / 100 - crop.x) / crop.w * 100;
  const derivedY = (device.y * MAP_PLAN.canvas.height / 100 - crop.y) / crop.h * 100;
  return {
    x: clamp(device.room_x ?? derivedX),
    y: clamp(device.room_y ?? derivedY),
  };
}
