import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ageSince,
  bulkConfirmation,
  createDraftAfterNameChange,
  GuestAccessFields,
  guestModuleOptions,
  LadderRungRow,
  ladderRungPresentation,
  labelsForScopes,
  visibleScopeOptions,
} from '../client/src/screens/Admin.tsx';
import type {
  AdminBulkAction,
  AdminPerson,
  LadderRung,
  ScopeOption,
} from '../client/src/api.ts';

const adminSource = readFileSync(
  new URL('../client/src/screens/Admin.tsx', import.meta.url),
  'utf8',
);
const statsSource = readFileSync(
  new URL('../client/src/screens/Stats.tsx', import.meta.url),
  'utf8',
);
const shelfSource = readFileSync(
  new URL('../client/src/screens/Shelf.tsx', import.meta.url),
  'utf8',
);
const apiSource = readFileSync(new URL('../client/src/api.ts', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../client/src/App.tsx', import.meta.url), 'utf8');
const homeSource = readFileSync(new URL('../client/src/screens/Home.tsx', import.meta.url), 'utf8');
const cssSource = readFileSync(new URL('../client/src/app.css', import.meta.url), 'utf8');

describe('keeper desk client policy', () => {
  test('only named registry permissions can become checkboxes', () => {
    const options: ScopeOption[] = [
      { scope: 'core:read', label: 'The Burrow (core) — read' },
      { scope: 'memory:write', label: 'The Remembrall — write' },
      { scope: '*', label: 'Everything' },
      { scope: 'admin', label: 'Administrator' },
    ];

    expect(visibleScopeOptions(options)).toEqual(options.slice(0, 2));
    expect(labelsForScopes(['memory:write', 'gone:read'], options)).toEqual([
      'The Remembrall — write',
      'permission no longer in use',
    ]);
  });

  test('registry scopes become one grant checkbox per module', () => {
    const options: ScopeOption[] = [
      { scope: 'core:read', label: 'The Burrow (core) — read' },
      { scope: 'core:write', label: 'The Burrow (core) — write' },
      { scope: 'scriptorium:read', label: 'The Remembrall — read' },
      { scope: 'scriptorium:write', label: 'The Remembrall — write' },
      { scope: 'map:read', label: "Marauder's Map — read" },
      { scope: 'map:write', label: "Marauder's Map — write" },
      { scope: 'retired:read', label: 'Retired — read' },
    ];

    expect(guestModuleOptions(options)).toEqual([
      { id: 'scriptorium', label: 'The Remembrall' },
      { id: 'map', label: "Marauder's Map" },
    ]);
  });

  test('the Guests editor renders grants and standing from the server payload', () => {
    const guest: AdminPerson = {
      id: 'nana',
      name: 'Nana',
      username: 'nana.guest',
      glyph: '🕯',
      role: 'guest',
      auth_kind: 'password',
      slug: 'nana',
      birthday: null,
      blurb: null,
      sort: 90,
      has_secret: true,
      locked: false,
      disabled_at: null,
      pronoun: 'her',
      called: null,
      grants: ['map'],
    };
    const html = renderToStaticMarkup(GuestAccessFields({
      person: guest,
      modules: [
        { id: 'scriptorium', label: 'The Remembrall' },
        { id: 'map', label: "Marauder's Map" },
      ],
      pending: false,
      onGrantChange: () => undefined,
      onStandingChange: () => undefined,
    }));

    expect(html).toContain('What this guest can open');
    expect(html).toContain('The Remembrall');
    expect(html).toContain("Marauder&#x27;s Map");
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html).toMatch(/<input(?=[^>]*value="map")(?=[^>]*checked="")[^>]*>/);
    expect(html).toContain('Turn off sign-in');
  });

  test('guest creation, one-time reveal, and family separation stay explicit', () => {
    expect(adminSource).toContain('Guests');
    expect(adminSource).toContain('Add a guest');
    expect(adminSource).toContain("role: 'guest'");
    expect(adminSource).toContain("glyph: '🕯'");
    expect(adminSource).toContain('guestModuleOptions(scopeOptions)');
    expect(adminSource).toContain("person.role !== 'guest'");
    expect(adminSource).toContain("person.role === 'guest'");
    expect(adminSource).toMatch(
      /api\.adminCreatePerson\(\{[\s\S]*personDraft\(adding\)[\s\S]*setSecretFlow\(\{[\s\S]*step: 'revealed'/,
    );
    expect(adminSource).toContain("step: 'revealed'");
    expect(adminSource).toContain("Write it down now. After you close this, {houseWords().house.name} cannot show it again.");
  });

  test('guest types, mutations, Home tolerance, and the admin render gate are wired', () => {
    expect(apiSource).toContain("role: 'admin' | 'member' | 'guest'");
    expect(apiSource).toContain('disabled_at: string | null;');
    expect(apiSource).toContain('grants: string[];');
    expect(apiSource).toContain('/grants`');
    expect(apiSource).toContain('/disable`');
    expect(apiSource).toContain('/enable`');

    // Home tolerance since the 2026-09-26 redesign: every widget is optional to
    // the day plan (a guest's empty payload is proven in home-plan.test.ts), and
    // Home no longer fetches the family's per-person progress at all.
    expect(homeSource).toContain('planDay({ role: me.role, userId: me.id, widgets');
    expect(homeSource).not.toContain('api.progress(');
    expect(appSource).toContain("path === '/admin' && me.role === 'admin'");
    expect(appSource).toContain("path !== '/admin' || !me || me.role === 'admin'");
  });

  test('every whole-shelf action names the person and its blast radius', () => {
    const actions: AdminBulkAction[] = [
      'forget-deck',
      'forget-all',
      'unsuspend-all',
      'clear-leeches',
      'unbury-all',
    ];
    const copy = actions.map((action) => bulkConfirmation(action, 'Nora', 'Family Verses'));

    expect(copy).toHaveLength(5);
    expect(new Set(copy).size).toBe(5);
    expect(copy.every((line) => line.includes('Nora'))).toBe(true);
    expect(copy[0]).toContain('Family Verses');
    expect(copy[0]).toContain('review history stays');
    expect(copy[4]).toContain('every due date stays');
  });

  test('session ages stay readable at the minute, hour and day scales', () => {
    const at = Date.parse('2026-07-27T12:00:00.000Z');
    expect(ageSince('2026-07-27T11:59:40.000Z', at)).toBe('just now');
    expect(ageSince('2026-07-27T11:55:00.000Z', at)).toBe('5 minutes');
    expect(ageSince('2026-07-27T09:00:00.000Z', at)).toBe('3 hours');
    expect(ageSince('2026-07-24T12:00:00.000Z', at)).toBe('3 days');
  });

  test('a new person gets an editable lowercase first-word username suggestion', () => {
    const blank = { name: '', username: '' };
    const suggested = createDraftAfterNameChange(blank, 'Luna Lovegood');
    expect(suggested).toEqual({ name: 'Luna Lovegood', username: 'luna' });

    const tracked = createDraftAfterNameChange(suggested, 'Maya Weasley');
    expect(tracked).toEqual({ name: 'Maya Weasley', username: 'maya' });

    const edited = { ...tracked, username: 'rose.weasley' };
    expect(createDraftAfterNameChange(edited, 'Rosalind Weasley')).toEqual({
      name: 'Rosalind Weasley',
      username: 'rose.weasley',
    });
  });

  test('create and edit expose usernames while every sign-in control is password-only', () => {
    expect(adminSource.length).toBeGreaterThan(1_000);
    expect(apiSource.length).toBeGreaterThan(1_000);
    expect(adminSource).toContain('<Field label="Username">');
    expect(adminSource).toContain("onChange('username', event.currentTarget.value)");
    expect(adminSource).toContain('username: person.username');
    expect(adminSource).toContain('username: form.username');
    expect(adminSource).toContain('createDraftAfterNameChange(current,');
    expect(adminSource).toContain('api.adminUpdatePerson(editingId, personDraft(edit))');

    const sharedDraft = apiSource.match(/export type AdminPersonDraft = \{[\s\S]*?\n\};/)?.[0] ?? '';
    const editDraft = adminSource.match(
      /function personDraft\(form: PersonForm\): AdminPersonDraft \{[\s\S]*?\n\}/,
    )?.[0] ?? '';
    expect(sharedDraft.length).toBeGreaterThan(100);
    expect(editDraft.length).toBeGreaterThan(100);
    expect(sharedDraft).not.toContain('auth_kind');
    expect(editDraft).not.toContain('auth_kind');
    expect(apiSource).toContain(
      "adminCreatePerson: (person: AdminPersonDraft & { auth_kind: 'password'; secret: string })",
    );
    expect(adminSource).toMatch(
      /api\.adminCreatePerson\(\{\s*\.\.\.personDraft\(adding\),\s*auth_kind: 'password',\s*secret: adding\.secret,\s*\}\)/,
    );

    expect(adminSource.match(/minLength=\{8\}/g)).toHaveLength(2);
    expect(adminSource.match(/\.secret\.length < 8/g)).toHaveLength(2);
    expect(adminSource.match(/at least 8 characters/g)?.length).toBeGreaterThanOrEqual(4);
    expect(adminSource).toContain('<Field label="First password · at least 8 characters" wide>');
    expect(adminSource).toContain('<span>New password · at least 8 characters</span>');

    expect(adminSource).not.toContain('Signs in with');
    expect(adminSource).not.toContain('auth_kind ===');
    expect(adminSource).not.toContain('<option value="pin">');
    expect(adminSource).not.toContain('secret number');
    expect(adminSource).not.toContain('PIN');
  });

  test('stale cross-person responses and one-time reveals are structurally guarded', () => {
    expect(adminSource.length).toBeGreaterThan(1_000);
    expect(adminSource).toContain('editGeneration.current === requestGeneration');
    expect(adminSource).toContain('selectedRef.current !== user');
    expect(adminSource).toContain("secretFlow?.step === 'revealed'");
    expect(adminSource).toContain('if (revealed)');
    expect(adminSource).not.toContain('scriptorium');
  });

  test("the Remembrall refreshes the selected person's ladder after its grown-up gate changes", () => {
    expect(adminSource).toContain('api.ladder(selected)');
    expect(adminSource).toContain('selectedRef.current !== user');
    expect(adminSource).toContain('patch.gate_days === undefined');
    expect(adminSource).toContain('api.ladder(user)');
    expect(adminSource).toMatch(
      /const next = await api\.setPrefs\(patch, user\);[\s\S]*api\.ladder\(user\)[\s\S]*selectedRef\.current !== user[\s\S]*setLadder\(ladderResult\.ladder\)/,
    );
  });

  test("the selected person's dials and ladder load independently", () => {
    const selectionEffect = adminSource.match(
      /useEffect\(\(\) => \{\n    if \(!selected\)[\s\S]*?\n  \}, \[selected\]\);/,
    )?.[0] ?? '';
    expect(selectionEffect.length).toBeGreaterThan(400);
    expect(selectionEffect).not.toContain('Promise.all');
    expect(selectionEffect).toMatch(
      /api\.prefs\(user\)[\s\S]*selectedRef\.current !== user[\s\S]*setPrefs\(next\)/,
    );
    expect(selectionEffect).toMatch(
      /api\.ladder\(selected\)[\s\S]*selectedRef\.current !== user[\s\S]*setLadder\(result\.ladder\)/,
    );
    expect(selectionEffect.match(/\.catch\(/g)).toHaveLength(2);
    expect(selectionEffect.match(/selectedRef\.current !== user/g)).toHaveLength(4);
  });

  test('a gate refresh failure cannot suppress the saved dials', () => {
    const changePrefs = adminSource.match(
      /async function changePrefs[\s\S]*?(?=\n  async function runBulk)/,
    )?.[0] ?? '';
    expect(changePrefs.length).toBeGreaterThan(600);
    expect(changePrefs.indexOf('setPrefs(next)')).toBeGreaterThan(-1);
    expect(changePrefs.indexOf('api.ladder(user)')).toBeGreaterThan(
      changePrefs.indexOf('setPrefs(next)'),
    );
    const refreshStart = changePrefs.indexOf('api.ladder(user)');
    const refresh = changePrefs.slice(
      refreshStart,
      changePrefs.indexOf('\n    } catch (error) {', refreshStart),
    );
    expect(refresh).toContain('selectedRef.current !== user');
    expect(refresh).not.toContain('setNotice(message(error))');
  });

  test("the Remembrall pairs tricky-card policy before the gate, then hands a grown-up the new-verses dial", () => {
    const leechDial = adminSource.indexOf('Mark a card as tricky after');
    const gateDial = adminSource.indexOf('Show a card’s next level after');
    expect(leechDial).toBeGreaterThan(-1);
    expect(gateDial).toBeGreaterThan(leechDial);
    expect(adminSource).toContain("value={plural(prefs.gate_days, 'day')}");
    expect(adminSource).toContain('Mark a card as tricky after');
    // Successor to the retired `ladderBlockerDiagnosis(...)` assertion: since
    // tracked issue there are no blockers to diagnose, and what now sits beside the
    // gate is the grown-up's new-verses dial. Same strength — the label, its
    // placement after the gate, the exact patch it sends, and its range.
    const versesDial = adminSource.indexOf('New verses a day');
    expect(versesDial).toBeGreaterThan(gateDial);
    expect(adminSource).toContain('value={String(prefs.new_verses_per_day)}');
    expect(adminSource).toContain(
      'changePrefs({ new_verses_per_day: Number(event.currentTarget.value) })',
    );
    const versesInput = adminSource.slice(versesDial, versesDial + 600);
    expect(versesInput).toContain('min={0}');
    expect(versesInput).toContain('max={20}');
    expect(adminSource).not.toContain('ladderBlockerDiagnosis');
    expect(adminSource).not.toContain('kd-ladder-blockers');
    expect(cssSource).not.toContain('kd-ladder-blockers');
    expect(apiSource).toContain('gate_days: number');
    expect(apiSource).toContain('new_verses_per_day: number');
    expect(apiSource).toContain("'/api/m/scriptorium/ladder'");
    expect(statsSource).not.toContain('gate_days');

    const dialCss = cssSource.match(/\.kd-dial-pair[\s\S]*?(?=\.kd-ladder-list)/)?.[0] ?? '';
    expect(dialCss).toMatch(
      /\.kd-dial-pair \{[\s\S]*border-top: 1px dotted var\(--line-soft\);/,
    );
    expect(dialCss).toMatch(
      /\.kd-dial-pair > \.kd-dial \{ border-top: 0; \}/,
    );
    expect(dialCss).toMatch(
      /\.kd-dial-pair > \.kd-dial \+ \.kd-dial \{ border-top: 1px dotted var\(--line-soft\); \}/,
    );
    expect(dialCss).not.toContain('border-left');
    expect(cssSource).toMatch(
      /@media \(min-width: 900px\)[\s\S]*\.kd-dial-pair > \.kd-dial \+ \.kd-dial \{[\s\S]*border-top: 0;[\s\S]*border-left: 1px dotted var\(--line-soft\);/,
    );
  });

  // Successor to 'unstarted ladder cards are distinct from cards that have
  // begun growing': the desk lists RUNGS now, not cards, and the three states a
  // rung can be in are behind her, under her, and ahead of her. Same strength —
  // exhaustive over the status values, pinned to the CSS, and rendered.
  test('a climbed rung, the rung she is on, and a rung ahead are three distinct rows', () => {
    expect(ladderRungPresentation({ status: 'done' })).toEqual({
      className: 'kd-ladder-rung-done',
      status: 'done',
    });
    expect(ladderRungPresentation({ status: 'current' })).toEqual({
      className: 'kd-ladder-rung-current',
      status: 'working on this',
    });
    expect(ladderRungPresentation({ status: 'ahead' })).toEqual({
      className: 'kd-ladder-rung-ahead',
      status: 'not yet',
    });
    expect(adminSource).toContain('ladderRungPresentation(rung)');
    expect(cssSource).toMatch(
      /\.kd-ladder-rung-ahead \{[\s\S]*border-left: 2px dotted var\(--line-soft\);/,
    );
    expect(cssSource).toMatch(
      /\.kd-ladder-rung-done \{[\s\S]*border-left: 2px solid var\(--line\);/,
    );
    // The current rung is the strongest ink on the card, NOT --accent: the
    // Keeper's ladder block is contrast-guarded against accent and --ink-3.
    expect(cssSource).toMatch(
      /\.kd-ladder-rung-current \{[\s\S]*border-left: 4px solid var\(--ink\);/,
    );

    const base: LadderRung = {
      index: 2,
      template: 'cloze:2',
      label: 'Psalm 46:10 blank #2',
      fraction: 0.2,
      status: 'ahead',
    };
    const ahead = renderToStaticMarkup(LadderRungRow({ rung: base }));
    const done = renderToStaticMarkup(
      LadderRungRow({ rung: { ...base, status: 'done' } }),
    );
    const current = renderToStaticMarkup(
      LadderRungRow({ rung: { ...base, status: 'current' } }),
    );
    expect(ahead).toContain('class="kd-ladder-rung-ahead"');
    expect(ahead).toContain('not yet');
    expect(ahead).not.toContain('done');
    expect(done).toContain('class="kd-ladder-rung-done"');
    expect(done).toContain('· done');
    expect(current).toContain('class="kd-ladder-rung-current"');
    expect(current).toContain('working on this');
    // The rung's own index IS its level — no separate card level any more.
    for (const html of [ahead, done, current]) {
      expect(html).toContain('Level 2');
      expect(html).toContain('Psalm 46:10 blank #2');
    }
  });

  test('changing shelf membership refreshes the passage ladder markers', () => {
    const toggle = shelfSource.match(
      /async function toggle\(deck: Deck, at\?: TapPoint\)[\s\S]*?(?=\n  const studying)/,
    )?.[0] ?? '';
    expect(toggle.length).toBeGreaterThan(250);
    expect(toggle).toMatch(
      /finally \{[\s\S]*void load\(\);[\s\S]*void loadStudy\(\);[\s\S]*void loadLadder\(\);/,
    );
  });

  test('the Keeper names an empty ladder and keeps every new cream-card status readable', () => {
    expect(adminSource).toContain('No verse passages to learn yet.');

    const ladderCss = cssSource.match(/\.kd-ladder-list[\s\S]*?(?=\.kd-bulk-grid)/)?.[0] ?? '';
    const shelfCss = cssSource.match(/\.rm-growing-passages[\s\S]*?(?=\.field\.area)/)?.[0] ?? '';
    expect(ladderCss.length).toBeGreaterThan(500);
    expect(shelfCss.length).toBeGreaterThan(100);
    expect(ladderCss).not.toMatch(/var\(--(?:accent|ink-3)\)/);
    expect(shelfCss).not.toMatch(/var\(--(?:accent|ink-3)\)/);
    expect(ladderCss).toMatch(/\.kd-ladder-passage header p \{[\s\S]*font-size: 12px;/);
    expect(ladderCss).toMatch(/\.kd-ladder-rungs small \{[\s\S]*font-size: 12px;/);
    expect(ladderCss).toMatch(/\.kd-ladder-empty \{[\s\S]*font-size: 12px;/);
    expect(shelfCss).toMatch(/\.rm-growing-passages \.label \{[\s\S]*font-size: 12px;/);
  });

  test('the route has both the admin render gate and the member redirect', () => {
    expect(appSource.length).toBeGreaterThan(1_000);
    expect(appSource).toContain("path === '/admin' && me.role === 'admin'");
    expect(appSource).toContain("path !== '/admin' || !me || me.role === 'admin'");
  });
});
