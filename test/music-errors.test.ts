import { expect, test } from 'bun:test';
import { musicFailure } from '../client/src/music-errors.ts';
import { api } from '../client/src/api.ts';
test('every Music operation has contextual words and never exposes raw server failures', () => {
  for (const context of ['rooms', 'browse', 'queue', 'search', 'collection', 'command', 'heart', 'target', 'keeper'] as const) {
    const message = musicFailure(context);
    expect(message).not.toContain('something broke in here'); expect(message.length).toBeGreaterThan(20);
  }
  expect(musicFailure('search')).toContain('search'); expect(musicFailure('heart')).toContain('favorite'); expect(musicFailure('queue')).toContain('Up next');
});

test('the screen error policy keeps a sanitized Music API refusal and hides unrelated errors', async () => {
  const previous = globalThis.fetch;
  const message = 'A command in these rooms is still being checked.';
  try {
    globalThis.fetch = (async () => Response.json({ message }, { status: 409 })) as unknown as typeof fetch;
    const error = await api.musicRooms().catch(error => error);
    expect(musicFailure('rooms', error)).toBe(message);
    expect(musicFailure('command', new Error('private trace at http://private.fixture.invalid'))).toBe(musicFailure('command'));
    globalThis.fetch = (async () => Response.json({ message: 'private trace' }, { status: 500 })) as unknown as typeof fetch;
    const rawFailure = await api.musicRooms().catch(error => error);
    expect(musicFailure('rooms', rawFailure)).toBe(musicFailure('rooms'));
  } finally { globalThis.fetch = previous; }
});

test('real Music API callers replace raw server text, non-JSON failures, and network errors with contextual messages', async () => {
  const previous = globalThis.fetch;
  const actions = [() => api.musicSearch('fixture'), () => api.musicQueue('fixture'), () => api.musicRooms(), () => api.musicPlay({ room: 'fixture', item: { id: '', type: 'track', title: '', subtitle: '', art: null } })];
  try {
    for (const failure of [() => Response.json({ message: 'something broke in here' }, { status: 500 }), () => new Response('private raw server trace', { status: 503 }), () => { throw new Error('private network address'); }]) {
      globalThis.fetch = (async () => failure()) as unknown as typeof fetch;
      for (const [index, action] of actions.entries()) await expect(action()).rejects.toThrow(musicFailure((['search', 'queue', 'rooms', 'command'] as const)[index]!));
    }
  } finally { globalThis.fetch = previous; }
});

test('Music keeps actionable JSON refusal messages for 4xx and 503 responses', async () => {
  const previous = globalThis.fetch;
  try {
    for (const [status, message] of [[400, 'This group contains another speaker. Separate it in the house first.'], [401, 'Sign in to use Music.'], [403, 'Music is for the family.'], [409, 'A command in these rooms is still being checked.'], [429, 'Give the music library a moment.'], [503, 'The speakers could not be paired. Ask a parent to check the house connection.']] as const) {
      globalThis.fetch = (async () => Response.json({ message }, { status })) as unknown as typeof fetch;
      await expect(api.musicRooms()).rejects.toThrow(message);
    }
    for (const message of [null, 42, {}, '']) {
      globalThis.fetch = (async () => Response.json({ message }, { status: 409 })) as unknown as typeof fetch;
      await expect(api.musicRooms()).rejects.toThrow(musicFailure('rooms'));
    }
  } finally { globalThis.fetch = previous; }
});
