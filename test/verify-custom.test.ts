import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  verifyAgentsDoc,
  verifyClientCss,
  verifyCssFile,
  verifyFamilyJson,
  verifyMapRooms,
  verifyMediaClean,
} from '../tools/verify-custom.ts';

const ROOT = join(import.meta.dir, '..');

describe('ISC-27, ISC-48, ISC-50 verify-custom customization & documentation validator', () => {
  test('passes on the starter repository with 0 errors', () => {
    expect(verifyFamilyJson()).toEqual([]);
    expect(verifyMapRooms()).toEqual([]);
    expect(verifyClientCss()).toEqual([]);
    expect(verifyMediaClean()).toEqual([]);
    expect(verifyAgentsDoc()).toEqual([]);
  });

  test('fails when given an invalid room ID or forbidden CSS background transition', () => {
    const badRoomErrors = verifyMapRooms(['broken-room']);
    expect(badRoomErrors.length).toBeGreaterThan(0);
    expect(badRoomErrors.some((e) => e.message.includes('broken-room'))).toBe(true);

    const tmp = mkdtempSync(join(tmpdir(), 'verify-custom-test-'));
    try {
      const badCssPath = join(tmp, 'bad.css');
      writeFileSync(badCssPath, '.bad-card { transition: background-color 200ms ease; }\n');
      const badCssErrors = verifyCssFile(badCssPath);
      expect(badCssErrors.length).toBeGreaterThan(0);
      expect(badCssErrors.some((e) => e.message.includes('transition'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('verifyMediaClean fails when any forbidden private path exists', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'verify-media-clean-'));
    try {
      mkdirSync(join(tmp, 'deploy'), { recursive: true });
      writeFileSync(join(tmp, 'data-esv-placeholder'), '');
      const errors = verifyMediaClean(tmp);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.message.includes('deploy'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('verifyFamilyJson validates data/family.local.json when present and accepts parent/child roles', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'verify-family-local-'));
    try {
      mkdirSync(join(tmp, 'data'), { recursive: true });
      writeFileSync(
        join(tmp, 'data', 'family.json'),
        JSON.stringify({
          houseName: 'The Burrow',
          dailyTitle: 'The Daily Burrow',
          coinName: 'Burrow Koin',
          members: [{ name: 'Alex', username: 'alex', role: 'parent' }],
        }),
      );
      writeFileSync(
        join(tmp, 'data', 'family.local.json'),
        JSON.stringify({
          houseName: 'Local House',
          dailyTitle: 'Local Daily',
          coinName: 'Local Koin',
          members: [
            { name: 'Pat', username: 'pat', role: 'parent' },
            { name: 'Sammy', username: 'sammy', role: 'child', pin: '1234' },
          ],
        }),
      );
      expect(verifyFamilyJson(undefined, tmp)).toEqual([]);

      // Invalid role in family.local.json should fail
      writeFileSync(
        join(tmp, 'data', 'family.local.json'),
        JSON.stringify({
          houseName: 'Local House',
          dailyTitle: 'Local Daily',
          coinName: 'Local Koin',
          members: [{ name: 'Pat', username: 'pat', role: 'wizard' }],
        }),
      );
      const issues = verifyFamilyJson(undefined, tmp);
      expect(issues.length).toBeGreaterThan(0);
      expect(issues[0]?.message).toContain('data/family.local.json');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('verifyAgentsDoc detects non-existent table names, wrong screen paths, and wrong BurrowModule property names', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'verify-agents-doc-'));
    try {
      const badDoc = join(tmp, 'AGENTS.md');
      const badPrompts = join(tmp, 'PROMPTS.md');
      writeFileSync(
        badDoc,
        'See `client/src/Home.tsx` and `client/src/Panel.tsx` and table `tasks_ledger`, `tasks_marks`, and `music_favorites`. Uses `panelRoutes` and `module.export()`.\n',
      );
      writeFileSync(
        badPrompts,
        'Implement BurrowModule (`id`, `name`, `panelRoutes`, `export`).\n',
      );
      const issues = verifyAgentsDoc(ROOT, badDoc, badPrompts);
      expect(issues.some((i) => i.message.includes('client/src/screens/Home.tsx'))).toBe(true);
      expect(issues.some((i) => i.message.includes('tasks_ledger'))).toBe(true);
      expect(issues.some((i) => i.message.includes('tasks_marks'))).toBe(true);
      expect(issues.some((i) => i.message.includes('AGENTS.md references non-existent BurrowModule property'))).toBe(true);
      expect(issues.some((i) => i.message.includes('PROMPTS.md references non-existent BurrowModule property'))).toBe(true);
      expect(issues.some((i) => i.message.includes('BurrowModule property "title"'))).toBe(true);
      expect(issues.some((i) => i.message.includes('BurrowModule property "panelApi"'))).toBe(true);
      expect(issues.some((i) => i.message.includes('BurrowModule property "exportContent"'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('ISC-48: docs/AGENT-API.md, GLOSSARY.md, PROMPTS.md, README.md, and SECURITY.md match the 8 starter modules', () => {
    const agentApi = readFileSync(join(ROOT, 'docs/AGENT-API.md'), 'utf8');
    const glossary = readFileSync(join(ROOT, 'GLOSSARY.md'), 'utf8');
    const prompts = readFileSync(join(ROOT, 'PROMPTS.md'), 'utf8');
    const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
    const security = readFileSync(join(ROOT, 'SECURITY.md'), 'utf8');

    const excludedPattern =
      /\b(prayer|school|margins|telly|copywork|training|typing|videos|Family Videos|devotions|cycle|gringotts|christmas)\b/i;
    expect(excludedPattern.test(agentApi)).toBe(false);
    expect(excludedPattern.test(glossary)).toBe(false);

    expect(prompts).toContain('data/family.local.json');
    expect(prompts).toContain('bun run reset-family --yes');
    expect(prompts).toContain('client/src/screens/Home.tsx');

    expect(readme).toContain('data/family.local.json');
    expect(readme).toContain('server/ai.ts');
    expect(readme).toContain('ANTHROPIC_API_KEY');
    expect(readme).toContain('OPENAI_API_KEY');
    expect(readme).toContain('GEMINI_API_KEY');

    expect(security).toContain('x-forwarded-for');
    expect(security).toContain('BURROW_TRUST_PROXY=1');
    expect(security).toContain('127.0.0.1,::1');
    expect(security).toContain('0.0.0.0:7780');
  });
});
