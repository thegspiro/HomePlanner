// Burrow Koin never touches a wallet, a key, a token or money (run ISA
// wall-kit F9: ISC-90, and the lane's outcome): no Koin file
// reaches the network, names a chain or a payment service, or imports anything
// but the Burrow's own code.
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const koinFiles = () => [
  ...readdirSync(join(ROOT, 'server/modules/tasks')).filter((f) => /^koin/.test(f)).map((f) => `server/modules/tasks/${f}`),
  ...(existsSync(join(ROOT, 'client/src/screens/wall-settings/koin')) ? readdirSync(join(ROOT, 'client/src/screens/wall-settings/koin')).map((f) => `client/src/screens/wall-settings/koin/${f}`) : []),
  // The wall's Koin folder and the shop's shared picture list (the wall review's fix 3).
  ...(existsSync(join(ROOT, 'client/src/wall/koin')) ? readdirSync(join(ROOT, 'client/src/wall/koin')).map((f) => `client/src/wall/koin/${f}`) : []),
  'shared/koin-shop.ts',
];

test('never money: no Koin file reaches the network or names a wallet, a chain or a payment service', () => {
  const files = koinFiles();
  // Audit the audit: the corpus is the real one, server, phone pages, the wall's Koin folder and the shop's shared list.
  expect(files.length).toBeGreaterThanOrEqual(6);
  expect(files.some((f) => f.endsWith('koin-schema.sql'))).toBe(true);
  expect(files.some((f) => f.startsWith('client/src/screens/wall-settings/koin/'))).toBe(true);
  for (const file of ['client/src/wall/koin/KoinBadge.tsx', 'client/src/wall/koin/KoinShop.tsx', 'client/src/wall/koin/KoinStory.tsx', 'client/src/wall/koin/koin-wall.ts', 'shared/koin-shop.ts'])
    expect(files, file).toContain(file);
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), 'utf8');
    expect(text.length, file).toBeGreaterThan(200);
    // The code, not the comments that say what it never does.
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(\/\/|--).*$/gm, '').replace(/\s\/\/ .*$/gm, '');
    expect(code.length, file).toBeGreaterThan(100);
    expect(code, file).not.toMatch(/\bfetch\s*\(|https?:\/\/|\bWebSocket\b|XMLHttpRequest|wallet|blockchain|solana|ethereum|bitcoin|stripe|paypal|venmo|payment|\bpayout|\bmint\b|private key|seed phrase/i);
    for (const [, from] of text.matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm))
      expect(from!.startsWith('.') || from === 'react', `${file} imports ${from}`).toBe(true);
  }
});
