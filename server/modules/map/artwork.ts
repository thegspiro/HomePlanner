import { boundedHABytes, type HomeAssistantClient } from '../../ha.ts';

const MAX_BYTES = 2 * 1_024 * 1_024;
/** Header parsing bounds decoded raster allocation; SVG/GIF/animation are refused. */
export function rasterInfo(bytes: Uint8Array): { mime: string; width: number; height: number } | null {
  const b = Buffer.from(bytes);
  let info: { mime: string; width: number; height: number } | null = null;
  if (b.length >= 33 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && b.toString('ascii', 12, 16) === 'IHDR') {
    let offset = 8;
    while (offset + 12 <= b.length) {
      const size = b.readUInt32BE(offset);
      if (size > b.length - offset - 12 || b.toString('ascii', offset + 4, offset + 8) === 'acTL') return null;
      offset += size + 12;
    }
    info = { mime: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  } else if (b.length >= 12 && b[0] === 255 && b[1] === 216) {
    let i = 2;
    while (i + 8 < b.length) {
      if (b[i++] !== 255) return null;
      while (b[i] === 255) i++;
      const marker = b[i++];
      if (marker === 217 || marker === 218) break;
      const size = b.readUInt16BE(i);
      if (size < 2 || i + size > b.length) return null;
      if ([192, 193, 194].includes(marker) && size >= 8) {
        info = { mime: 'image/jpeg', width: b.readUInt16BE(i + 5), height: b.readUInt16BE(i + 3) }; break;
      }
      i += size;
    }
  } else if (b.length >= 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const type = b.toString('ascii', 12, 16);
    if (type === 'VP8X' && !(b[20] & 2)) info = { mime: 'image/webp', width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
    if (type === 'VP8 ' && b[23] === 157 && b[24] === 1 && b[25] === 42) info = { mime: 'image/webp', width: b.readUInt16LE(26) & 16383, height: b.readUInt16LE(28) & 16383 };
    if (type === 'VP8L' && b[20] === 47) info = { mime: 'image/webp', width: 1 + ((b[21] | b[22] << 8) & 16383), height: 1 + ((b[22] >> 6 | b[23] << 2 | b[24] << 10) & 16383) };
  }
  return info && info.width > 0 && info.height > 0 && info.width <= 4096 && info.height <= 4096 && info.width * info.height <= 8_388_608 ? info : null;
}

export async function mediaArtwork(client: HomeAssistantClient, id: string): Promise<Response> {
  const missing = () => new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
  if (!client.getSync().fresh) return missing();
  const state = client.getState(id);
  if (!state || ['unknown', 'unavailable', 'off', 'idle'].includes(state.state) || !state.attributes.entity_picture) return missing();
  try {
    const response = await client.artwork(id);
    if (!response.ok) { await response.body?.cancel(); return missing(); }
    const bytes = await boundedHABytes(response, MAX_BYTES);
    const info = rasterInfo(bytes);
    if (!info || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== info.mime) return missing();
    return new Response(Buffer.from(bytes), { headers: { 'content-type': info.mime, 'cache-control': 'private, max-age=15', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" } });
  } catch { return missing(); }
}
