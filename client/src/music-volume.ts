/** One trailing settle, at least one entity cooldown apart; changes made during
 * readback wait for a fresh settle instead of sending a concurrent command.
 */
export function createVolumeSettler(send: (value: number) => Promise<unknown>, scheduler = {
  later: (fn: () => void): unknown => setTimeout(fn, 1600), cancel: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
}) {
  let timer: unknown; let value: number | undefined; let pending = false; let disposed = false;
  const schedule = () => { if (timer !== undefined) scheduler.cancel(timer); timer = scheduler.later(flush); };
  const flush = () => {
    timer = undefined;
    if (disposed || pending || value === undefined) return;
    const settled = value; value = undefined; pending = true;
    void send(settled).catch(() => undefined).finally(() => { pending = false; if (!disposed && value !== undefined) schedule(); });
  };
  return {
    change(next: number) { if (disposed) return; value = next; schedule(); },
    dispose() { disposed = true; value = undefined; if (timer !== undefined) scheduler.cancel(timer); },
  };
}

/** All room sliders share one dispatch line, including cooldown waits. */
export function createVolumeSender(
  state: () => { active: boolean; pending: boolean; commandAt: number },
  send: (room: string, value: number) => Promise<unknown>,
  timing = { now: () => Date.now(), wait: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)) },
) {
  let tail: Promise<unknown> = Promise.resolve();
  return (room: string, value: number) => {
    const next = tail.then(async () => {
      for (;;) {
        const current = state();
        if (!current.active) return;
        const delay = current.pending ? 100 : Math.max(0, current.commandAt + 1600 - timing.now());
        if (!delay) return send(room, value);
        await timing.wait(delay);
      }
    });
    tail = next.catch(() => undefined);
    return next;
  };
}
