/**
 * People linking in the Faces section (plan 2026-12-21-people-linking, Task 3; approved mockup
 * var/mockup-people-linking.html, copy in .superpowers/sdd/2026-12-21-people-linking/approved-copy.md):
 * each card's "In Immich" block, the Link picker, the move confirm, the "Not linked yet" count and the
 * portrait chooser's server labels. Mounted in the hook harness against a stubbed `facesApi`. Every
 * name and id is made up.
 */
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiError } from '../client/src/api.ts';
import { Chooser, FacesSection, ImmichLinks } from '../client/src/screens/wall-settings/FacesSection.tsx';
import { LinkPicker } from '../client/src/screens/wall-settings/LinkPicker.tsx';
import { facesApi, type FacesPage } from '../client/src/screens/wall-settings/faces-api.ts';
import { element, mounted } from './fixtures/prayer-session-harness.ts';
import { installTinyDom } from './fixtures/tiny-dom.ts';

const ID = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const face = (server: string, n: number) => `/api/m/pensieve/s/${server}/person/${ID(n)}/face`;

/** Two servers, Upstairs and Downstairs: Hal holds two people (one on each), Cora holds one, Wren nobody. */
const MULTI: FacesPage = {
  library_connected: true,
  people: [
    { id: 'u-hal', name: 'Hal', names: ['Hal'], first_name_only: true, photo: ID(1), server: 'up', face: face('up', 1), links: [
      { server: 'up', serverName: 'Upstairs', personId: ID(1), immichName: 'Hal Reed', face: face('up', 1) },
      { server: 'down', serverName: 'Downstairs', personId: ID(2), immichName: 'Hal', face: face('down', 2) },
    ] },
    { id: 'u-cora', name: 'Cora', names: ['Cora'], first_name_only: true, photo: null, server: null, face: null, links: [
      { server: 'up', serverName: 'Upstairs', personId: ID(3), immichName: 'Cora Reed', face: face('up', 3) },
      // A stale link: its person is not listed now, so no face; the letter stands in.
      { server: 'gone', serverName: 'Attic', personId: ID(9), immichName: 'Cora Old', face: null },
    ] },
    { id: 'u-wren', name: 'Wren', names: ['Wren'], first_name_only: true, photo: null, server: null, face: null, links: [] },
  ],
  library: [
    { id: ID(1), server: 'up', serverName: 'Upstairs', name: 'Hal', immichName: 'Hal Reed', face: face('up', 1), linkedTo: { userId: 'u-hal', name: 'Hal' } },
    { id: ID(3), server: 'up', serverName: 'Upstairs', name: 'Cora', immichName: 'Cora Reed', face: face('up', 3), linkedTo: { userId: 'u-cora', name: 'Cora' } },
    { id: ID(4), server: 'up', serverName: 'Upstairs', name: 'June', immichName: 'June', face: face('up', 4), linkedTo: null },
    { id: ID(2), server: 'down', serverName: 'Downstairs', name: 'Hal', immichName: 'Hal', face: face('down', 2), linkedTo: { userId: 'u-hal', name: 'Hal' } },
    { id: ID(5), server: 'down', serverName: 'Downstairs', name: 'Theo', immichName: 'Theo', face: face('down', 5), linkedTo: null },
  ],
  multiServer: true,
  unlinkedCount: 2,
};

/** One server: the same family, no labels anywhere. */
const ONE: FacesPage = {
  library_connected: true,
  people: [
    { ...MULTI.people[0]!, links: [{ server: 'primary', serverName: 'Immich', personId: ID(1), immichName: 'Hal Reed', face: face('primary', 1) }], server: 'primary' },
    { ...MULTI.people[1]!, links: [] },
  ],
  library: [
    { id: ID(1), server: 'primary', serverName: 'Immich', name: 'Hal', immichName: 'Hal Reed', face: face('primary', 1), linkedTo: { userId: 'u-hal', name: 'Hal' } },
    { id: ID(4), server: 'primary', serverName: 'Immich', name: 'June', immichName: 'June', face: face('primary', 4), linkedTo: null },
  ],
  multiServer: false,
  unlinkedCount: 1,
};

function harness(start: FacesPage) {
  const sent: string[] = [];
  const real = { ...facesApi };
  let page = start;
  facesApi.page = async () => { sent.push('page'); return page; };
  facesApi.choose = async (userId, chosen) => { sent.push(`choose ${userId} ${chosen ? `${chosen.server}/${chosen.personId}` : null}`); return page; };
  facesApi.link = async (userId, chosen, move) => {
    sent.push(`link ${userId} ${chosen.server}/${chosen.personId}${move ? ' move' : ''}`);
    page = {
      ...page,
      library: page.library.map((f) => f.server === chosen.server && f.id === chosen.personId ? { ...f, linkedTo: { userId, name: page.people.find((p) => p.id === userId)!.name } } : f),
      people: page.people.map((p) => {
        const others = p.links.filter((l) => !(l.server === chosen.server && l.personId === chosen.personId));
        if (p.id !== userId) return { ...p, links: others };
        const f = page.library.find((x) => x.server === chosen.server && x.id === chosen.personId)!;
        return { ...p, links: [...others, { server: f.server, serverName: f.serverName, personId: f.id, immichName: f.immichName, face: f.face }] };
      }),
    };
    return page;
  };
  facesApi.unlink = async (userId, server, personId) => {
    sent.push(`unlink ${userId} ${server}/${personId}`);
    page = { ...page, people: page.people.map((p) => p.id === userId ? { ...p, links: p.links.filter((l) => !(l.server === server && l.personId === personId)) } : p) };
    return page;
  };
  const ui = mounted(() => FacesSection({ me: { id: 'u-hal', role: 'admin' } as never, go: () => {} }));
  return { sent, ui, restore: () => Object.assign(facesApi, real) };
}

const card = (tree: unknown, id: string) => element(tree, (c) => c.props?.['data-face-person'] === id)!;
const block = (tree: unknown, id: string) => element(card(tree, id), (c) => c.type === ImmichLinks)!;
const picker = (tree: unknown) => element(tree, (c) => c.type === LinkPicker);
const html = (node: unknown) => renderToStaticMarkup(node as never);

describe('the In Immich block on each card', () => {
  test('each card lists its links with a remove button, and server labels only in a multi-server house', async () => {
    const h = harness(MULTI);
    try {
      h.ui.render();
      await h.ui.flush();
      const tree = h.ui.render();
      const hal = html(card(tree, 'u-hal'));
      expect(hal).toContain('<p class="wsf-immich-label">In Immich</p>');
      expect(hal).toMatch(/<li class="wsf-link">.*<span class="wsf-linkwho"><b>Hal Reed<\/b><span>Upstairs<\/span><\/span><button type="button" class="wsf-unlink" aria-label="Unlink Hal Reed on Upstairs from Hal"/s);
      expect(hal).toContain('aria-label="Unlink Hal on Downstairs from Hal"');
      expect(hal).toMatch(/<button type="button" class="wsf-btn wsf-linkbtn">Link<\/button>/);
      // A stale link: the same row, the letter in place of a face, still removable.
      const cora = html(card(tree, 'u-cora'));
      expect(cora).toMatch(/<li class="wsf-link"><span class="wsf-ring"><b aria-hidden="true">C<\/b><\/span><span class="wsf-linkwho"><b>Cora Old<\/b><span>Attic<\/span>/);
      expect(cora).toContain('aria-label="Unlink Cora Old on Attic from Cora"');
      // Nobody linked yet.
      expect(html(card(tree, 'u-wren'))).toContain('<p class="wsf-immich-none">Nobody is linked to Wren yet.</p>');
    } finally {
      h.restore();
      h.ui.close();
    }
  });

  test('remove unlinks without a confirm, and the card redraws from the answer', async () => {
    const h = harness(MULTI);
    try {
      h.ui.render();
      await h.ui.flush();
      const stale = MULTI.people[1]!.links[1]!;
      block(h.ui.render(), 'u-cora').props.onUnlink(stale);
      await Bun.sleep(0);
      expect(h.sent).toEqual(['page', `unlink u-cora gone/${ID(9)}`]);
      const cora = html(card(h.ui.render(), 'u-cora'));
      expect(cora).not.toContain('Cora Old');
      expect(cora).not.toContain('Move to');
    } finally {
      h.restore();
      h.ui.close();
    }
  });

  test('a refused unlink says why on that card', async () => {
    const h = harness(MULTI);
    try {
      h.ui.render();
      await h.ui.flush();
      facesApi.unlink = async () => { throw new ApiError(404, 'no such link'); };
      block(h.ui.render(), 'u-hal').props.onUnlink(MULTI.people[0]!.links[0]!);
      await Bun.sleep(0);
      expect(html(card(h.ui.render(), 'u-hal'))).toContain('role="alert">no such link</p>');
      expect(html(card(h.ui.render(), 'u-cora'))).not.toContain('role="alert"');
    } finally {
      h.restore();
      h.ui.close();
    }
  });

  test('the Not linked yet count shows when unlinkedCount > 0', async () => {
    for (const [count, line] of [[2, 'Not linked yet: 2 people in Immich.'], [1, 'Not linked yet: 1 person in Immich.'], [0, null]] as const) {
      const h = harness({ ...MULTI, unlinkedCount: count });
      try {
        h.ui.render();
        await h.ui.flush();
        const page = html(h.ui.render());
        if (line) expect(page).toContain(`</div><p class="wsf-foot wsf-unlinked">${line}</p></section>`);
        else expect(page).not.toContain('Not linked yet');
      } finally {
        h.restore();
        h.ui.close();
      }
    }
  });
});

describe('the Link picker', () => {
  test('Link opens a picker grouped by server that leaves out this member\'s own faces', async () => {
    const h = harness(MULTI);
    try {
      h.ui.render();
      await h.ui.flush();
      block(h.ui.render(), 'u-hal').props.onLink();
      const open = picker(h.ui.render())!;
      expect(open.props.person.id).toBe('u-hal');
      const out = html(open);
      expect(out).toContain('<h1>Link to Hal</h1><p>from Immich</p>');
      expect(out).toContain('aria-label="Back to Faces"');
      expect(out).toMatch(/<p class="wsf-label">Upstairs<\/p>.*Cora Reed.*June.*<p class="wsf-label">Downstairs<\/p>.*Theo/s);
      expect(out).not.toContain('Hal Reed');
      expect(out).not.toMatch(/<b>Hal<\/b>/);
      open.props.onBack();
      expect(picker(h.ui.render())).toBeNull();
    } finally {
      h.restore();
      h.ui.close();
    }
  });

  test('a free face links in one tap and the page redraws from the answer', async () => {
    const h = harness(MULTI);
    try {
      h.ui.render();
      await h.ui.flush();
      block(h.ui.render(), 'u-wren').props.onLink();
      const june = MULTI.library.find((f) => f.immichName === 'June')!;
      picker(h.ui.render())!.props.onPick(june);
      await Bun.sleep(0);
      expect(h.sent).toEqual(['page', `link u-wren up/${ID(4)}`]);
      // Still in the picker, June now Wren's own, so no longer offered.
      expect(html(picker(h.ui.render()))).not.toContain('June');
      picker(h.ui.render())!.props.onBack();
      expect(html(card(h.ui.render(), 'u-wren'))).toContain('<b>June</b><span>Upstairs</span>');
    } finally {
      h.restore();
      h.ui.close();
    }
  });

  test('a face linked to someone else says so, and tapping it asks before moving', async () => {
    const h = harness(MULTI);
    try {
      h.ui.render();
      await h.ui.flush();
      block(h.ui.render(), 'u-wren').props.onLink();
      const first = html(picker(h.ui.render()));
      expect(first).toContain('<b>Cora Reed</b><span class="wsf-linked">Linked to Cora</span>');
      const coraReed = MULTI.library.find((f) => f.immichName === 'Cora Reed')!;
      // Cancel: no call.
      picker(h.ui.render())!.props.onPick(coraReed);
      await Bun.sleep(0);
      expect(h.sent).toEqual(['page']);
      const asking = html(picker(h.ui.render()));
      expect(asking).toContain('role="alertdialog"');
      expect(asking).toContain('<span>Cora Reed · Upstairs</span>');
      expect(asking).toContain('>Move to Wren?</h2>');
      expect(asking).toContain('<p>They are linked to Cora now. Cora will lose this link.</p>');
      expect(asking).toContain('<button type="button" class="wsf-btn wsf-wide wsf-go">Move to Wren</button>');
      expect(asking).toContain('<button type="button" class="wsf-btn wsf-wide">Keep with Cora</button>');
      picker(h.ui.render())!.props.onKeep();
      await Bun.sleep(0);
      expect(h.sent).toEqual(['page']);
      expect(html(picker(h.ui.render()))).not.toContain('alertdialog');
      // Confirm: a move.
      picker(h.ui.render())!.props.onPick(coraReed);
      picker(h.ui.render())!.props.onMove();
      await Bun.sleep(0);
      expect(h.sent).toEqual(['page', `link u-wren up/${ID(3)} move`]);
      expect(html(picker(h.ui.render()))).not.toContain('alertdialog');
    } finally {
      h.restore();
      h.ui.close();
    }
  });

  test('a 409 from a parent who linked first shows the server\'s words, re-reads the page, and the next tap opens the confirm', async () => {
    const h = harness(MULTI);
    try {
      h.ui.render();
      await h.ui.flush();
      const june = MULTI.library.find((f) => f.immichName === 'June')!;
      // Another parent linked June to Cora a moment ago: the server knows, this page does not.
      const fresh: FacesPage = { ...MULTI, library: MULTI.library.map((f) => f.id === june.id ? { ...f, linkedTo: { userId: 'u-cora', name: 'Cora' } } : f) };
      const sent: string[] = [];
      facesApi.link = async (_u, _f, move) => { sent.push(`link${move ? ' move' : ''}`); throw new ApiError(409, 'Linked to Cora.', 'linked'); };
      facesApi.page = async () => { sent.push('page'); return fresh; };
      block(h.ui.render(), 'u-wren').props.onLink();
      picker(h.ui.render())!.props.onPick(june);
      await Bun.sleep(0);
      await Bun.sleep(0);
      expect(sent).toEqual(['link', 'page']);
      const after = html(picker(h.ui.render()));
      expect(after).toContain('role="alert">Linked to Cora.</p>');
      expect(after).toContain('<b>June</b><span class="wsf-linked">Linked to Cora</span>');
      // The next tap asks before moving, and never sends a plain link again.
      const freshJune = picker(h.ui.render())!.props.page.library.find((f: { id: string }) => f.id === june.id);
      picker(h.ui.render())!.props.onPick(freshJune);
      await Bun.sleep(0);
      expect(sent).toEqual(['link', 'page']);
      expect(html(picker(h.ui.render()))).toContain('>Move to Wren?</h2>');
    } finally {
      h.restore();
      h.ui.close();
    }
  });

  test('a refused unlink re-reads the page too, keeping the refusal on the card', async () => {
    const h = harness(MULTI);
    try {
      h.ui.render();
      await h.ui.flush();
      const fresh: FacesPage = { ...MULTI, people: MULTI.people.map((p) => p.id === 'u-hal' ? { ...p, links: p.links.slice(1) } : p) };
      facesApi.unlink = async () => { throw new ApiError(404, 'no such link'); };
      facesApi.page = async () => fresh;
      block(h.ui.render(), 'u-hal').props.onUnlink(MULTI.people[0]!.links[0]!);
      await Bun.sleep(0);
      await Bun.sleep(0);
      const hal = html(card(h.ui.render(), 'u-hal'));
      expect(hal).toContain('role="alert">no such link</p>');
      expect(hal).not.toContain('Hal Reed');
    } finally {
      h.restore();
      h.ui.close();
    }
  });

  test('a re-read page without the member whose picker is open closes the picker', async () => {
    const h = harness(MULTI);
    try {
      h.ui.render();
      await h.ui.flush();
      const without: FacesPage = { ...MULTI, people: MULTI.people.filter((p) => p.id !== 'u-wren') };
      facesApi.link = async () => { throw new ApiError(404, 'no such person'); };
      facesApi.page = async () => without;
      block(h.ui.render(), 'u-wren').props.onLink();
      picker(h.ui.render())!.props.onPick(MULTI.library.find((f) => f.immichName === 'June')!);
      await Bun.sleep(0);
      await Bun.sleep(0);
      h.ui.render();
      await h.ui.flush();
      expect(picker(h.ui.render())).toBeNull();
      // Wren coming back later does not reopen a stale picker.
      facesApi.page = async () => MULTI;
      facesApi.names = async () => MULTI;
      await element(h.ui.render(), (c) => c.props?.person?.id === 'u-hal' && typeof c.props?.onSave === 'function')!.props.onSave('Hal');
      expect(picker(h.ui.render())).toBeNull();
    } finally {
      h.restore();
      h.ui.close();
    }
  });

  test('the move confirm is a modal dialog: it opens modal, focuses "Keep with", Escape keeps, focus goes back to the face', async () => {
    const dom = installTinyDom();
    const calls: string[] = [];
    const proto = Object.getPrototypeOf(dom.container) as Record<string, unknown>;
    const realFocus = proto.focus;
    proto.focus = function (this: { textContent: string }) { calls.push(`focus ${this.textContent}`); };
    // The tiny DOM has no <dialog>: these stand in for the browser's, so the test sees the order of calls.
    proto.showModal = function (this: { localName: string; open?: boolean }) { calls.push(`showModal ${this.localName}`); this.open = true; };
    proto.close = function (this: { open?: boolean }) { calls.push('close'); this.open = false; };
    try {
      const { createRoot } = await import('react-dom/client');
      const { act } = await import('react');
      const root = createRoot(dom.container as unknown as HTMLElement);
      const kept: string[] = [];
      const coraReed = MULTI.library.find((f) => f.immichName === 'Cora Reed')!;
      const props = { person: MULTI.people[2]!, page: MULTI, busy: false, problem: null, onPick: () => {}, onMove: () => {}, onKeep: () => { kept.push('keep'); }, onBack: () => {} };
      await act(async () => { root.render(createElement(LinkPicker, { ...props, moving: coraReed })); });
      // Modal first (the browser then makes the picker behind it inert), then the safe answer takes focus.
      expect(calls).toEqual(['showModal dialog', 'focus Keep with Cora']);
      const box = dom.container.querySelector('dialog.wsf-scrim')!;
      const handlers = Object.entries(box as object).find(([key]) => key.startsWith('__reactProps$'))![1] as { onCancel: (e: unknown) => void };
      let prevented = false;
      // Escape is the dialog's cancel: it means Keep, and React (not the browser) closes the dialog.
      await act(async () => { handlers.onCancel({ preventDefault: () => { prevented = true; } }); });
      expect(kept).toEqual(['keep']);
      expect(prevented).toBe(true);
      calls.length = 0;
      await act(async () => { root.render(createElement(LinkPicker, { ...props, moving: null })); });
      // Closed, and focus is back on the face that opened it.
      expect(calls).toEqual(['close', 'focus Cora ReedLinked to Cora']);
      await act(async () => { root.unmount(); });
    } finally {
      proto.focus = realFocus;
      delete proto.showModal;
      delete proto.close;
      dom.restore();
    }
  });

  test('nothing left, nothing named, nothing connected', () => {
    const wren = MULTI.people[2]!;
    const props = { person: wren, busy: false, problem: null, moving: null, onPick: () => {}, onMove: () => {}, onKeep: () => {}, onBack: () => {} };
    const allMine = { ...MULTI, library: MULTI.library.map((f) => ({ ...f, linkedTo: { userId: 'u-wren', name: 'Wren' } })) };
    expect(html(LinkPicker({ ...props, page: allMine }))).toContain('<p class="wsf-note">Nobody left to link. Name more people in Immich and they show up here.</p>');
    expect(html(LinkPicker({ ...props, page: { ...MULTI, library: [] } }))).toContain('The photo library knows no faces by name yet.');
    expect(html(LinkPicker({ ...props, page: { ...MULTI, library: [], library_connected: false } }))).toContain('The photo library is not connected, so it has no faces to choose from.');
  });
});

describe('server labels', () => {
  test('the portrait chooser labels faces with their server in a multi-server house', () => {
    const props = { person: MULTI.people[1]!, busy: false, problem: null, onPick: () => {}, onBack: () => {} };
    const out = html(Chooser({ ...props, page: MULTI }));
    expect(out).toMatch(/<b>June<\/b><span class="wsf-server">Upstairs<\/span>/);
    expect(out).toMatch(/<b>Theo<\/b><span class="wsf-server">Downstairs<\/span>/);
    expect(html(Chooser({ ...props, page: ONE }))).not.toContain('wsf-server');
  });

  test('a one-server house renders no server labels anywhere', async () => {
    const h = harness(ONE);
    try {
      h.ui.render();
      await h.ui.flush();
      const cards = html(h.ui.render());
      expect(cards).toContain('<span class="wsf-linkwho"><b>Hal Reed</b></span>');
      expect(cards).toContain('aria-label="Unlink Hal Reed from Hal"');
      expect(cards).not.toContain('Immich</span>');
      block(h.ui.render(), 'u-cora').props.onLink();
      const open = html(picker(h.ui.render()));
      expect(open).not.toContain('wsf-label');
      expect(open).toContain('Linked to Hal');
      picker(h.ui.render())!.props.onPick(ONE.library[0]!);
      const asking = html(picker(h.ui.render()));
      expect(asking).toContain('<span>Hal Reed</span>');
      expect(asking).not.toContain(' · ');
      picker(h.ui.render())!.props.onBack();
      element(card(h.ui.render(), 'u-cora'), (c) => c.props?.className === 'wsf-row')!.props.onClick();
      expect(html(element(h.ui.render(), (c) => c.type === Chooser))).not.toContain('wsf-server');
    } finally {
      h.restore();
      h.ui.close();
    }
  });
});

describe('the calls', () => {
  test('link and unlink send the routes Task 2 serves', async () => {
    const real = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      seen.push(`${init.method} ${url} ${init.body ?? ''}`);
      return new Response(JSON.stringify(ONE), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    try {
      await facesApi.link('u-cora', { server: 'up', personId: ID(4) });
      await facesApi.link('u-cora', { server: 'up', personId: ID(4) }, true);
      await facesApi.unlink('u-cora', 'up', ID(4));
    } finally {
      globalThis.fetch = real;
    }
    expect(seen).toEqual([
      `PUT /api/m/pensieve/faces/u-cora/links {"server":"up","personId":"${ID(4)}"}`,
      `PUT /api/m/pensieve/faces/u-cora/links {"server":"up","personId":"${ID(4)}","move":true}`,
      `DELETE /api/m/pensieve/faces/u-cora/links/up/${ID(4)} `,
    ]);
  });
});

describe('the approved copy', () => {
  test('every copy string matches the approved mockup', async () => {
    const mockup = await Bun.file(new URL('../var/mockup-people-linking.html', import.meta.url)).text().catch(() => null);
    const strings = [
      'In Immich', 'Link', 'Nobody is linked to Wren yet.', 'Link to Wren', 'from Immich', 'Back to Faces', 'Linked to Cora',
      'Nobody left to link. Name more people in Immich and they show up here.', 'Move to Wren?',
      'They are linked to Cora now. Cora will lose this link.', 'Keep with Cora', 'Not linked yet: 2 people in Immich.',
    ];
    const h = harness(MULTI);
    try {
      h.ui.render();
      await h.ui.flush();
      const cards = html(h.ui.render());
      block(h.ui.render(), 'u-wren').props.onLink();
      picker(h.ui.render())!.props.onPick(MULTI.library.find((f) => f.immichName === 'Cora Reed')!);
      const asking = html(picker(h.ui.render()));
      const empty = html(LinkPicker({ person: MULTI.people[2]!, page: { ...MULTI, library: MULTI.library.map((f) => ({ ...f, linkedTo: { userId: 'u-wren', name: 'Wren' } })) }, busy: false, problem: null, moving: null, onPick: () => {}, onMove: () => {}, onKeep: () => {}, onBack: () => {} }));
      const all = cards + asking + empty;
      for (const s of strings) expect(all).toContain(s);
      // The mockup's own sentences, with its names, are the same sentences.
      if (mockup) {
        for (const s of ['In Immich', 'from Immich', 'Back to Faces', 'Linked to Nora', 'Nobody is linked to Leo yet.', 'Nobody left to link. Name more people in Immich and they show up here.', 'Move to Maya?', 'They are linked to Nora now. Nora will lose this link.', 'Keep with Nora', 'Not linked yet: 6 people in Immich.', 'Unlink Maya Reed on Upstairs from Maya', 'Unlink Alex Reed from Alex']) {
          expect(mockup).toContain(s);
        }
      }
    } finally {
      h.restore();
      h.ui.close();
    }
  });
});
