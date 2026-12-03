// Smooth pass merge: wiring that only a real browser exercises, pinned at the source (the browser run in the merge
// report is the behavioural proof). A retired document restored from the back-forward cache opens again instead of
// staying on the neutral screen it was left on.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const main = readFileSync(join(import.meta.dir, '..', 'client/src/main.tsx'), 'utf8');

describe('main.tsx', () => {
  test('a retired document brought back from the back-forward cache reloads at its own address, and only then', () => {
    const at = main.indexOf("window.addEventListener('pageshow', (event) => {");
    expect(at).toBeGreaterThan(0);
    const handler = main.slice(at, main.indexOf('});', at));
    expect(handler).toContain('if (event.persisted && documentRetired()) window.location.reload();');
    expect(main).toMatch(/import \{ documentRetired, onRetired, takeDown, watchDocument \} from '\.\/kept\.ts';/);
    // Registered at start, beside the retirement listener, not inside it: the listener runs once, the restore later.
    expect(at).toBeGreaterThan(main.indexOf('watchDocument();'));
    expect(at).toBeLessThan(main.indexOf('root.render('));
  });
});
