/**
 * ISC-33 / ISC-34 : the prayer session's back button drew the text
 * glyph `‹` in its 44 px circle, so it sat left of the circle's centre while the
 * gear beside it, an SVG, sat true. A text glyph centres by its font's metrics,
 * not its ink, so every round icon button draws an SVG instead.
 *
 * Geometry-free: this reads the source. A "round icon button" is a `<button>`
 * whose class is the subject of a CSS rule with `border-radius: 50%`. The sweep
 * asserts it found a real corpus before it trusts a clean result ("audit the
 * audit"). The pixel probe of ISC-33 runs in a real browser, outside this file.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const ROOT = join(import.meta.dir, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

/**
 * Classes that are the subject (last compound) of a rule drawing a circle. A
 * subject made round only inside some scope (`.tasks-faces .btn`) counts only
 * when the class has no unscoped rule of its own: the house's shared `.btn` is
 * round inside the face row, not everywhere it is used.
 */
function roundClasses(): Set<string> {
  const round = new Set<string>(), scoped = new Set<string>(), bare = new Set<string>();
  const sheets = [...new Bun.Glob('**/*.css').scanSync({ cwd: join(ROOT, 'client/src') })];
  expect(sheets.length).toBeGreaterThan(10);
  for (const rel of sheets) {
    const css = read(`client/src/${rel}`).replace(/\/\*[^]*?\*\//g, '');
    for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const circle = /border-radius\s*:\s*50%/.test(body!);
      for (const selector of selectors!.split(',')) {
        const parts = selector.trim().split(/[\s>+~]+/);
        const classes = [...(parts.pop() ?? '').matchAll(/\.([\w-]+)/g)].map(match => match[1]!);
        for (const cls of classes) {
          if (!parts.length) bare.add(cls);
          if (circle) (parts.length ? scoped : round).add(cls);
        }
      }
    }
  }
  for (const cls of scoped) if (!bare.has(cls)) round.add(cls);
  return round;
}

/** One or two marks that are not a letter, a decimal digit or a picture emoji: ‹ › × ← ↕ ⌫ … Ⅱ ▶. */
const GLYPH = /^(?:(?![\p{L}\p{Nd}\p{Emoji_Presentation}\s])\S){1,2}$/u;

type Finding = { file: string; line: number; className: string; text: string };

/** Every string literal in a className attribute, split into class names. */
function classNames(attr: ts.JsxAttribute): string[] {
  const names: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) names.push(...node.text.split(/\s+/));
    else if (ts.isTemplateExpression(node)) {
      names.push(...node.head.text.split(/\s+/));
      for (const span of node.templateSpans) { visit(span.expression); names.push(...span.literal.text.split(/\s+/)); }
    } else ts.forEachChild(node, visit);
  };
  if (attr.initializer) visit(attr.initializer);
  return names.filter(Boolean);
}

/** Module-level `const NAME = 'text'` bindings, so a glyph kept in a constant (Music's PLAY) is still seen. */
function stringConstants(sourceFile: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer && (ts.isStringLiteral(declaration.initializer) || ts.isNoSubstitutionTemplateLiteral(declaration.initializer))) {
        out.set(declaration.name.text, declaration.initializer.text);
      }
    }
  }
  return out;
}

/** Text a button draws itself: JSX text, and string literals in its child expressions (not nested elements' props). */
function drawnText(children: ts.NodeArray<ts.JsxChild>, constants: Map<string, string>): string[] {
  const out: string[] = [];
  const visitExpression = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) { out.push(node.text); return; }
    if (ts.isIdentifier(node) && constants.has(node.text)) { out.push(constants.get(node.text)!); return; }
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return;
    ts.forEachChild(node, visitExpression);
  };
  for (const child of children) {
    if (ts.isJsxText(child)) out.push(child.text);
    else if (ts.isJsxExpression(child) && child.expression) visitExpression(child.expression);
  }
  return out.map(text => text.trim()).filter(Boolean);
}

function sweep(round: Set<string>) {
  const files = [...new Bun.Glob('**/*.tsx').scanSync({ cwd: join(ROOT, 'client/src') })].map(rel => `client/src/${rel}`);
  expect(files.length).toBeGreaterThan(30);
  let roundButtons = 0;
  const glyphs: Finding[] = [];
  for (const file of files) {
    const sourceFile = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const constants = stringConstants(sourceFile);
    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node) && node.openingElement.tagName.getText(sourceFile) === 'button') {
        const attr = node.openingElement.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sourceFile) === 'className');
        const cls = attr ? classNames(attr).find(name => round.has(name)) : undefined;
        if (cls) {
          roundButtons++;
          for (const text of drawnText(node.children, constants)) {
            if (GLYPH.test(text)) glyphs.push({ file, line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1, className: cls, text });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return { roundButtons, glyphs };
}

describe('ISC-34 no round icon button draws a text glyph', () => {
  test('the sweep sees the round buttons it is meant to judge', () => {
    const round = roundClasses();
    expect(round.size).toBeGreaterThan(10);
    const { roundButtons } = sweep(round);
    expect(roundButtons).toBeGreaterThan(5);
  });

  test('every round icon button draws an SVG icon, never a text glyph like ‹ › × ←', () => {
    const { glyphs } = sweep(roundClasses());
    expect(glyphs.map(found => `${found.file}:${found.line} .${found.className} "${found.text}"`)).toEqual([]);
  });
});
