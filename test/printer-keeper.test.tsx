// The Keeper's Desk "Daily printout" tab (client/src/screens/PrinterKeeper.tsx): the section toggles never leave a
// slip with nothing on it, an empty helper field clears the helper, each row says where its time comes from, and the
// row draws a real switch and a time field that rests while the person is off.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AdminPrinterPerson } from '../client/src/api.ts';
import { adminViewFromHash } from '../client/src/screens/Admin.tsx';
import { helperPatch, personSummary, PrinterRowView, toggleSection, type PrinterRowViewProps } from '../client/src/screens/PrinterKeeper.tsx';

const person = (over: Partial<AdminPrinterPerson> = {}): AdminPrinterPerson => ({
  user_id: 'user_maya', name: 'Maya', glyph: '🦊', enabled: true, fallback_time: '07:00', ha_entity: null,
  sections: ['weather', 'calendar', 'tasks'], effective: { time: '07:00', from: 'fallback' }, saved: true, ...over,
});

const row = (p: AdminPrinterPerson) => renderToStaticMarkup(createElement(PrinterRowView, {
  person: p, open: false, busy: false, problem: null, preview: null, writing: false, summaries: true, testNote: null, onSummary: () => {}, onConnections: () => {},
  onPatch: () => {}, onToggleOpen: () => {}, onTest: () => {},
}));

describe('what prints', () => {
  test('the last section cannot be turned off', () => {
    expect(toggleSection(['tasks'], 'tasks')).toEqual(['tasks']);
  });
  test('a section turns off, and one turned on takes its place in the slip\'s order', () => {
    expect(toggleSection(['weather', 'tasks'], 'weather')).toEqual(['tasks']);
    expect(toggleSection(['tasks'], 'weather')).toEqual(['weather', 'tasks']);
    expect(toggleSection(['weather', 'tasks'], 'calendar')).toEqual(['weather', 'calendar', 'tasks']);
  });
});

describe('the summary', () => {
  const open = (over: Partial<PrinterRowViewProps> = {}) => renderToStaticMarkup(createElement(PrinterRowView, {
    person: person({ sections: ['summary', 'tasks'] }), open: true, busy: false, problem: null, preview: { text: 'slip', summary: 'ready' }, writing: false, summaries: true,
    testNote: null, onPatch: () => {}, onToggleOpen: () => {}, onTest: () => {}, onSummary: () => {}, onConnections: () => {}, ...over,
  }));
  test('turns on ahead of the lists, and never leaves a slip with only itself', () => {
    expect(toggleSection(['weather', 'tasks'], 'summary')).toEqual(['summary', 'weather', 'tasks']);
    expect(toggleSection(['summary', 'tasks'], 'tasks')).toEqual(['summary', 'tasks']);
    expect(toggleSection(['summary', 'tasks'], 'summary')).toEqual(['tasks']);
    expect(personSummary(person({ sections: ['summary', 'weather'] })).text).toBe('Summary \u00b7 weather');
  });
  test('says when the AI helper is not on for it, when it is being written, and when it could not be', () => {
    for (const words of ['needs the AI helper', 'Writing the summary', 'could not write']) expect(open()).not.toContain(words);
    expect(open({ summaries: false })).toContain('The summary needs the AI helper.');
    expect(open({ summaries: false, person: person() })).not.toContain('needs the AI helper');
    expect(open({ writing: true })).toContain('Writing the summary.');
    const failed = open({ preview: { text: 'slip', summary: 'failed' } });
    expect(failed).toContain('The slip prints without it.');
    expect(failed).toContain('Try the summary again');
  });
});

describe('the helper field', () => {
  test('an empty field clears the helper; a typed one is trimmed', () => {
    expect(helperPatch('   ')).toEqual({ ha_entity: '' });
    expect(helperPatch(' input_datetime.maya_print ')).toEqual({ ha_entity: 'input_datetime.maya_print' });
  });
});

describe('each row\'s line', () => {
  test('off says so', () => {
    expect(personSummary(person({ enabled: false, effective: null }))).toEqual({ text: 'Off', warn: false });
  });
  test('on names what prints', () => {
    expect(personSummary(person({ sections: ['weather', 'tasks'] }))).toEqual({ text: 'Weather · tasks', warn: false });
  });
  test('a silent helper is said, with the time it prints at instead', () => {
    const summary = personSummary(person({ ha_entity: 'input_datetime.maya_print', effective: { time: '07:00', from: 'fallback' } }));
    expect(summary.warn).toBe(true);
    expect(summary.text).toBe('⚠ Home Assistant didn’t answer · printing at 07:00 instead');
  });
});

describe('the row', () => {
  test('a switch that says whether the person is on, and a time field that rests while off', () => {
    const on = row(person());
    expect(on).toContain('role="switch"');
    expect(on).toContain('aria-checked="true"');
    expect(on).toMatch(/<input[^>]*type="time"[^>]*value="07:00"/);
    expect(on).not.toMatch(/<input[^>]*type="time"[^>]*disabled/);
    const off = row(person({ enabled: false, effective: null }));
    expect(off).toContain('aria-checked="false"');
    expect(off).toMatch(/<input[^>]*type="time"[^>]*disabled/);
  });
  test('the time saves when the field is left, never while it is being typed', () => {
    const element = PrinterRowView({ person: person(), open: false, busy: false, problem: null, preview: null, writing: false, summaries: true, testNote: null, onSummary: () => {}, onConnections: () => {}, onPatch: () => {}, onToggleOpen: () => {}, onTest: () => {} });
    const found: { type: unknown; props: Record<string, unknown> }[] = [];
    (function walk(node: unknown): void {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (!node || typeof node !== 'object' || !('props' in node)) return;
      const el = node as { type: unknown; props: Record<string, unknown> };
      found.push(el);
      walk(el.props.children);
    })(element);
    const time = found.find((el) => el.type === 'input' && el.props.type === 'time')!;
    expect(typeof time.props.onBlur).toBe('function');
    expect(time.props.onChange).toBeUndefined();
  });

  const editsOf = (p: AdminPrinterPerson) => {
    const sent: unknown[] = [];
    const element = PrinterRowView({ person: p, open: true, busy: false, problem: null, preview: null, writing: false, summaries: true, testNote: null, onSummary: () => {}, onConnections: () => {}, onPatch: (patch) => sent.push(patch), onToggleOpen: () => {}, onTest: () => {} });
    const found: { type: unknown; props: Record<string, any> }[] = [];
    (function walk(node: unknown): void {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (!node || typeof node !== 'object' || !('props' in node)) return;
      const el = node as { type: unknown; props: Record<string, any> };
      found.push(el);
      walk(el.props.children);
    })(element);
    found.find((el) => el.props.className === 'pr-chip' && el.props.children === 'Weather')!.props.onClick();
    found.find((el) => el.type === 'input' && el.props.type !== 'time')!.props.onBlur({ currentTarget: { value: 'input_datetime.maya_print' } });
    found.find((el) => el.type === 'input' && el.props.type === 'time')!.props.onBlur({ currentTarget: { value: '07:15' } });
    return sent;
  };

  test('a first edit for someone never saved keeps them off', () => {
    expect(editsOf(person({ enabled: false, effective: null, saved: false }))).toEqual([
      { sections: ['calendar', 'tasks'], enabled: false },
      { ha_entity: 'input_datetime.maya_print', enabled: false },
      { fallback_time: '07:15', enabled: false },
    ]);
  });

  test('an edit for someone saved sends only what changed, so it cannot undo a switch made elsewhere', () => {
    expect(editsOf(person({ enabled: false, effective: null }))).toEqual([
      { sections: ['calendar', 'tasks'] },
      { ha_entity: 'input_datetime.maya_print' },
      { fallback_time: '07:15' },
    ]);
  });

  test('a helper that answers replaces the time field with its time', () => {
    const html = row(person({ ha_entity: 'input_datetime.maya_print', effective: { time: '06:45', from: 'home-assistant' } }));
    expect(html).not.toContain('type="time"');
    expect(html).toContain('06:45');
    expect(html).toContain('from Home Assistant');
  });
});

describe('the desk', () => {
  test('/admin#printer opens the tab', () => {
    expect(adminViewFromHash('#printer')).toBe('printer');
  });
  test('the tab\'s styles use tokens only and never transition a background', () => {
    const css = readFileSync(new URL('../client/src/screens/printer-keeper.css', import.meta.url), 'utf8');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/transition:[^;]*background/);
  });
});
