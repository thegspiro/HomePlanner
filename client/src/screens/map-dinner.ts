import type { DinnerResult } from '../../../server/modules/map/dinner.ts';

export type DinnerCallState = { phase: 'idle' | 'armed' | 'sending'; message: string };
type Options = {
  send: () => Promise<DinnerResult>;
  changed: (state: DinnerCallState) => void;
  now?: () => number;
  schedule?: (callback: () => void, delay: number) => unknown;
  cancel?: (handle: unknown) => void;
};

export function createDinnerCallControl(options: Options) {
  const now = options.now ?? (() => performance.now());
  const schedule = options.schedule ?? ((callback, delay) => setTimeout(callback, delay));
  const cancel = options.cancel ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let armedUntil: number | null = null;
  let timer: unknown;
  let busy = false, disposed = false;
  const publish = (phase: DinnerCallState['phase'], message = '') => {
    if (!disposed) options.changed({ phase, message });
  };
  const clear = () => {
    if (timer !== undefined) cancel(timer);
    timer = undefined;
  };
  return {
    async press() {
      if (disposed || busy) return;
      if (armedUntil === null || now() >= armedUntil) {
        clear();
        armedUntil = now() + 4_000;
        publish('armed');
        timer = schedule(() => { timer = undefined; armedUntil = null; publish('idle'); }, 4_000);
        return;
      }
      clear();
      armedUntil = null;
      busy = true;
      publish('sending');
      try {
        const result = await options.send();
        publish('idle', result.message);
      } catch {
        publish('idle', "The house didn't answer.");
      } finally { busy = false; }
    },
    dispose() { disposed = true; clear(); armedUntil = null; },
  };
}
