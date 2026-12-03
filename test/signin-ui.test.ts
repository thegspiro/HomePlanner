import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

type ProbeResult = {
  form: {
    formCount: number;
    username: Record<string, unknown>;
    password: Record<string, unknown>;
    submitText: string;
  };
  preAuthFetches: number;
  success: {
    initialUsername: string;
    storedUsername: string | null;
    requestBody: unknown;
    fetches: number;
    prevented: boolean;
    done: number;
  };
  failure: {
    formCount: number;
    notice: string;
    username: string;
    password: string;
    storedUsername: string | null;
    fetches: number;
    done: number;
  };
};

/*
 * This probe runs in a child process because Bun's module mocks are process-wide.
 * Keeping the small hook driver here exercises SignIn's real event handlers and API
 * call without leaking a mocked React module into any other test file.
 */
const probeSource = String.raw`
import { mock } from 'bun:test';
import * as React from 'react';

let values = [];
let cursor = 0;

function useState(initial) {
  const index = cursor++;
  if (index >= values.length) {
    values[index] = typeof initial === 'function' ? initial() : initial;
  }
  return [
    values[index],
    (next) => {
      values[index] = typeof next === 'function' ? next(values[index]) : next;
    },
  ];
}

mock.module('react', () => ({ ...React, useState }));

let trackedCalls = [];
let trackedResponse = { status: 500, body: { message: 'unexpected pre-auth request' } };
globalThis.fetch = async (input, init = {}) => {
  trackedCalls.push({ input: String(input), init });
  return new Response(JSON.stringify(trackedResponse.body), {
    status: trackedResponse.status,
    headers: { 'content-type': 'application/json' },
  });
};

const { SignIn } = await import('./client/src/screens/SignIn.tsx');
const importFetches = trackedCalls.length;

function elements(node, found = []) {
  if (Array.isArray(node)) {
    for (const child of node) elements(child, found);
    return found;
  }
  if (!node || typeof node !== 'object') return found;
  if ('type' in node && 'props' in node) {
    found.push(node);
    elements(node.props.children, found);
  }
  return found;
}

function text(node) {
  if (Array.isArray(node)) return node.map(text).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object' || !('props' in node)) return '';
  return text(node.props.children);
}

function find(root, type, predicate = () => true) {
  const match = elements(root).find((node) => node.type === type && predicate(node.props));
  if (!match) throw new Error('missing ' + type);
  return match;
}

function startHarness(initialUsername, response) {
  values = [];
  cursor = 0;
  let done = 0;
  trackedCalls = [];
  trackedResponse = response;
  const calls = trackedCalls;
  const stored = new Map();
  if (initialUsername !== null) stored.set('burrow:last-username', initialUsername);

  globalThis.localStorage = {
    getItem(key) {
      return stored.has(key) ? stored.get(key) : null;
    },
    setItem(key, value) {
      stored.set(key, String(value));
    },
    removeItem(key) {
      stored.delete(key);
    },
    clear() {
      stored.clear();
    },
    key(index) {
      return [...stored.keys()][index] ?? null;
    },
    get length() {
      return stored.size;
    },
  };

  return {
    calls,
    stored,
    done: () => done,
    render() {
      cursor = 0;
      return SignIn({ onDone: () => { done += 1; } });
    },
  };
}

async function eventually(predicate) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('SignIn state did not settle');
}

const initial = startHarness('nora', { status: 200, body: {} });
const initialTree = initial.render();
const initialForms = elements(initialTree).filter((node) => node.type === 'form');
const initialUsername = find(
  initialTree,
  'input',
  (props) => props.name === 'username',
);
const initialPassword = find(
  initialTree,
  'input',
  (props) => props.name === 'password',
);
const initialSubmit = find(
  initialTree,
  'button',
  (props) => props.type === 'submit',
);

const success = startHarness(
  '  maya  ',
  { status: 200, body: { id: 'maya', username: 'maya' } },
);
let successTree = success.render();
const successInitialUsername = find(
  successTree,
  'input',
  (props) => props.name === 'username',
).props.value;
find(
  successTree,
  'input',
  (props) => props.name === 'password',
).props.onChange({ currentTarget: { value: 'long-enough-password' } });
successTree = success.render();
let successPrevented = false;
find(successTree, 'form').props.onSubmit({
  preventDefault() {
    successPrevented = true;
  },
});
await eventually(() => success.done() === 1);

const failure = startHarness(
  null,
  { status: 401, body: { message: 'wrong username or password' } },
);
let failureTree = failure.render();
find(
  failureTree,
  'input',
  (props) => props.name === 'username',
).props.onChange({ currentTarget: { value: '  leo  ' } });
find(
  failureTree,
  'input',
  (props) => props.name === 'password',
).props.onChange({ currentTarget: { value: 'wrong-password' } });
failureTree = failure.render();
find(failureTree, 'form').props.onSubmit({ preventDefault() {} });
await eventually(() => {
  const rendered = failure.render();
  return (
    text(find(rendered, 'p', (props) => props.className === 'notice')) ===
      'wrong username or password' &&
    find(rendered, 'form').props['aria-busy'] === false
  );
});
failureTree = failure.render();

console.log(JSON.stringify({
  form: {
    formCount: initialForms.length,
    username: {
      type: initialUsername.props.type,
      name: initialUsername.props.name,
      autoComplete: initialUsername.props.autoComplete,
      autoCapitalize: initialUsername.props.autoCapitalize,
      autoCorrect: initialUsername.props.autoCorrect,
      spellCheck: initialUsername.props.spellCheck,
      placeholder: initialUsername.props.placeholder,
    },
    password: {
      type: initialPassword.props.type,
      name: initialPassword.props.name,
      autoComplete: initialPassword.props.autoComplete,
    },
    submitText: text(initialSubmit),
  },
  preAuthFetches: importFetches + initial.calls.length,
  success: {
    initialUsername: successInitialUsername,
    storedUsername: success.stored.get('burrow:last-username') ?? null,
    requestBody: JSON.parse(success.calls[0].init.body),
    fetches: success.calls.length,
    prevented: successPrevented,
    done: success.done(),
  },
  failure: {
    formCount: elements(failureTree).filter((node) => node.type === 'form').length,
    notice: text(find(failureTree, 'p', (props) => props.className === 'notice')),
    username: find(
      failureTree,
      'input',
      (props) => props.name === 'username',
    ).props.value,
    password: find(
      failureTree,
      'input',
      (props) => props.name === 'password',
    ).props.value,
    storedUsername: failure.stored.get('burrow:last-username') ?? null,
    fetches: failure.calls.length,
    done: failure.done(),
  },
}));
`;

const root = fileURLToPath(new URL('..', import.meta.url));
const probe = spawnSync(process.execPath, ['--eval', probeSource], {
  cwd: root,
  encoding: 'utf8',
});

if (probe.status !== 0) {
  throw new Error(`SignIn UI probe failed:\n${probe.stderr || probe.stdout}`);
}

const result = JSON.parse(probe.stdout.trim()) as ProbeResult;

describe('sign-in screen', () => {
  test('renders one username/password form with keychain-compatible attributes', () => {
    expect(result.form).toEqual({
      formCount: 1,
      username: {
        type: 'text',
        name: 'username',
        autoComplete: 'username',
        autoCapitalize: 'none',
        autoCorrect: 'off',
        spellCheck: false,
        placeholder: 'first.last',
      },
      password: {
        type: 'password',
        name: 'password',
        autoComplete: 'current-password',
      },
      submitText: 'Come in',
    });
  });

  test('makes no pre-auth network request before submit', () => {
    expect(result.preAuthFetches).toBe(0);
  });

  test('prefills the last username and saves its normalized form after success', () => {
    expect(result.success).toEqual({
      initialUsername: '  maya  ',
      storedUsername: 'maya',
      requestBody: {
        username: 'maya',
        secret: 'long-enough-password',
      },
      fetches: 1,
      prevented: true,
      done: 1,
    });
  });

  test('shows a failed sign-in notice and keeps the completed form', () => {
    expect(result.failure).toEqual({
      formCount: 1,
      notice: 'wrong username or password',
      username: '  leo  ',
      password: 'wrong-password',
      storedUsername: null,
      fetches: 1,
      done: 0,
    });
  });
});
