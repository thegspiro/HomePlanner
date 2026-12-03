import type { SessionPayload } from './api.ts';
/** Shared mount/navigation/focus reads; only the newest response reaches App. */
export function makeSessionReader(read: () => Promise<SessionPayload>, apply: (session: SessionPayload) => void) {
  let revision = 0;
  return {
    invalidate() { revision++; },
    async refresh() {
      const mine = ++revision;
      try {
        const session = await read();
        if (mine !== revision) return false;
        apply(session);
        return true;
      } catch (error) {
        if (mine === revision) throw error;
        return false;
      }
    },
  };
}
