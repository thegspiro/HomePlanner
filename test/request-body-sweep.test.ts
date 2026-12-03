import { expect, test } from 'bun:test';
import { relative, resolve } from 'node:path';
import ts from 'typescript';

/** What a raw request-body read does: parse it, take its bytes, or take its stream. */
type Kind = 'parse' | 'bytes' | 'stream';
type Read = { at: string; fn: string; kind: Kind };
const said = (reads: Read[]) => reads.map(read => `${read.at} ${read.fn} ${read.kind}`);

/**
 * Raw request-body reads the sweep permits: the one function allowed each, the
 * one read it may make there, and why. Nothing else may read a request body
 * except the guarded helper itself.
 */
const EXEMPT: Record<string, { kind: Kind; reason: string }> = {};

// FIX-ROUND-2 item 2 explicitly requires a source guard, alongside HTTP tests.
// Accept only actual Response readers outside the guarded request parser.
// Type checking follows aliases; a request named `response` still fails.
// restore-fidelity (Forge low 5): every body reader, not just json/text/formData.
function unguardedReaders(program: ts.Program, paths: Set<string>): Read[] {
  const checker = program.getTypeChecker();
  const violations: Read[] = [];
  const partsOf = (type: ts.Type) => type.isUnion() ? type.types : [type];
  const responseOnly = (type: ts.Type) => partsOf(type)
    .every(part => !!part.getProperty('status') && !!part.getProperty('statusText') && !part.getProperty('method'));
  // A Blob or File holds bytes already in memory (a guarded multipart upload's file).
  const blobOnly = (type: ts.Type) => partsOf(type)
    .every(part => !!part.getProperty('size') && !!part.getProperty('slice') && !part.getProperty('bodyUsed'));
  // Request and Response carry the Body mixin; a note's `body` text does not. An `any`
  // could be either, so its `.body` counts, as its `.json()` already does.
  const carriesBody = (type: ts.Type) => partsOf(type).some(part => !!part.getProperty('bodyUsed'));
  const requestStream = (receiver: ts.Type) =>
    (receiver.flags & ts.TypeFlags.Any) !== 0 || (carriesBody(receiver) && !responseOnly(receiver));
  // `!req.body`, `req.body === null`, `typeof req.body`: a test of the stream yields a
  // boolean or a string, so nothing can be read through it.
  const equality = [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken];
  const onlyTested = (node: ts.Node) => {
    let up = node.parent;
    while (ts.isParenthesizedExpression(up)) up = up.parent;
    return (ts.isPrefixUnaryExpression(up) && up.operator === ts.SyntaxKind.ExclamationToken) || ts.isTypeOfExpression(up) ||
      (ts.isBinaryExpression(up) && equality.includes(up.operatorToken.kind));
  };
  for (const source of program.getSourceFiles()) {
    if (!paths.has(resolve(source.fileName))) continue;
    const flag = (node: ts.Node, kind: Kind) => {
      let owner: ts.Node | undefined = node;
      let fn = '<top level>';
      for (; owner; owner = owner.parent) {
        if ((ts.isFunctionDeclaration(owner) || ts.isMethodDeclaration(owner)) && owner.name) { fn = owner.name.getText(); break; }
        if ((ts.isArrowFunction(owner) || ts.isFunctionExpression(owner)) && ts.isVariableDeclaration(owner.parent)) { fn = owner.parent.name.getText(); break; }
      }
      violations.push({ at: `${relative(process.cwd(), source.fileName)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`, fn, kind });
    };
    function visit(node: ts.Node) {
      const accessed = ts.isPropertyAccessExpression(node) ? node.name.text
        : ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) ? node.argumentExpression.text : null;
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const property = ts.isPropertyAccessExpression(callee) ? callee.name.text
          : ts.isElementAccessExpression(callee) && callee.argumentExpression && ts.isStringLiteral(callee.argumentExpression)
            ? callee.argumentExpression.text : null;
        if (property && (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))) {
          const receiver = checker.getTypeAtLocation(callee.expression);
          if (['json', 'text', 'formData'].includes(property) && !responseOnly(receiver)) flag(node, 'parse');
          if (['arrayBuffer', 'blob', 'bytes'].includes(property) && !responseOnly(receiver) && !blobOnly(receiver)) flag(node, 'bytes');
          // `x.body.getReader()` where x is not known to be a Response; a Request's or an
          // `any`'s `.body` is flagged below, once, however it is consumed.
          const stream = callee.expression;
          if (['getReader', 'pipeTo', 'pipeThrough', 'tee'].includes(property) && ts.isPropertyAccessExpression(stream) &&
            stream.name.text === 'body') {
            const owner = checker.getTypeAtLocation(stream.expression);
            if (!responseOnly(owner) && !requestStream(owner)) flag(node, 'stream');
          }
        }
      } else if (accessed === 'body' && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
        requestStream(checker.getTypeAtLocation(node.expression)) && !onlyTested(node)) {
        // The raw stream, however it is consumed next: `new Response(req.body)`, for-await, a stream helper.
        flag(node, 'stream');
      } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) &&
        (node.propertyName ?? node.name).getText() === 'body' && requestStream(checker.getTypeAtLocation(node.parent))) {
        flag(node, 'stream');
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return violations;
}

const fileOf = (read: Read) => read.at.slice(0, read.at.lastIndexOf(':'));
const exemptKey = (read: Read) => `${fileOf(read)} ${read.fn}`;

/** Each exempt function must make exactly its one permitted read, of its one kind. */
function exemptionProblems(reads: Read[], exempt: Record<string, { kind: Kind }>): string[] {
  return Object.entries(exempt).flatMap(([key, { kind }]) => {
    const inside = reads.filter(read => exemptKey(read) === key);
    return inside.length === 1 && inside[0]!.kind === kind ? []
      : [`${key} must make exactly one ${kind} read; it makes: ${said(inside).join(', ') || 'none'}`];
  });
}

/** Every file in `paths` that names the function `name` declared in `file`, however it is imported. */
function filesNaming(program: ts.Program, file: string, name: string, paths: Set<string>): string[] {
  const checker = program.getTypeChecker();
  const declared = program.getSourceFile(resolve(file))!.statements
    .find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name);
  expect(declared).toBeDefined();
  const target = checker.getSymbolAtLocation(declared!.name!);
  const files = new Set<string>();
  for (const source of program.getSourceFiles()) {
    if (!paths.has(resolve(source.fileName))) continue;
    const visit = (node: ts.Node) => {
      if (ts.isIdentifier(node)) {
        let symbol = checker.getSymbolAtLocation(node);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        if (symbol === target) files.add(relative(process.cwd(), source.fileName));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...files].sort();
}

test('R2 H2 every server request-body reader uses the guarded helper', () => {
  const paths = [...new Bun.Glob('server/**/*.ts').scanSync('.')].map(path => resolve(path));
  const tools = [...new Bun.Glob('tools/**/*.ts').scanSync('.')].map(path => resolve(path));
  expect(paths.length).toBeGreaterThan(0);
  expect(tools.length).toBeGreaterThan(0);
  const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, '.');
  const program = ts.createProgram([...paths, ...tools], parsed.options);
  const corpus = new Set(paths.filter(path => path !== resolve('server/lib/request-body.ts')));
  expect(corpus.size).toBeGreaterThan(0);
  const found = unguardedReaders(program, corpus);
  expect(said(found.filter(read => !(exemptKey(read) in EXEMPT)))).toEqual([]);
  // Each exemption covers exactly its one read: a second reader planted beside it fails,
  // and so does a stale exemption that no longer matches anything.
  expect(exemptionProblems(found, EXEMPT)).toEqual([]);
  expect(Object.keys(EXEMPT)).toEqual([]);
}, 30_000);

function probeProgram(files: Record<string, string>): { program: ts.Program; paths: Set<string> } {
  const virtual = new Map(Object.entries(files).map(([name, source]) => [resolve(name), source]));
  const options = { lib: ['lib.esnext.d.ts', 'lib.dom.d.ts'] };
  const host = ts.createCompilerHost(options);
  const original = { getSourceFile: host.getSourceFile.bind(host), fileExists: host.fileExists.bind(host), readFile: host.readFile.bind(host) };
  host.getSourceFile = (name, version, onError, create) => virtual.has(resolve(name))
    ? ts.createSourceFile(resolve(name), virtual.get(resolve(name))!, version, true) : original.getSourceFile(name, version, onError, create);
  host.fileExists = name => virtual.has(resolve(name)) || original.fileExists(name);
  host.readFile = name => virtual.get(resolve(name)) ?? original.readFile(name);
  return { program: ts.createProgram([...virtual.keys()], options, host), paths: new Set(virtual.keys()) };
}

function probe(source: string): Read[] {
  const { program, paths } = probeProgram({ 'request-reader-probe.ts': source });
  return unguardedReaders(program, paths);
}

test('request reader sweep catches aliases, text, multipart and bracket calls, but permits Responses', () => {
  const source = `declare const req: Request;
    const response = req;
    req.json(); response.json(); req.text(); req.formData(); req['json']();
    new Response('ok').text(); new Response('{}').json();`;
  expect(probe(source)).toHaveLength(5);
}, 30_000);

test('restore-fidelity: the sweep sees arrayBuffer, blob, bytes and the raw body stream, and permits Blobs and Responses', () => {
  const source = [
    'declare const req: Request;',
    'declare const loose: any;',
    'declare const file: File;',
    'declare const note: { body: string };',
    'async function planted() {',
    '  await req.arrayBuffer();',
    '  await req.blob();',
    '  await req.bytes();',
    "  await req['arrayBuffer']();",
    '  req.body!.getReader();',
    '  loose.body.getReader();',
    '  new Response(req.body).text();',
    '  const { body } = req;',
    '  const alias: Request | undefined = req;',
    '  await alias!.bytes();',
    '  new Response(loose.body).json();',
    '  const b = loose.body; b.getReader();',
    "  if (!req.body || req.body === null || typeof (req.body) !== 'object' || !loose.body) return b;",
    '  await file.arrayBuffer();',
    '  await file.slice(0, 32).arrayBuffer();',
    "  await new Response('x').arrayBuffer();",
    "  new Response('x').body!.getReader();",
    '  note.body.trim();',
    '  return body;',
    '}',
  ].join('\n');
  // Expected from the source above, line by line: a line is named when it reads a
  // request body, and never for a Response, a File or Blob, a note's text, or a
  // truthiness, equality or typeof test of `.body`.
  expect(said(probe(source))).toEqual([
    ...[6, 7, 8, 9].map(line => `request-reader-probe.ts:${line} planted bytes`),
    ...[10, 11, 12, 13].map(line => `request-reader-probe.ts:${line} planted stream`),
    'request-reader-probe.ts:15 planted bytes',
    'request-reader-probe.ts:16 planted stream',
    'request-reader-probe.ts:17 planted stream',
  ]);
}, 30_000);

test('restore-fidelity fix 1: an exempt function may make only its one raw-stream read', () => {
  const exempt = { 'request-reader-probe.ts readArcadeRequestBody': { kind: 'stream' as const } };
  const clean = [
    'async function readArcadeRequestBody(req: Request) {',
    '  if (!req.body) return null;',
    '  return req.body.getReader();',
    '}',
  ].join('\n');
  expect(exemptionProblems(probe(clean), exempt)).toEqual([]);
  // Max's plant (Pass 2 low 1): a parse beside the byte read, inside the exempt function.
  const planted = clean.replace('  return req.body', '  await req.clone().json();\n  return req.body');
  expect(exemptionProblems(probe(planted), exempt)).toEqual([
    'request-reader-probe.ts readArcadeRequestBody must make exactly one stream read; it makes: ' +
    'request-reader-probe.ts:3 readArcadeRequestBody parse, request-reader-probe.ts:4 readArcadeRequestBody stream',
  ]);
  const twice = clean.replace('  return req.body', '  const again = req.body;\n  return req.body');
  expect(exemptionProblems(probe(twice), exempt)).toHaveLength(1);
  // An exemption that matches nothing is stale, and fails too.
  expect(exemptionProblems(probe('export {};'), exempt)).toEqual([
    'request-reader-probe.ts readArcadeRequestBody must make exactly one stream read; it makes: none',
  ]);
}, 30_000);

test('restore-fidelity fix 1: every file naming the exempt function is found, however it imports it', () => {
  const { program, paths } = probeProgram({
    'arcade-probe.ts': 'export async function readArcadeRequestBody(req: Request) { return req.body; }\nexport const own = readArcadeRequestBody;',
    'renamed-probe.ts': "import { readArcadeRequestBody as read } from './arcade-probe';\nexport const x = read;",
    'namespace-probe.ts': "import * as arcade from './arcade-probe';\nexport const y = arcade.readArcadeRequestBody;",
    'unrelated-probe.ts': 'export const readArcadeRequestBody = 1;',
  });
  expect(filesNaming(program, 'arcade-probe.ts', 'readArcadeRequestBody', paths))
    .toEqual(['arcade-probe.ts', 'namespace-probe.ts', 'renamed-probe.ts']);
}, 30_000);
