import { actorRef, getUser, keeperPerson } from '../../actor.ts';
import { audit } from '../../audit.ts';
import type { DB } from '../../db.ts';
import { sharedHomeAssistant, type HomeAssistantClient } from '../../ha.ts';
import { forbidden } from '../../lib/http.ts';
import type { Ctx, Route } from '../../module.ts';

export type DinnerResult =
  | { ok: true; result: 'called' | 'just_called'; message: string }
  | { ok: false; result: 'not_set_up' | 'failed' | 'entity_cooldown' | 'actor_budget' | 'not_allowed'; message: string };

const NOT_SET_UP = { ok: false, result: 'not_set_up', message: 'Dinner call is not set up.' } as const;
const JUST_CALLED = { ok: true, result: 'just_called', message: 'Dinner was just called.' } as const;
const calls = new WeakMap<DB, { lastCalled?: number; pending?: Promise<DinnerResult> }>();

/** Read on each request, so configuring the house does not require a restart. */
export function dinnerScript(): string | null {
  const entity = process.env.BURROW_DINNER_SCRIPT?.trim();
  return entity && /^script\.[a-z0-9_]+$/.test(entity) ? entity : null;
}

/** The house's dinner script stays parent-only even while its button is dormant. */
export function isDinnerScript(entity: string): boolean {
  return entity === 'script.dinner_call' || entity === dinnerScript();
}

export function dinnerControl(ctx: Ctx, house: HomeAssistantClient | undefined): { ready: boolean } | undefined {
  const { actor } = ctx;
  if (actor.kind === 'anon' || (actor.kind === 'agent'
    && (!actor.scopes.includes('map:keeper') || !actor.scopes.includes('map:write')))) return;
  const id = actor.kind === 'user' ? actor.user.id : actor.user_id;
  const parent = id ? getUser(ctx.db, id) : null;
  if (!parent || parent.disabled_at || parent.role !== 'admin') return;
  return { ready: !!dinnerScript() && !!house };
}

async function callDinner(db: DB, actor: string): Promise<DinnerResult> {
  const script = dinnerScript();
  if (!script) return NOT_SET_UP;
  try {
    const house = await sharedHomeAssistant();
    if (!house) return NOT_SET_UP;
    const recent = calls.get(db) ?? {};
    calls.set(db, recent);
    if (recent.lastCalled !== undefined && Date.now() - recent.lastCalled < 30_000) return JUST_CALLED;
    if (recent.pending) {
      const result = await recent.pending;
      return result.ok ? JUST_CALLED : result;
    }
    // Reserve before yielding so two parents cannot ring the house concurrently.
    recent.pending = (async (): Promise<DinnerResult> => {
      const command = await house.callService(actor, script, 'script', 'turn_on', { momentary: true });
      if (!command.ok) {
        switch (command.reason) {
          case 'entity_cooldown':
          case 'actor_budget':
          case 'not_allowed':
            return { ok: false, result: command.reason, message: "The house didn't answer." };
        }
      }
      return { ok: true, result: 'called', message: 'Dinner called.' };
    })();
    try {
      const result = await recent.pending;
      if (result.ok) recent.lastCalled = Date.now();
      return result;
    } finally {
      delete recent.pending;
    }
  } catch {
    // Never pass an upstream error, URL, token or response body to a caller or log.
    return { ok: false, result: 'failed', message: "The house didn't answer." };
  }
}

export const dinnerRoute: Route = {
  method: 'POST',
  path: '/dinner',
  scope: 'map:write',
  admin: true,
  handler: async ctx => {
    const person = keeperPerson(ctx.db, ctx.actor);
    const parent = getUser(ctx.db, person);
    if (!parent || parent.disabled_at || parent.role !== 'admin'
      || (ctx.actor.kind === 'agent' && !ctx.actor.scopes.includes('map:keeper'))) {
      throw forbidden('that one is for grown-ups');
    }
    const result = await callDinner(ctx.db, actorRef(ctx.actor));
    audit(ctx.db, ctx.actor, 'map.dinner', null, { result: result.result });
    return result;
  },
};
