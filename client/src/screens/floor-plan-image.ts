import { MAP_PLAN } from '../../../server/modules/map/plan.ts';
import { MAP_HOUSE_BOX } from './map-house.ts';

/**
 * Turns a picked picture into the two the server keeps (server/modules/map/floor-plan.ts):
 * the picture itself, and the same drawing as brown ink on nothing, on the Map's square canvas,
 * so it lies on any parchment without a blend mode. The work happens here, in the Keeper's
 * browser, because the server has no image library and the wall's Pi should only draw a picture.
 */

/** The square the built-in floor paintings use. */
export const INK_SIDE = 2048;
const PICTURE_SIDE = 2048;
/** tools/map/ink-trace.sh's ink. */
const INK = [0x3a, 0x22, 0x13] as const;
const BLOCK = 32;

/** Where a picture sits on the Map's canvas: as large as fits the house's place, in the middle, never stretched. */
export function planPictureBox(width: number, height: number, box = MAP_HOUSE_BOX): { x: number; y: number; w: number; h: number } {
  const scale = Math.min(box.w / width, box.h / height);
  const w = width * scale;
  const h = height * scale;
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

/** The brightness that `share` of the counted pixels sit under. */
function percentile(counts: Uint32Array, total: number, share: number): number {
  let seen = 0;
  for (let level = 0; level < 256; level += 1) {
    seen += counts[level]!;
    if (seen >= total * share) return level;
  }
  return 255;
}

/**
 * Rewrites RGBA pixels as ink: how much darker a pixel is than the paper around it becomes how
 * much ink is there. The paper is measured in small blocks, so a photo with a shadow across it
 * comes out as clean as a scan, and a light drawing on a dark ground is turned over first.
 */
export function inkPixels(pixels: Uint8ClampedArray, width: number, height: number): void {
  const grey = new Uint8Array(width * height);
  const all = new Uint32Array(256);
  for (let i = 0, p = 0; i < grey.length; i += 1, p += 4) {
    const alpha = pixels[p + 3]! / 255;
    const light = pixels[p]! * .299 + pixels[p + 1]! * .587 + pixels[p + 2]! * .114;
    grey[i] = Math.round(light * alpha + 255 * (1 - alpha));
    all[grey[i]!]! += 1;
  }
  if (percentile(all, grey.length, .5) < 110) {
    for (let i = 0; i < grey.length; i += 1) grey[i] = 255 - grey[i]!;
    all.reverse();
  }
  // A block filled by a dark shape must not pass for dark paper.
  const floor = Math.max(1, percentile(all, grey.length, .9) * .55);

  const columns = Math.ceil(width / BLOCK);
  const rows = Math.ceil(height / BLOCK);
  const paper = new Float32Array(columns * rows);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const counts = new Uint32Array(256);
      let total = 0;
      for (let y = row * BLOCK; y < Math.min(height, (row + 1) * BLOCK); y += 1) {
        for (let x = column * BLOCK; x < Math.min(width, (column + 1) * BLOCK); x += 1) {
          counts[grey[y * width + x]!]! += 1;
          total += 1;
        }
      }
      paper[row * columns + column] = Math.max(floor, percentile(counts, total, .85));
    }
  }

  for (let y = 0; y < height; y += 1) {
    const fy = Math.max(0, Math.min(rows - 1, (y + .5) / BLOCK - .5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(rows - 1, y0 + 1);
    for (let x = 0; x < width; x += 1) {
      const fx = Math.max(0, Math.min(columns - 1, (x + .5) / BLOCK - .5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(columns - 1, x0 + 1);
      const top = paper[y0 * columns + x0]! * (1 - fx + x0) + paper[y0 * columns + x1]! * (fx - x0);
      const bottom = paper[y1 * columns + x0]! * (1 - fx + x0) + paper[y1 * columns + x1]! * (fx - x0);
      const ground = top * (1 - fy + y0) + bottom * (fy - y0);
      // Under a tenth darker than the paper is grain and shading; under half as bright is solid ink.
      const depth = Math.max(0, Math.min(1, (.9 - grey[y * width + x]! / ground) / .45));
      const p = (y * width + x) * 4;
      pixels[p] = INK[0];
      pixels[p + 1] = INK[1];
      pixels[p + 2] = INK[2];
      pixels[p + 3] = Math.round(depth * 235);
    }
  }
}

function canvasOf(width: number, height: number): { canvas: HTMLCanvasElement; pen: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  if (!pen) throw new Error('This browser could not open the picture.');
  return { canvas, pen };
}

const blobOf = (canvas: HTMLCanvasElement, type: string, quality?: number) => new Promise<Blob>((resolve, reject) => {
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('This browser could not save the picture.'))), type, quality);
});

/** The picture, turned a quarter clockwise when asked, and its ink. */
export async function prepareFloorPlan(source: Blob, turn: boolean): Promise<{ picture: Blob; ink: Blob }> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(source);
  } catch {
    throw new Error('That file could not be opened as a picture. Use a PNG, JPG or WebP.');
  }
  try {
    const scale = Math.min(1, PICTURE_SIDE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const { canvas: picture, pen } = canvasOf(turn ? h : w, turn ? w : h);
    pen.fillStyle = 'white';
    pen.fillRect(0, 0, picture.width, picture.height);
    if (turn) {
      pen.translate(h, 0);
      pen.rotate(Math.PI / 2);
    }
    pen.drawImage(bitmap, 0, 0, w, h);

    const { canvas: ink, pen: inkPen } = canvasOf(INK_SIDE, INK_SIDE);
    const unit = INK_SIDE / MAP_PLAN.canvas.width;
    const box = planPictureBox(picture.width, picture.height);
    const [x, y, wide, tall] = [box.x * unit, box.y * unit, box.w * unit, box.h * unit].map(Math.round) as [number, number, number, number];
    inkPen.drawImage(picture, x, y, wide, tall);
    const drawn = inkPen.getImageData(x, y, wide, tall);
    inkPixels(drawn.data, wide, tall);
    inkPen.putImageData(drawn, x, y);
    return { picture: await blobOf(picture, 'image/jpeg', .9), ink: await blobOf(ink, 'image/png') };
  } finally {
    bitmap.close();
  }
}
