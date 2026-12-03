import { describe, expect, test } from 'bun:test';
import { classifyMedia } from '../server/media.ts';

// ftyp brands arrive space-padded to 4 bytes; the classifier must trim before matching.
// Regression for the 2026-08-20 field failure: Leo's iPad recording rejected as
// "not an audio file" because 'M4A ' (trailing space) failed an exact 'M4A' match.
function ftypBytes(brand: string): Uint8Array {
  const b = new Uint8Array(24);
  const w = (at: number, s: string) => [...s].forEach((c, i) => (b[at + i] = c.charCodeAt(0)));
  b[3] = 24; // box size — arbitrary, the classifier never reads it
  w(4, 'ftyp');
  w(8, brand.padEnd(4, ' '));
  return b;
}

describe('mp4-family audio brands', () => {
  test.each(['M4A', 'M4B', 'mp42', 'isom', 'iso2', 'iso4', 'iso5', 'iso6', 'mp41', '3gp4'])(
    'brand %s (space-padded on disk) classifies as audio/mp4',
    (brand) => {
      expect(classifyMedia(ftypBytes(brand))).toEqual({
        kind: 'audio',
        mime: 'audio/mp4',
        ext: 'm4a',
      });
    },
  );

  test('an unknown ftyp brand still classifies as nothing', () => {
    expect(classifyMedia(ftypBytes('zzzz'))).toBeNull();
  });

  test('a shell script wearing an audio name is still not media', () => {
    expect(classifyMedia(new TextEncoder().encode('#!/bin/sh\necho boo\n'))).toBeNull();
  });
});
