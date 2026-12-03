import { afterEach, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { house, cleanupTasks } from './fixtures/tasks.ts';
import { TasksFamilyView } from '../client/src/screens/TasksFamily.tsx';
import { TaskFamilyDialog } from '../client/src/screens/TaskFamilyDialog.tsx';
import type { TasksFamilyPayload } from '../client/src/api.ts';

afterEach(cleanupTasks);
const render = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);

test('family habits have prominent labelled streaks and an honest quiet zero state', async () => {
  const { call } = house();
  const family: TasksFamilyPayload = await (await call('Sam', '/api/m/tasks/family')).json();
  const [habit, zero] = family.lists[0].habits;
  habit.streak = 4; zero.streak = 0;
  const html = render(createElement(TasksFamilyView, { family, go: () => {} }));
  expect(html).toContain('🔥 4 days');
  expect(html).toContain('no streak yet');
  expect(html).not.toMatch(/🔥\s*0/);
  expect(html).toContain('tasks-family-streak');
});

test('family rows are individual buttons beside a separate parent-page link, and zone names are display-only', async () => {
  const { call } = house();
  const family: TasksFamilyPayload = await (await call('Sam', '/api/m/tasks/family')).json();
  const before = JSON.stringify(family);
  const html = render(createElement(TasksFamilyView, { family, go: () => {}, onEdit: () => {} }));
  const expected = family.lists.reduce((n, girl) => n + girl.habits.length + girl.zones.length + girl.open.length, 0);
  expect(expected).toBeGreaterThan(15);
  expect(html.match(/class="tasks-family-row/g)).toHaveLength(expected);
  expect(html.match(/<article class="card tasks-family-card"/g)).toHaveLength(4);
  const links = [...html.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/g)].map(m => m[0]);
  expect(links).toHaveLength(4);
  for (const link of links) expect(link).not.toMatch(/<button|<a\s[^>]*<a/);
  expect(html).toContain('Living Room</span>');
  expect(html).toContain('Edit Living Room zone for Leo');
  expect(JSON.stringify(family)).toBe(before);
});

test('the family pop-up uses the existing accessible overlay and has an always-visible close control', () => {
  const html = render(createElement(TaskFamilyDialog, {
    person: { id: 'girl-fixture', name: 'Fixture child', glyph: '🧪' },
    taskId: 'task-fixture', request: async <T>() => ({} as T), onChange: async () => {}, onClose: () => {},
  }));
  expect(html).toContain('role="dialog"');
  expect(html).toContain('aria-modal="true"');
  expect(html).toContain('Change task for Fixture child');
  expect(html).toContain('Close');
  expect(html).toContain('role="status"');
});
