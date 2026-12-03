import fs from 'node:fs';
import { createHash } from 'node:crypto';

export type FileDigest = { size: number; sha256: string };

/**
 * SHA-256 of one regular file in fixed memory, refusing a symlink.
 *
 * The descriptor's own attributes anchor the read: CIFS can refresh mtime and
 * ctime at the first open, so identity and size are compared before and after
 * the read on the opened descriptor, never against cached path timestamps.
 */
export function hashFile(path: string): FileDigest {
  const before = fs.lstatSync(path);
  if (!before.isFile()) throw new Error(`not a regular file: ${path}`);
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const digest = createHash('sha256');
  const buffer = Buffer.alloc(1024 * 1024);
  let size = 0;
  try {
    const opened = fs.fstatSync(fd);
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) {
      throw new Error(`file changed while it was opened: ${path}`);
    }
    for (;;) {
      const n = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      digest.update(buffer.subarray(0, n));
      size += n;
    }
    const after = fs.fstatSync(fd);
    if (after.size !== opened.size || size !== opened.size || after.mtimeMs !== opened.mtimeMs) {
      throw new Error(`file changed while it was read: ${path}`);
    }
  } finally {
    fs.closeSync(fd);
  }
  return { size, sha256: digest.digest('hex') };
}
