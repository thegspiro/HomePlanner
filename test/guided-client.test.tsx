import { expect, setSystemTime, test } from 'bun:test';
import * as React from 'react';
import { Children, isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup as html } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { api, type GuidedTask, type GuidedView, type ReviewQueue } from '../client/src/api.ts';
import { buildPassagePlan } from '../client/src/guided-passage.ts';
import { guidedCardsHref, guidedCommand, guidedFeedback, guidedInstruction, guidedMinutes, opensGuided, saveGuided } from '../client/src/guided-review.ts';
import { GuidedPassage, GuidedPractice, GuidedReview } from '../client/src/screens/GuidedReview.tsx';
import { Review } from '../client/src/screens/Review.tsx';
import { GuidedSettings } from '../client/src/GuidedSettings.tsx';
import { fixture, START } from './guided-harness.ts';

// The same dependency-free mounted-hook seam used in narration-client-ui.
// Actual pixels, focus and mobile geometry are checked separately in a browser.
function mounted<T>(component: () => T) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots: any[] = [], effects: Array<() => void> = [], cleanups: Array<() => void> = [];
  let cursor = 0;
  const dispatcher = {
    useState(initial: any) { const at = cursor++; if (!(at in slots)) slots[at] = typeof initial === 'function' ? initial() : initial;
      return [slots[at], (value: any) => { slots[at] = typeof value === 'function' ? value(slots[at]) : value; }]; },
    useRef(initial: any) { const at = cursor++; if (!(at in slots)) slots[at] = { current: initial }; return slots[at]; },
    useEffect(effect: () => void | (() => void), deps?: unknown[]) { const at = cursor++; const prior = slots[at];
      if (!prior || !deps || deps.some((value, i) => value !== prior[i])) { slots[at] = deps; effects.push(() => { const cleanup = effect(); if (cleanup) cleanups.push(cleanup); }); } },
  };
  return {
    render() { cursor = 0; const prior = internals.H; internals.H = dispatcher; try { return component(); } finally { internals.H = prior; } },
    async flush() { for (const effect of effects.splice(0)) effect(); await Bun.sleep(0); },
    close() { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); },
  };
}
function find(node: unknown, predicate: (element: ReactElement<any>) => boolean): ReactElement<any> | null {
  if (!isValidElement(node)) return null;
  const element = node as ReactElement<any>;
  if (predicate(element)) return element;
  for (const child of Children.toArray(element.props.children)) { const found = find(child, predicate); if (found) return found; }
  return null;
}
const plan = buildPassagePlan('Now the God of hope fill you with all joy and peace in believing, so that ye may abound in hope through the power of the Holy Ghost.');
const target = plan.targets.find(t => t.kind === 'word' && plan.words[t.start] === 'believing')!;
function task(patch: Partial<GuidedTask> = {}): GuidedTask {
  return { passageId: 'fixture', kind: 'target', targetKey: target.key, servedAt: 0, day: '2026-10-06',
    cue: false, firstOfDay: true, firstEver: false, phase: 'question', showWords: false, outcome: null,
    reference: 'Romans 15:13', tokens: plan.tokens, targetResult: 'none',
    positions: plan.words.map((_, i) => i === target.start ? 'blank' : 'visible'), ...patch };
}
function view(patch: Partial<GuidedView> = {}): GuidedView {
  return { revision: 7, task: task(), stop: null, workCount: 1, spentMs: 45000, minutesLeft: 9.25, finished: false, ...patch };
}
const practice = (v: GuidedView, allowance = 10) => <GuidedPractice view={v} allowance={allowance} busy={false} error="" notice="" hasCards={false} onLeave={() => {}} onAction={() => {}} onRetry={() => {}} />;
const escaped = (text: string) => html(<p>{text}</p>).slice(3, -4);

test('target words are hidden without leaking into accessible text; punctuation and context remain', () => {
  const markup = html(<GuidedPassage task={task()} />);
  expect(markup).toContain('Now the God of hope');
  expect(markup).not.toContain('believing');
  expect(markup).toContain('Missing word');
  expect(markup).toContain('</span>, so that');
  const cued = task({ cue: true, positions: plan.words.map((_, i) => i === target.start ? 'first-letter' : 'visible') });
  expect(html(<GuidedPassage task={cued} />)).toContain('first letter b');
  const answer = task({ phase: 'answer', showWords: true, positions: plan.words.map(() => 'visible') });
  expect(html(<GuidedPassage task={answer} />)).toContain('class="guided-answer-word">believing</span>,');
});

test('shared curriculum identifies phrases, including every word of a multiword blank', () => {
  const phrase = plan.targets.find(t => t.kind === 'phrase')!;
  const t = task({ targetKey: phrase.key, positions: plan.words.map((_, i) => i >= phrase.start && i < phrase.end ? 'blank' : 'visible') });
  expect(guidedInstruction(t)).toBe('Say the missing phrase aloud.');
  expect(html(<GuidedPassage task={t} />).match(/Missing word/g)).toHaveLength(phrase.end - phrase.start);
});

test('first-letter whole-passage practice and unaided recall are distinct', () => {
  const supported = task({ kind: 'supported', targetKey: null, cue: true, positions: plan.words.map(() => 'first-letter') });
  const supportedHtml = html(practice(view({ task: supported })));
  expect(supportedHtml).toContain('Use the first letters to say the passage.');
  expect(supportedHtml).toContain('First letters are here to help.');
  expect(supportedHtml).toContain('N t G o h f y');
  expect(supportedHtml).not.toContain('class="guided-blank"');
  expect(supportedHtml).not.toContain('believing');
  const recall = task({ kind: 'recall', targetKey: null, positions: plan.words.map(() => 'blank') });
  const recallHtml = html(practice(view({ task: recall })));
  expect(recallHtml).toContain('Try the passage from memory.');
  expect(recallHtml).not.toContain('Missing word');
  expect(recallHtml).not.toContain('Now the God');
  const answer = html(practice(view({ task: { ...recall, phase: 'answer', showWords: true, positions: plan.words.map(() => 'visible') } })));
  expect(answer).toContain('I remembered it'); expect(answer).toContain('I needed help'); expect(answer).toContain('Now the God');
});

test('each task phase has its proper named actions; feedback never offers another grade', () => {
  expect(html(practice(view({ task: task({ kind: 'read', showWords: true, positions: plan.words.map(() => 'visible') }) })))).toContain('Ready to try');
  expect(html(practice(view()))).toContain('Help me');
  const answer = html(practice(view({ task: task({ phase: 'answer', showWords: true }) })));
  expect(answer).toContain('I said it'); expect(answer).toContain('I missed it'); expect(answer).not.toContain('Help me');
  const feedback = task({ phase: 'feedback', outcome: 'help', showWords: true });
  const markup = html(practice(view({ task: feedback })));
  expect(markup).toContain('Continue'); expect(markup).not.toContain('I said it');
  expect(markup).toContain('Read along with support.'); expect(markup).toContain(escaped(guidedFeedback(feedback)));
  expect(guidedFeedback(task({ kind: 'supported', phase: 'feedback', outcome: 'success' }))).toContain('not an unaided memory check');
});

const feedbackCases: Array<{ name: string; patch: Partial<GuidedTask>; line: string }> = [
  { name: 'first success', patch: { outcome: 'success' }, line: "Keep this same small target. We'll try it again after other words; no extra blanks yet." },
  { name: 'success rest', patch: { outcome: 'success', targetResult: 'rested_successes' }, line: 'You recalled these same words twice, with other practice in between. Leave them here for today; check them another day before making the task harder.' },
  { name: 'first miss', patch: { outcome: 'miss' }, line: "Say the highlighted words while they're visible. We'll try this same target after other practice, with its first letter to help." },
  { name: 'first help', patch: { outcome: 'help' }, line: "Say the highlighted words while they're visible. We'll try this same target after other practice, with its first letter to help." },
  { name: 'miss rest', patch: { outcome: 'miss', targetResult: 'rested_misses' }, line: "Let's leave these words for today. We'll return with support another day." },
  { name: 'help rest', patch: { outcome: 'help', targetResult: 'rested_misses' }, line: "Let's leave these words for today. We'll return with support another day." },
  { name: 'learned on a later day', patch: { outcome: 'success', targetResult: 'learned' }, line: 'You remembered these words on a new day. Next time a little more of the passage will be hidden.' },
  { name: 'placed from prior learning', patch: { outcome: 'success', targetResult: 'placed', firstEver: true }, line: 'You remembered these words. Next time a little more of the passage will be hidden.' },
  { name: 'recall remembered', patch: { kind: 'recall', outcome: 'success' }, line: 'You recalled the passage without help. This informs its next review.' },
  { name: 'recall needed help', patch: { kind: 'recall', outcome: 'miss' }, line: 'Read the passage with support. This brings back guided practice and does not count as unaided recall.' },
  { name: 'recall read with support', patch: { kind: 'recall', outcome: 'help' }, line: 'Read the passage with support. This brings back guided practice and does not count as unaided recall.' },
  { name: 'first-letter success', patch: { kind: 'supported', outcome: 'success' }, line: 'The first letters helped you practise the whole passage. This is supported practice, not an unaided memory check.' },
  { name: 'first-letter miss', patch: { kind: 'supported', outcome: 'miss' }, line: 'Read along with the full passage. Keep this support while the words become familiar.' },
  { name: 'first-letter help', patch: { kind: 'supported', outcome: 'help' }, line: 'Read along with the full passage. Keep this support while the words become familiar.' },
  { name: 'read', patch: { kind: 'read', outcome: 'ready' }, line: 'Now try a small part, with the surrounding words here to help.' },
];
for (const { name, patch, line } of feedbackCases) test(`feedback: ${name} uses the approved line`, () => {
  const feedback = task({ phase: 'feedback', showWords: true, ...patch });
  expect(guidedFeedback(feedback)).toBe(line);
  const markup = html(practice(view({ task: feedback })));
  expect(markup).toContain(escaped(line));
  expect(markup).not.toContain('in this example'); expect(markup).not.toContain('In the app');
  expect(guidedFeedback({ ...feedback, phase: 'question' })).toBe('');
});

for (const reason of ['nothing ready', 'ten minutes done'] as const) {
  for (const allowance of [1, 10]) for (const remaining of [0, 1, 12]) test(`stop: ${reason}, ${allowance} minutes, ${remaining} due recalls`, () => {
    const stopped = view({ task: null, stop: { reason, unservedDueRecalls: remaining }, spentMs: allowance * 60000, minutesLeft: 0 });
    const markup = html(practice(stopped, allowance));
    const expected = reason === 'ten minutes done' ? `About ${allowance} ${allowance === 1 ? 'minute' : 'minutes'} is a good place to pause.`
      : "Everything that's ready today is done. More opens tomorrow.";
    expect(markup).toContain(escaped(expected)); expect(markup).not.toContain(reason);
    expect(markup).toContain(`${allowance} of ${allowance} ${allowance === 1 ? 'minute' : 'minutes'} used`);
    expect(markup).toContain(`about ${allowance} ${allowance === 1 ? 'minute' : 'minutes'}`);
    expect(markup).not.toContain('1 minutes'); expect(markup).not.toContain('due recalls left');
    if (remaining) expect(markup).toContain(`${remaining} ${remaining === 1 ? 'passage' : 'passages'} still waiting for a memory check.`);
    else expect(markup).not.toContain('still waiting for a memory check');
    expect(markup).not.toContain('Finish for now');
    expect(html(practice({ ...stopped, task: task({ phase: 'feedback', outcome: 'success' }) }))).toContain('Continue');
  });
}

test('pause and resume keep their plain labels; the allowance is not inferred from elapsed time', () => {
  const paused = html(practice(view({ finished: true })));
  expect(paused).toContain('Finished for now'); expect(paused).toContain('Resume'); expect(paused).not.toContain('Show answer');
  expect(html(practice(view({ spentMs: 0 })))).toContain('0 of 10 minutes used');
  expect(html(practice(view({ spentMs: 630000 })))).toContain('10 of 10 minutes used');
});

test('answers get fresh keys and exact revisions; retries retain the command unchanged', async () => {
  const original = globalThis.fetch;
  const sent: Array<{ path: string; init: RequestInit }> = [];
  globalThis.fetch = (async (path, init = {}) => { sent.push({ path: String(path), init }); return Response.json(view()); }) as typeof fetch;
  try {
    const one = guidedCommand(view(), 'success'), two = guidedCommand(view(), 'success');
    expect(one.key).not.toBe(two.key); expect(one.revision).toBe(7);
    await saveGuided(one); await saveGuided(one);
    expect(sent[0].init.body).toBe(sent[1].init.body);
    expect(JSON.parse(String(sent[0].init.body))).toEqual({ revision: 7, key: one.key, outcome: 'success' });
    for (const action of ['ready', 'miss', 'help', 'reveal', 'continue', 'finish', 'resume'] as const) await saveGuided(guidedCommand(view(), action), 'a b');
    expect(sent.map(s => s.path)).toEqual([
      // The deck rides every step since 2026-11-12, so a deck session stays on its deck.
      '/api/m/scriptorium/guided/answer', '/api/m/scriptorium/guided/answer', '/api/m/scriptorium/guided/answer?deck=a%20b', '/api/m/scriptorium/guided/answer?deck=a%20b', '/api/m/scriptorium/guided/answer?deck=a%20b',
      '/api/m/scriptorium/guided/reveal?deck=a%20b', '/api/m/scriptorium/guided/continue?deck=a%20b', '/api/m/scriptorium/guided/finish', '/api/m/scriptorium/guided/start?deck=a%20b',
    ]);
    expect(sent.every(s => s.init.credentials === 'same-origin')).toBe(true);
    expect(JSON.parse(String(sent[5].init.body))).toEqual({ revision: 7 });
    expect(JSON.parse(String(sent[6].init.body))).toEqual({ revision: 7 });
    expect(sent[8].init.method).toBe('POST');
  } finally { globalThis.fetch = original; }
});

test('409 uses the exact current task without advancing it, including null-task stops', async () => {
  const original = globalThis.fetch;
  try {
    for (const current of [view({ revision: 18 }), view({ revision: 19, task: null, stop: { reason: 'nothing ready', unservedDueRecalls: 0 } })]) {
      let calls = 0;
      globalThis.fetch = (async (_path, _init) => { calls++; return Response.json({ error: 'stale_task', current }, { status: 409 }); }) as typeof fetch;
      expect(await saveGuided(guidedCommand(view(), 'success'))).toEqual({ view: current, changedElsewhere: true });
      expect(calls).toBe(1);
    }
  } finally { globalThis.fetch = original; }
});

for (const finished of [false, true]) test(`I6: opening shows a neutral state through a failed start and retry; finished=${finished}`, async () => {
  const original = api.guidedStart;
  const initial = view({ revision: null, task: null, finished });
  let resolve!: (value: GuidedView) => void, reject!: (error: Error) => void;
  let starts = 0;
  api.guidedStart = () => { starts++; return new Promise((ok, fail) => { resolve = ok; reject = fail; }); };
  const screen = mounted(() => GuidedReview({ initial, allowance: 10, hasCards: false, onLeave() {}, onModeChanged() {} }));
  const opening = () => {
    const markup = html(screen.render());
    expect(markup).toContain('Opening your practice');
    for (const line of ['A good place to stop', 'Nothing is ready', 'Load current task', 'Finished for now', 'Resume', 'Show answer']) {
      expect(markup).not.toContain(line);
    }
  };
  try {
    opening(); await screen.flush(); opening(); expect(starts).toBe(1);
    reject(new Error('offline')); await screen.flush(); opening();
    expect(html(screen.render())).toContain('Try again');
    screen.render().props.onRetry(); await screen.flush(); opening(); expect(starts).toBe(2);
    resolve(view()); await screen.flush();
    const markup = html(screen.render());
    expect(markup).not.toContain('Opening your practice'); expect(markup).toContain('Show answer');
    expect(screen.render().props.view.finished).toBe(false);
  } finally { screen.close(); api.guidedStart = original; }
});

test('ISC-45: opening the mounted guided screen POSTs start; reloading resumes the revealed task', async () => {
  setSystemTime(new Date(START)); const f = fixture(1); f.enable();
  const original = globalThis.fetch;
  const sent: Array<[string, string]> = [];
  globalThis.fetch = (async (path, init = {}) => {
    sent.push([String(path), init.method ?? 'GET']);
    const r = await f.call(String(path), init.method ?? 'GET', init.body ? JSON.parse(String(init.body)) : undefined);
    return Response.json(r.body, { status: r.status });
  }) as typeof fetch;
  try {
    const initial = await api.guidedCurrent();
    expect(initial.revision).toBeNull(); expect(initial.preview?.kind).toBe('read');
    expect(f.db.query('SELECT * FROM guided_sessions').all()).toEqual([]);
    const screen = mounted(() => GuidedReview({ initial, allowance: 10, hasCards: false, onLeave() {}, onModeChanged() {} }));
    try {
      screen.render(); await screen.flush();
      const read = screen.render().props.view;
      expect(read.task.kind).toBe('read'); expect(read.revision).toBeNumber();
      const feedback = await api.guidedAnswer(read.revision, 'first-read', 'ready');
      const next = await api.guidedContinue(feedback.revision);
      const revealed = await api.guidedReveal(next.revision);
      const reopened = mounted(() => GuidedReview({ initial: revealed, allowance: 10, hasCards: false, onLeave() {}, onModeChanged() {} }));
      try {
        reopened.render(); await reopened.flush();
        expect(reopened.render().props.view).toEqual(revealed);
        expect(sent.filter(([path]) => path.endsWith('/start'))).toEqual([
          ['/api/m/scriptorium/guided/start', 'POST'], ['/api/m/scriptorium/guided/start', 'POST'],
        ]);
      } finally { reopened.close(); }
      const paused = await api.guidedFinish();
      expect(paused.finished).toBe(true);
      const resumed = mounted(() => GuidedReview({ initial: paused, allowance: 10, hasCards: false, onLeave() {}, onModeChanged() {} }));
      try {
        expect(html(resumed.render())).toContain('Opening your practice');
        await resumed.flush();
        expect(resumed.render().props.view.finished).toBe(false);
        expect(resumed.render().props.view.task).toEqual(revealed.task);
      } finally { resumed.close(); }
    } finally { screen.close(); }
  } finally { globalThis.fetch = original; f.close(); setSystemTime(); }
});

test('ISC-47: an invalidated task with a preview moves on through an explicit POST, never resubmits the answer', async () => {
  const original = globalThis.fetch;
  const { servedAt, ...preview } = task();
  const sent: Array<[string, string]> = [];
  globalThis.fetch = (async (path, init = {}) => {
    sent.push([String(path), init.method ?? 'GET']);
    return sent.length === 1
      ? Response.json({ error: 'stale_task', current: view({ revision: null, task: null, preview }) }, { status: 409 })
      : Response.json(view({ revision: 10 }));
  }) as typeof fetch;
  try {
    expect(await saveGuided(guidedCommand(view(), 'success'))).toEqual({ view: view({ revision: 10 }), changedElsewhere: true });
    expect(sent).toEqual([['/api/m/scriptorium/guided/answer', 'POST'], ['/api/m/scriptorium/guided/start', 'POST']]);
  } finally { globalThis.fetch = original; }
});

test('answer keys work on plain HTTP where randomUUID is absent', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!;
  const random = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: random } });
  try {
    expect(globalThis.crypto.randomUUID).toBeUndefined();
    const keys = new Set(['ready', 'help', 'miss', 'success'].map(action =>
      guidedCommand(view(), action as 'ready' | 'help' | 'miss' | 'success').key));
    expect(keys.size).toBe(4);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f]{32}$/);
  } finally { Object.defineProperty(globalThis, 'crypto', descriptor); }
});

test('mode-off conflict refetches the queue and can return to legacy review; failed refetch remains an error', async () => {
  const original = globalThis.fetch;
  try {
    let calls = 0;
    globalThis.fetch = (async (_path, _init) => ++calls === 1 ? Response.json({ error: 'guided_off' }, { status: 409 }) : Response.json({ cards: [] })) as typeof fetch;
    expect(await saveGuided(guidedCommand(view(), 'reveal'))).toEqual({ view: null, changedElsewhere: true });
    calls = 0;
    globalThis.fetch = (async (_path, _init) => { if (++calls === 1) return Response.json({ error: 'guided_off' }, { status: 409 }); throw new Error('offline'); }) as typeof fetch;
    await expect(saveGuided(guidedCommand(view(), 'reveal'))).rejects.toThrow('offline');
  } finally { globalThis.fetch = original; }
});

test('pending and failed answers preserve the complete view; duplicate clicks submit once; Try again reuses the key', async () => {
  const original = api.guidedAnswer;
  const originalStart = api.guidedStart;
  const initial = view({ task: task({ phase: 'answer', showWords: true }) });
  api.guidedStart = async () => initial;
  const accepted = view({ revision: 8, spentMs: 60000, task: task({ phase: 'feedback', outcome: 'success', showWords: true }) });
  const sent: unknown[][] = [];
  let reject!: (error: Error) => void;
  api.guidedAnswer = (...args) => { sent.push(args); return new Promise((_, fail) => { reject = fail; }); };
  const screen = mounted(() => GuidedReview({ initial, allowance: 10, hasCards: false, onLeave() {}, onModeChanged() {} }));
  try {
    const start = screen.render(); await screen.flush();
    start.props.onAction('success'); start.props.onAction('success');
    expect(sent).toHaveLength(1); expect(screen.render().props.busy).toBe(true); expect(screen.render().props.view).toEqual(initial);
    reject(new Error('offline')); await screen.flush();
    const failed = screen.render(); expect(failed.props.view).toEqual(initial); expect(failed.props.error).toContain('Try again');
    failed.props.onAction('miss'); expect(sent).toHaveLength(1);
    api.guidedAnswer = async (...args) => { sent.push(args); return accepted; };
    failed.props.onRetry(); await screen.flush();
    expect(sent).toHaveLength(2); expect(sent[1]).toEqual(sent[0]); expect(screen.render().props.view).toEqual(accepted);
    expect(screen.render().props.error).toBe('');
  } finally { screen.close(); api.guidedAnswer = original; api.guidedStart = originalStart; }
});

test('real router: lost answer response, retry, reload, second-device reveal, and finish/resume preserve server state', async () => {
  setSystemTime(new Date(START)); const f = fixture(1); f.enable();
  const original = globalThis.fetch;
  let loseResponse = false;
  globalThis.fetch = (async (path, init = {}) => {
    const result = await f.call(String(path), init.method ?? 'GET', init.body ? JSON.parse(String(init.body)) : undefined);
    if (loseResponse) { loseResponse = false; throw new Error('response lost'); }
    return Response.json(result.body, { status: result.status });
  }) as typeof fetch;
  try {
    let v = await api.guidedStart();
    setSystemTime(new Date(Date.now() + 5000));
    const ready = guidedCommand(v, 'ready'); loseResponse = true;
    await expect(saveGuided(ready)).rejects.toThrow('response lost');
    const retry = (await saveGuided(ready)).view!;
    expect(retry.task?.phase).toBe('feedback'); expect(retry.spentMs).toBe(5000);
    expect(f.db.query('SELECT id FROM guided_events').all()).toHaveLength(1);
    // Answers additionally carry a receipt; current returns only GuidedView.
    expect(await api.guidedCurrent()).toEqual({ revision: retry.revision, task: retry.task, stop: retry.stop,
      workCount: retry.workCount, spentMs: retry.spentMs, minutesLeft: retry.minutesLeft, finished: retry.finished });
    v = await api.guidedContinue(retry.revision);
    const stale = guidedCommand(v, 'help');
    const revealed = await api.guidedReveal(v.revision);
    expect(await api.guidedCurrent()).toEqual(revealed);
    expect((await saveGuided(stale)).view).toEqual(revealed);
    const paused = await api.guidedFinish(); expect(paused.finished).toBe(true);
    const resumed = (await saveGuided(guidedCommand(paused, 'resume'))).view!;
    expect(resumed.finished).toBe(false); expect(resumed.task).toEqual(revealed.task); expect(resumed.spentMs).toBe(5000);
    expect(f.db.query('SELECT id FROM guided_events').all()).toHaveLength(1);
  } finally { globalThis.fetch = original; f.close(); setSystemTime(); }
});

test('routing: legacy and scoped ordinary cards stay legacy; guided study and stopping remain reachable', () => {
  const queue = { cards: [{}], guided: view() } as ReviewQueue;
  expect(opensGuided({ ...queue, guided: undefined })).toBe(false);
  expect(opensGuided(queue)).toBe(true); expect(opensGuided(queue, 'verses')).toBe(true);
  expect(opensGuided({ ...queue, guided: view({ workCount: 0 }) }, 'cards')).toBe(false);
  expect(opensGuided({ ...queue, cards: [], guided: view({ task: null, stop: { reason: 'nothing ready', unservedDueRecalls: 2 } }) }, 'verses')).toBe(true);
  expect(opensGuided(queue, undefined, true)).toBe(false);
  expect(opensGuided({ ...queue, cards: [] }, 'cards', false, false)).toBe(false);
  expect(guidedCardsHref('one & two')).toBe('/review?cards=1&deck=one%20%26%20two');
});

test('Review entry consumes queue guided payload and configured minutes; cards path uses the existing screen', async () => {
  const original = { queue: api.queue, prefs: api.guidedPrefs, ladder: api.ladder, window: globalThis.window };
  const requested: unknown[] = [];
  api.queue = async (_limit, deck) => { requested.push(deck); return { cards: [], guided: view() } as unknown as ReviewQueue; };
  api.guidedPrefs = async () => ({ guided_minutes: 3 }) as any;
  api.ladder = async () => ({ ladder: [{ deck: { id: 'verse deck' } }] }) as any;
  try {
    for (const search of ['?deck=verse%20deck', '?cards=1']) {
      (globalThis as any).window = { location: { search } };
      const screen = mounted(() => Review({ onLeave() {} }));
      try {
        screen.render(); await screen.flush(); const tree = screen.render();
        if (search.includes('cards')) expect(tree.type).not.toBe(GuidedReview);
        else { expect(tree.type).toBe(GuidedReview); expect(tree.props.initial).toEqual(view()); expect(tree.props.allowance).toBe(3); }
      } finally { screen.close(); }
    }
    expect(requested).toEqual(['verse deck', undefined]);
  } finally { api.queue = original.queue; api.guidedPrefs = original.prefs; api.ladder = original.ladder; (globalThis as any).window = original.window; }
});

test('minutes validation accepts only whole minutes in 1–60', () => {
  for (const value of ['', ' ', '0', '-1', '61', '1.5', 'no', 'Infinity']) expect(guidedMinutes(value)).toBeNull();
  expect(guidedMinutes('1')).toBe(1); expect(guidedMinutes('60')).toBe(60);
});

test('Keeper settings send only the chosen fields; members see On/Off and minutes without controls', async () => {
  const original = { get: api.guidedPrefs, set: api.setGuidedPrefs };
  let prefs = { guided_learning: false, guided_minutes: 10 } as any;
  const patches: unknown[] = [], people: unknown[] = [];
  api.guidedPrefs = async user => { people.push(user); return prefs; };
  api.setGuidedPrefs = async (patch, user) => { patches.push([patch, user]); prefs = { ...prefs, ...patch }; return prefs; };
  const keeper = mounted(() => GuidedSettings({ keeper: true, user: 'child' }));
  const member = mounted(() => GuidedSettings({ keeper: false }));
  try {
    keeper.render(); await keeper.flush();
    const switchButton = find(keeper.render(), e => e.props.role === 'switch')!;
    expect(switchButton.props['aria-checked']).toBe(false);
    switchButton.props.onClick(); await keeper.flush();
    expect(find(keeper.render(), e => e.props.role === 'switch')!.props['aria-checked']).toBe(true);
    find(keeper.render(), e => e.type === 'input')!.props.onChange({ currentTarget: { value: '60' } });
    find(keeper.render(), e => e.type === 'form')!.props.onSubmit({ preventDefault() {} }); await keeper.flush();
    expect(patches).toEqual([[{ guided_learning: true }, 'child'], [{ guided_minutes: 60 }, 'child']]);
    member.render(); await member.flush(); const markup = html(member.render());
    expect(markup).toContain('On · 60 minutes a day'); expect(markup).not.toContain('<button'); expect(markup).not.toContain('<input');
    expect(people).toEqual(['child', undefined]);
  } finally { keeper.close(); member.close(); api.guidedPrefs = original.get; api.setGuidedPrefs = original.set; }
});

test('late settings response for an unmounted person cannot update a newly selected person', async () => {
  const original = api.guidedPrefs;
  let resolve!: (value: any) => void;
  api.guidedPrefs = user => user === 'old' ? new Promise(r => { resolve = r; }) : Promise.resolve({ guided_learning: false, guided_minutes: 2 } as any);
  const old = mounted(() => GuidedSettings({ keeper: true, user: 'old' }));
  const next = mounted(() => GuidedSettings({ keeper: true, user: 'next' }));
  try {
    old.render(); await old.flush(); old.close(); next.render(); await next.flush();
    resolve({ guided_learning: true, guided_minutes: 60 }); await next.flush();
    expect(html(next.render())).toContain('Off · 2 minutes a day');
  } finally { next.close(); api.guidedPrefs = original; }
});

test('expanded prefs requests encode the person and retain guided fields on both GET and PATCH', async () => {
  const original = globalThis.fetch; const calls: Array<[string, RequestInit]> = [];
  globalThis.fetch = (async (url, init = {}) => { calls.push([String(url), init]); return Response.json({ guided_learning: false, guided_minutes: 10 }); }) as typeof fetch;
  try {
    await api.guidedPrefs(); await api.guidedPrefs('child & one'); await api.setGuidedPrefs({ guided_minutes: 1 }, 'child & one');
    expect(calls.map(c => c[0])).toEqual(['/api/m/scriptorium/prefs?guided=1', '/api/m/scriptorium/prefs?guided=1&user=child%20%26%20one', '/api/m/scriptorium/prefs?guided=1&user=child%20%26%20one']);
    expect(calls[2][1].method).toBe('PATCH'); expect(JSON.parse(String(calls[2][1].body))).toEqual({ guided_minutes: 1 });
  } finally { globalThis.fetch = original; }
});

test('CSS and screen-wiring source guards; actual focus, geometry and integration remain browser checks', () => {
  const css = readFileSync(new URL('../client/src/guided.css', import.meta.url), 'utf8');
  expect(css.length).toBeGreaterThan(1000);
  expect(css).not.toMatch(/#[\da-f]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/i);
  expect(css).not.toMatch(/transition\s*:/);
  expect(css).toContain('min-height: 100dvh'); expect(css).toContain('min-height: 48px'); expect(css).toContain(':focus-visible');
  expect(css).not.toContain('overflow-x: hidden');
  const admin = readFileSync(new URL('../client/src/screens/Admin.tsx', import.meta.url), 'utf8');
  const stats = readFileSync(new URL('../client/src/screens/Stats.tsx', import.meta.url), 'utf8');
  expect(admin).toContain('<GuidedSettings key={selected} keeper user={selected} />');
  expect(stats).toContain('<GuidedSettings key={me.id} keeper={false} />');
});
