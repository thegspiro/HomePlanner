// The AI helper's card (client/src/screens/AiHelperConnection.tsx): what it says and offers at rest and in its form.
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AdminAiHelper } from '../client/src/api.ts';
import { aiChoice, AiFormView, AiHomeView, claudeBlocked, type AiFormProps, type AiHomeProps } from '../client/src/screens/AiHelperConnection.tsx';

const nothing = () => {};
const page: AdminAiHelper = { source: 'page', provider: 'ollama', model: 'llama3.1:8b', uses: { questions: true, summary: false }, key_saved: false, needs_key: false };
const home = (over: Partial<AiHomeProps> = {}) => renderToStaticMarkup(createElement(AiHomeView, {
  helper: page, problem: null, answer: null, busy: false, testing: false, removing: false,
  onSetUp: nothing, onUse: nothing, onTest: nothing, onRemove: nothing, onConfirmRemove: nothing, onKeep: nothing, ...over,
}));
const draft = { provider: 'ollama' as const, url: 'http://192.168.1.20:11434', model: 'llama3.1:8b', key: '' };
const form = (over: Partial<AiFormProps> = {}) => renderToStaticMarkup(createElement(AiFormView, {
  draft, models: ['llama3.1:8b'], replacing: true, blocked: null, replacesEnv: false, answer: null, busy: null,
  onProvider: nothing, onField: nothing, onReplace: nothing, onModels: nothing, onTest: nothing, onSave: nothing, onCancel: nothing, ...over,
}));

describe('at rest', () => {
  test('not set up offers one button; a key in .env says what it does', () => {
    const none = { ...page, source: null, provider: null, model: null, uses: null };
    expect(home({ helper: none })).toContain('Set up the AI helper</button>');
    expect(home({ helper: none })).not.toContain('checkbox');
    expect(home({ helper: { ...none, source: 'env', provider: 'claude' } })).toContain('.env writes the study questions');
  });
  test('set up: what it helps with, what that sends, and Edit, Test, Remove', () => {
    const out = home();
    for (const words of ['What it helps with', 'checked=""', 'Study questions', 'Sends the card you are adding.', '>Edit<', '>Test<', '>Remove<']) expect(out).toContain(words);
    expect(home({ helper: { ...page, uses: { questions: false, summary: false } } })).not.toContain('checked=""');
    expect(out).toContain('Sends that person\u2019s calendar, tasks and the weather for the day.');
    expect(out).not.toContain('Choose whose slip');
    expect(home({ helper: { ...page, uses: { questions: false, summary: true } } })).toContain('Choose whose slip it goes on under Daily printout');
    expect(home({ answer: { ok: true } })).toContain('The model answered in the right form.');
  });
  test('a key to enter again is the first button, and Remove says what is forgotten', () => {
    const again = home({ helper: { ...page, provider: 'claude', model: null, needs_key: true }, problem: 'Anthropic refused the key.' });
    expect(again).toContain('Enter the key again');
    expect(again).not.toContain('>Test<');
    expect(home({ removing: true })).toContain('any saved Claude key are forgotten');
  });
});

describe('the form', () => {
  test('an AI at home: address, then the models found there; no key field', () => {
    const out = form();
    for (const words of ['Ollama (on my network)', 'LM Studio (on my network)', 'Claude (Anthropic)', 'The computer running Ollama, as this server reaches it.', 'The models installed in your Ollama.']) expect(out).toContain(words);
    expect(out).not.toContain('type="password"');
    expect(form({ models: null, draft: { ...draft, model: '' } })).toContain('Find the models');
    expect(form({ draft: { ...draft, provider: 'lm-studio' } })).toContain('http://192.168.1.20:1234');
    // A saved model the server no longer lists still shows.
    expect(form({ models: ['other'] })).toContain('<option value="llama3.1:8b" selected="">');
  });
  test('Claude: only a key, what it costs, and why it cannot be saved yet', () => {
    const claude = { ...draft, provider: 'claude' as const };
    const out = form({ draft: claude });
    for (const words of ['type="password"', 'Never shown again after you save.', 'sent to Anthropic, which charges for each use']) expect(out).toContain(words);
    expect(out).not.toContain('Address');
    expect(form({ draft: claude, replacing: false })).toContain('Key is set');
    const blocked = form({ draft: { ...claude, key: 'k' }, blocked: claudeBlocked({ secretsReady: false, secretKeySet: false }) });
    expect(blocked).toContain('Set BURROW_SECRET_KEY in .env');
    expect(blocked).toContain('type="submit" disabled=""');
    expect(claudeBlocked({ secretsReady: true, secretKeySet: true })).toBeNull();
    expect(claudeBlocked({ secretsReady: false, secretKeySet: true })).toContain('not valid');
    expect(form({ replacesEnv: true })).toContain('no longer used for study questions');
  });
  test('Save and Test wait for everything they send', () => {
    expect(aiChoice(draft, true)).toEqual({ provider: 'ollama', url: draft.url, model: draft.model });
    expect(aiChoice({ ...draft, model: '' }, true)).toBeNull();
    expect(aiChoice({ ...draft, provider: 'claude', key: ' k ' }, true)).toEqual({ provider: 'claude', key: 'k' });
    expect(aiChoice({ ...draft, provider: 'claude' }, true)).toBeNull();
    expect(aiChoice({ ...draft, provider: 'claude' }, false)).toEqual({ provider: 'claude' });
    expect(form({ draft: { ...draft, model: '' }, models: [] })).toContain('type="submit" disabled=""');
    expect(form()).not.toContain('disabled=""');
  });
});
