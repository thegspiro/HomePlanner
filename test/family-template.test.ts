// The household template (data/family.local.example.json) is tracked so a fork can copy it to the
// gitignored data/family.local.json. These checks keep it tracked, valid, and free of anything that
// looks like real household data, so nobody fills in the template itself and commits it.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readFamilyConfig } from '../server/seed.ts';
import { verifyFamilyJson } from '../tools/verify-custom.ts';

const ROOT = join(import.meta.dir, '..');
const TEMPLATE = 'data/family.local.example.json';
const TEMPLATE_PATH = join(ROOT, TEMPLATE);

describe('household template', () => {
  test('is tracked, not gitignored', () => {
    const run = Bun.spawnSync(['git', 'check-ignore', '--no-index', TEMPLATE], { cwd: ROOT });
    expect(run.exitCode).toBe(1);
    expect(run.stdout.toString().trim()).toBe('');
  });

  test('passes the verify-custom family checks', () => {
    expect(verifyFamilyJson(TEMPLATE_PATH, ROOT)).toEqual([]);
  });

  test('seeds two adult admins who do not earn coins', () => {
    const cfg = readFamilyConfig(TEMPLATE_PATH);
    expect(cfg.members.map((m) => m.role)).toEqual(['admin', 'admin']);
    expect(cfg.members.every((m) => m.earnsKoin === false)).toBe(true);
    expect(cfg.zones).toEqual([]);
    expect(cfg.habits).toEqual([]);
    expect(cfg.shop).toEqual([]);
  });

  test('holds placeholders only: no birthdays, PINs, or personal words', () => {
    const raw = JSON.parse(readFileSync(TEMPLATE_PATH, 'utf8')) as {
      members: Record<string, unknown>[];
    };
    raw.members.forEach((member, i) => {
      expect(member.name).toBe(i === 0 ? 'Person One' : 'Person Two');
      expect(member.username).toBe(`person${i + 1}`);
      expect(member.birthday).toBeNull();
      expect(member).not.toHaveProperty('pin');
      expect(member).not.toHaveProperty('called');
      expect(member).not.toHaveProperty('pronoun');
    });
  });
});
