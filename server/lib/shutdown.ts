import type { DB } from '../db.ts';

type Signal = 'SIGTERM' | 'SIGINT';
type ShutdownHost = { on(signal: Signal, handler: () => Promise<void>): void; exit(): void };

/** Cleanly exit on termination signals. */
export function installShutdownGuard(_db: DB, host: ShutdownHost = {
  on: (signal, handler) => { process.on(signal, handler); }, exit: () => process.exit(0),
}, _timeoutMs = 15_000): void {
  let exited = false;
  const exit = async () => { if (!exited) { exited = true; host.exit(); } };
  host.on('SIGTERM', exit); host.on('SIGINT', exit);
}
