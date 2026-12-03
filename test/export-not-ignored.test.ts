// In the open-source starter, export/ and data/family.local.json must stay gitignored so running
// `bun run export` or customizing a family roster never stages personal family data in a public
// GitHub fork, while tracked starter assets (data/family.json and docs/screenshots/wall-home.png)
// must never be ignored.
import { expect, test } from 'bun:test';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');

test('export/ and data/family.local.json are ignored while data/family.json and docs/screenshots/wall-home.png are not ignored', () => {
  const mustBeIgnored = [
    'export/',
    'export/people.md',
    'export/manifest.json',
    'export/scriptorium/members.json',
    'data/family.local.json',
  ];
  for (const probe of mustBeIgnored) {
    const run = Bun.spawnSync(['git', 'check-ignore', '--no-index', probe], { cwd: ROOT });
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString().trim()).toBe(probe);
  }

  const mustNotBeIgnored = [
    'data/family.json',
    'docs/screenshots/wall-home.png',
  ];
  for (const probe of mustNotBeIgnored) {
    const run = Bun.spawnSync(['git', 'check-ignore', '--no-index', probe], { cwd: ROOT });
    expect(run.exitCode).toBe(1);
    expect(run.stdout.toString().trim()).toBe('');
  }
});
