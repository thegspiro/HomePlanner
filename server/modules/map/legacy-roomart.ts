export type RoomCrop = { x: number; y: number; w: number; h: number };

// Frozen pre-house-plan crops are still needed to migrate historical placements.
export const ROOM_CROPS: Record<string, RoomCrop> = {
  kitchen: { x: 40, y: 40, w: 340, h: 390 },
  dining: { x: 330, y: 40, w: 240, h: 270 },
  living: { x: 545, y: 25, w: 450, h: 375 },
  'guest-bath': { x: 280, y: 340, w: 210, h: 240 },
  pantry: { x: 30, y: 400, w: 210, h: 215 },
  entry: { x: 410, y: 350, w: 220, h: 265 },
  study: { x: 620, y: 420, w: 355, h: 195 },
  stairs1: { x: 540, y: 360, w: 435, h: 100 },
  porch: { x: 580, y: 560, w: 395, h: 80 },
  garage: { x: 30, y: 400, w: 380, h: 240 },
  master: { x: 30, y: 30, w: 410, h: 250 },
  'master-bath': { x: 540, y: 30, w: 350, h: 160 },
  laundry: { x: 270, y: 330, w: 250, h: 150 },
  bath: { x: 270, y: 440, w: 260, h: 105 },
  'kids-1': { x: 30, y: 250, w: 290, h: 250 },
  'kids-2': { x: 680, y: 300, w: 295, h: 315 },
  playroom: { x: 30, y: 460, w: 550, h: 160 },
  hallway: { x: 470, y: 230, w: 250, h: 390 },
  stairs2: { x: 680, y: 210, w: 295, h: 120 },
};
