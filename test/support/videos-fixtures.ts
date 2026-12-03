import type { Person, VideoDetail, VideoSummary } from '../../client/src/api.ts';

export const VIDEO_PEOPLE: Person[] = ['Maya', 'Nora', 'Leo', 'Alex'].map((name) => ({
  id: `fixture_${name.toLowerCase()}`, name, username: `__fixture_${name}__`, glyph: name[0],
  role: name === 'Alex' ? 'admin' : 'member', auth_kind: 'password',
}));
export const VIDEO_ME = VIDEO_PEOPLE[1];
export function videoFixture(id: string, owner: Person, extra: Partial<VideoSummary> = {}): VideoSummary {
  return { id, owner_id: owner.id, owner_name: owner.name, title: `__fixture_${id}__`, note: '',
    state: 'ready', error: null, waiting: null, duration_s: 12.5,
    created_at: '2026-09-29T12:00:00.000Z', ready_at: '2026-09-29T12:00:00.000Z', ...extra };
}
export const VIDEO_SHELF: VideoSummary[] = [
  videoFixture('old', VIDEO_PEOPLE[2], { ready_at: '2026-09-27T12:00:00.000Z' }),
  videoFixture('newest', VIDEO_PEOPLE[0], { title: '__fixture_\u202Etitle__', ready_at: '2026-09-29T12:00:00.000Z' }),
  videoFixture('middle', VIDEO_ME, { ready_at: '2026-09-28T12:00:00.000Z' }),
  videoFixture('preparing', VIDEO_ME, { state: 'processing', ready_at: null }),
];
export const VIDEO_FAILED = videoFixture('failed', VIDEO_ME, {
  state: 'failed', ready_at: null, error: "We couldn't get this video ready.",
});
export const VIDEO_WATCH: VideoDetail = { ...VIDEO_SHELF[1], note: '__fixture_\u202Enote__',
  reactions: [{ kind: 'heart', who: [{ id: VIDEO_ME.id, name: VIDEO_ME.name, glyph: 'M' }] },
    { kind: 'laugh', who: [{ id: VIDEO_PEOPLE[2].id, name: VIDEO_PEOPLE[2].name, glyph: 'A' }] }],
  comments: [{ id: 'fixture_comment', author: VIDEO_PEOPLE[2], body: '__fixture_\u202Ecomment__',
    created_at: '2026-09-29T13:00:00.000Z', replies: [{ id: 'fixture_reply', author: VIDEO_ME,
      body: '__fixture_\u202Ereply__', created_at: '2026-09-29T14:00:00.000Z', replies: [] }] }],
};
