// Who may edit or delete the Remembrall's shared cards is the house's admins as they stand now, not
// the demo roster's two parent names. An agent bound to an admin added later at /admin may edit; one
// bound to a disabled admin or to a member may not. The routes' copy of the rule agrees with the
// module's (`canChangeNotes`) when both read the live database.
import { describe, expect, test } from 'bun:test';
import { ALEX, MAYA, routeHouse } from './fixtures/remembrall-routes.ts';
import { createUser, setDisabled, type Actor } from '../server/auth.ts';
import { canChangeNotes } from '../server/modules/scriptorium/index.ts';
import { mayEditCards } from '../server/modules/scriptorium/study/routes.ts';

function agentFor(userId: string): Actor {
  return { kind: 'agent', id: `t-${userId}`, name: 'fixture agent', scopes: ['scriptorium:write'], user_id: userId };
}

describe('shared card edits follow the live admins', () => {
  test('an admin added after seeding may edit; disabled admins and members may not', () => {
    const h = routeHouse();
    const late = createUser(h.db, {
      name: 'Late Admin',
      username: 'lateadmin',
      role: 'admin',
      auth_kind: 'password',
      glyph: '🙂',
    });

    expect(mayEditCards(agentFor(late.id), h.db)).toBe(true);
    expect(mayEditCards(agentFor(MAYA), h.db)).toBe(false);

    setDisabled(h.db, ALEX, true);
    expect(mayEditCards(agentFor(ALEX), h.db)).toBe(false);

    for (const id of [late.id, MAYA, ALEX]) {
      expect(mayEditCards(agentFor(id), h.db)).toBe(canChangeNotes(agentFor(id), h.db));
    }
  });

  test('without a database, the fallback is the roster admins, as canChangeNotes answers', () => {
    const h = routeHouse();
    const late = createUser(h.db, {
      name: 'Late Admin',
      username: 'lateadmin',
      role: 'admin',
      auth_kind: 'password',
      glyph: '🙂',
    });
    for (const id of [late.id, ALEX, MAYA]) {
      expect(mayEditCards(agentFor(id))).toBe(canChangeNotes(agentFor(id)));
    }
  });

  test('the delete route lets a later admin through the edit gate and still refuses a member', async () => {
    const h = routeHouse();
    const late = createUser(h.db, {
      name: 'Late Admin',
      username: 'lateadmin',
      role: 'admin',
      auth_kind: 'password',
      glyph: '🙂',
    });
    const admin = await h.call(h.token(late.id, ['scriptorium:write']), 'DELETE', '/study/notes/no-such-note');
    expect(admin.status).not.toBe(403);
    const member = await h.call(h.token(MAYA, ['scriptorium:write']), 'DELETE', '/study/notes/no-such-note');
    expect(member.status).toBe(403);
  });
});
