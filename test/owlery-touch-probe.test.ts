import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const probePath = join(root, 'tools', 'touch-probe.ts');

describe('owlery genuine-touch probe', () => {
  test('help is a dry offline path', () => {
    const run = Bun.spawnSync({
      cmd: [process.execPath, probePath, '--help'],
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = run.stdout.toString();
    const stderr = run.stderr.toString();

    expect(run.exitCode).toBe(0);
    expect(stdout).toContain('Usage: bun tools/touch-probe.ts');
    expect(stdout).toContain('--user <slug> --secret <value>');
    expect(`${stdout}\n${stderr}`).not.toContain('FAIL');
    expect(stderr).toBe('');
  });

  test('the non-empty probe corpus keeps the four original gates and adds canvas gestures', () => {
    const source = readFileSync(probePath, 'utf8');
    const steps = [...source.matchAll(/await step\(\s*(\d+),\s*'([^']+)'/g)].map(
      ([, number, label]) => ({ number: Number(number), label }),
    );

    expect(source.length).toBeGreaterThan(0);
    expect(steps.length).toBe(6);
    expect(steps).toEqual([
      { number: 1, label: 'navigate to /owlery and enter compose' },
      { number: 2, label: 'genuine touch creates and focuses a positioned text box' },
      { number: 3, label: 'switch to Draw' },
      { number: 4, label: 'genuine touch drag draws ink without scrolling' },
      { number: 5, label: 'genuine touch carries and places a stamp' },
      { number: 6, label: 'genuine long-press drags the stamp without scrolling' },
    ]);

    expect(source).toContain('Input.dispatchTouchEvent');
    expect(source.match(/await dispatchTouch\(cdp, 'touchStart'/g)?.length).toBeGreaterThanOrEqual(5);
    expect(source).toContain('.ow-positioned-text');
    expect(source).not.toContain('.ow-letter-text');
    expect(source).toContain('document.activeElement === textBox');
    expect(source).toContain('.ow-chip');
    expect(source).toContain('.ow-positioned-stamp-shell');
    expect(source).toContain('.ow-stamp-drag-handle');
    expect(source).toMatch(/await Bun\.sleep\((3[2-9]\d|[4-9]\d{2,})\)/);
    expect(source.match(/the page scrolled from/g)?.length).toBeGreaterThanOrEqual(2);
    expect(source.match(/if \(started\) await dispatchTouch\(cdp, 'touchEnd', \[\]\);/g)?.length)
      .toBeGreaterThanOrEqual(2);
  });
});
