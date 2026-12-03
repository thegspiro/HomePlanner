/**
 * Zone Mode on the kitchen wall, fix round 1 (C27): a girl tapping her face on
 * the scoreboard while a parent's footer is unlocked gets her own PIN prompt
 * and then her list, the same as when no parent is in. The parent's unlock
 * yields: it ends, server-side, and the girl's PIN prompt opens.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { wallAfterFace, wallAfterPin, wallLayer, type WallState } from '../client/src/zone-mode.ts';

const IDLE: WallState = { chosen: false, session: false, zoneParent: false };

describe('C27 a girl tapping her face while a parent is in gets her own PIN prompt, then her list', () => {
  test('locked wall: face, PIN prompt, her list', () => {
    const tap = wallAfterFace(IDLE);
    expect(tap.endSession).toBe(false);
    expect(wallLayer(tap.next)).toBe('pin');
    expect(wallLayer(wallAfterPin(tap.next, { parentEntry: false, parentSession: false, zoneOn: true }))).toBe('list');
  });

  test('parent footer unlocked: the parent yields, the girl gets her PIN prompt, then her list', () => {
    // A parent opened the footer with a PIN: the scoreboard shows the controls, no overlay.
    const parentIn = wallAfterPin({ chosen: true, session: false, zoneParent: false }, { parentEntry: true, parentSession: true, zoneOn: true });
    expect(wallLayer(parentIn)).toBe('footer');
    const tap = wallAfterFace(parentIn);
    expect(tap.endSession).toBe(true);
    expect(tap.next).toEqual({ chosen: true, session: false, zoneParent: false });
    expect(wallLayer(tap.next)).toBe('pin');
    const girlIn = wallAfterPin(tap.next, { parentEntry: false, parentSession: false, zoneOn: true });
    expect(wallLayer(girlIn)).toBe('list');
  });

  test('the wall screen routes every face tap and PIN through these transitions', () => {
    const wall = readFileSync(join(import.meta.dir, '..', 'client', 'src', 'screens', 'TasksWall.tsx'), 'utf8');
    expect(wall).toContain('wallAfterFace(');
    expect(wall).toContain('wallAfterPin(');
    expect(wall).toMatch(/layer==='list'/);
    expect(wall).toMatch(/layer==='pin'/);
  });
});
