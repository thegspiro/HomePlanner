import { dlopen, FFIType, toArrayBuffer } from 'bun:ffi';

/** Publish without ever replacing a target, including one created concurrently.
 * No plain-rename fallback: unsupported kernels/filesystems must fail closed.
 * All file handles must be closed before calling this on Linux CIFS.
 */
export function renameExclusive(from: string, to: string): void {
  const src = Buffer.from(from + '\0'), dst = Buffer.from(to + '\0');
  let result: number, errno: number;
  if (process.platform === 'darwin') {
    const lib = dlopen('/usr/lib/libSystem.B.dylib', {
      renamex_np: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
      __error: { args: [], returns: FFIType.ptr },
    });
    try {
      result = lib.symbols.renamex_np(src, dst, 4); // RENAME_EXCL
      errno = result === 0 ? 0 : new Int32Array(toArrayBuffer(lib.symbols.__error()!, 0, 4))[0];
    } finally { lib.close(); }
  } else if (process.platform === 'linux') {
    const lib = dlopen('libc.so.6', {
      renameat2: { args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
      __errno_location: { args: [], returns: FFIType.ptr },
    });
    try {
      result = lib.symbols.renameat2(-100, src, -100, dst, 1); // AT_FDCWD, RENAME_NOREPLACE
      errno = result === 0 ? 0 : new Int32Array(toArrayBuffer(lib.symbols.__errno_location()!, 0, 4))[0];
    } finally { lib.close(); }
  } else { throw new Error('Exclusive rename is unsupported on this platform'); }
  if (result !== 0) throw Object.assign(new Error(`Exclusive rename failed (errno ${errno})`), { code: errno === 17 ? 'EEXIST' : 'RENAME_FAILED' });
}
