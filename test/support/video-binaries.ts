import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** External-process seam: every test still crosses spawn, pipes and exit handling. */
export function fakeVideoBinary(dir: string, name: string, code: string, interpreter = '/usr/bin/env bun'): string {
  const path = join(dir, name + '.ts');
  writeFileSync(path, '#!' + interpreter + '\n' + code);
  chmodSync(path, 0o755);
  return path;
}
