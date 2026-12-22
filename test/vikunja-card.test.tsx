// One adult's Vikunja card (client/src/screens/VikunjaConnection.tsx): what each step says and offers, the project
// draft's rules, and the link to Vikunja's own token page.
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AdminVikunja, AdminVikunjaProject } from '../client/src/api.ts';
import { ConnectionCardView } from '../client/src/screens/ConnectionsKeeper.tsx';
import {
  projectDraft, projectNote, projectToggled, tokenBlocked, tokenPage, VikunjaFormView, VikunjaHomeView, VikunjaProjectsView,
  type VikunjaFormProps, type VikunjaHomeProps,
} from '../client/src/screens/VikunjaConnection.tsx';

const nothing = () => {};
const amber: AdminVikunja = { user_id: 'user_amber', name: 'Amber', connected: true, suggested: null, needs_token: false };
const project = (id: number, title: string, over: Partial<AdminVikunjaProject> = {}): AdminVikunjaProject => ({ id, title, writable: true, on: false, shared_with: [], ...over });
const home = (over: Partial<VikunjaHomeProps> = {}) => renderToStaticMarkup(createElement(VikunjaHomeView, {
  whose: amber, state: 'live', problem: null, blocked: null, busy: false, trouble: null, removing: false,
  onConnect: nothing, onChoose: nothing, onRemove: nothing, onConfirmRemove: nothing, onKeep: nothing, ...over,
}));
const form = (over: Partial<VikunjaFormProps> = {}) => renderToStaticMarkup(createElement(VikunjaFormView, {
  whose: amber, url: 'https://vikunja.example', token: '', replacing: true, from: null, result: null, busy: false,
  onField: nothing, onReplace: nothing, onTest: nothing, onNext: nothing, onCancel: nothing, ...over,
}));

describe('the card at rest', () => {
  test('names whose it is, with its own heading id', () => {
    const out = renderToStaticMarkup(createElement(ConnectionCardView, {
      connection: { id: 'vikunja', state: 'off', address: null, facts: [], problem: null, vars: [], vikunja: { ...amber, connected: false } },
      me: null, busy: false, note: null, onOpenArea: nothing, onPrintMine: nothing, body: null,
    }));
    expect(out).toContain('id="cn-vikunja-user_amber">Vikunja \u00b7 Amber<');
    expect(out).toContain('>Not set up<');
  });
  test('not connected: one button, off with the reason while keys cannot be sealed', () => {
    const whose = { ...amber, connected: false };
    expect(home({ whose, state: 'off' })).toContain('Connect Amber\u2019s Vikunja</button>');
    const blocked = home({ whose, state: 'off', blocked: tokenBlocked({ secretsReady: false, secretKeySet: false }) });
    expect(blocked).toContain('Set BURROW_SECRET_KEY in .env');
    expect(blocked).toContain('disabled=""');
    expect(tokenBlocked({ secretsReady: false, secretKeySet: true })).toContain('not valid');
    expect(tokenBlocked({ secretsReady: true, secretKeySet: true })).toBeNull();
  });
  test('connected: choose, edit, remove; a token to enter again offers that instead; removing says nothing is deleted', () => {
    const live = home();
    for (const word of ['Choose projects', '>Edit<', '>Remove<', 'next update']) expect(live).toContain(word);
    const refused = home({ whose: { ...amber, needs_token: true }, state: 'problem', problem: 'Vikunja refused the token.' });
    expect(refused).toContain('Enter the token again');
    expect(refused).not.toContain('Choose projects');
    expect(home({ removing: true })).toContain('No task is deleted, here or in Vikunja.');
  });
});

describe('step 1', () => {
  test('says where the address came from, what the token needs, and never shows a saved token', () => {
    const out = form({ from: 'Gabriel' });
    expect(out).toContain('Filled in from Gabriel\u2019s. Change it if Amber uses another server.');
    expect(out).toContain('type="password"');
    expect(form({ replacing: false })).toContain('Token is set');
    expect(form({ replacing: false })).not.toContain('type="password"');
  });
  test('Test\u2019s answer, and Next waits for both fields', () => {
    expect(form({ token: 'tk_x', result: { ok: true, account: 'amber', projects: 1 } })).toContain('Signed in as amber, with 1 project.');
    expect(form({ result: { ok: false, problem: 'Vikunja answered 500.' } })).toContain('Vikunja answered 500.');
    expect(form({ token: '' })).toContain('type="submit" disabled=""');
    expect(form({ token: 'tk_x' })).not.toContain('type="submit" disabled=""');
  });
  test('the link to Vikunja\u2019s token page carries the permissions and never an odd address', () => {
    const link = new URL(tokenPage('https://home.example/vikunja/api/v1/')!);
    expect(link.origin + link.pathname).toBe('https://home.example/vikunja/user/settings/api-tokens');
    expect(link.searchParams.get('scopes')!.split(',')).toContain('tasks_assignees:create');
    for (const bad of ['', 'vikunja.lan', 'javascript:alert(1)', 'http://u:p@v.lan']) expect(tokenPage(bad)).toBeNull();
  });
});

describe('step 2', () => {
  const list = [project(3, 'Home', { on: true, shared_with: ['Gabriel'] }), project(4, 'Work'), project(5, 'Recipes', { on: true, writable: false })];
  test('new tasks go to a ticked project that can be changed', () => {
    const start = projectDraft(list, 3);
    expect(start).toEqual({ on: [3, 5], target: 3 });
    const both = projectToggled(list, start, 4);
    expect(projectToggled(list, both, 3)).toEqual({ on: [5, 4], target: 4 });
    expect(projectToggled(list, start, 3)).toEqual({ on: [5], target: null });
    expect(projectDraft(list, 4).target).toBe(3);
  });
  test('says who shares each project, which are read only, and saves only with one ticked', () => {
    expect(projectNote(list[0]!, 'Amber')).toBe('Shared with Gabriel. A task shows for the person it is assigned to, or for you both.');
    expect(projectNote(list[1]!, 'Amber')).toBe('Only Amber');
    expect(projectNote(list[2]!, 'Amber')).toBe('Only Amber. Read only, so changes made here stay here.');
    const view = (on: number[], target: number | null) => renderToStaticMarkup(createElement(VikunjaProjectsView, {
      whose: amber, projects: list, draft: { on, target }, busy: false, trouble: null, onToggle: nothing, onTarget: nothing, onSave: nothing, onBack: nothing,
    }));
    expect(view([3], 3)).toContain('Tasks Amber adds in the planner go to');
    expect(view([5], null)).not.toContain('<select');
    expect(view([], null)).toContain('type="submit" disabled=""');
  });
});
