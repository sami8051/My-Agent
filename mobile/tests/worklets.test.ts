// TASK 17D: every function called on the UI thread must be a worklet.
//
// Node has one runtime, so a missing 'worklet' directive runs in tests and
// crashes on a real phone. This test reads the source with the installed
// TypeScript compiler, finds the UI-thread callbacks (useAnimated* hooks,
// Gesture.*().on* callbacks and with* callbacks), resolves every function they
// call in src (imported ones and the functions those call, too), and fails
// when one lacks the 'worklet' directive. Reanimated, worklets and gesture
// handler functions are allowed. A React state setter or another JS function
// must go through runOnJS (or scheduleOnRN).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = path.join(ROOT, 'src');

const ANIMATED_HOOKS = new Set([
  'useAnimatedStyle',
  'useDerivedValue',
  'useAnimatedReaction',
  'useAnimatedScrollHandler',
  'useAnimatedProps',
]);

const ALLOWED_EXTERNAL = new Set([
  'react-native-reanimated',
  'react-native-worklets',
  'react-native-gesture-handler',
]);

// Animation builders from the installed reanimated (their callback runs on the UI thread).
const WITH_ANIMATIONS = new Set([
  'withClamp',
  'withDecay',
  'withDelay',
  'withRepeat',
  'withSequence',
  'withSpring',
  'withStyleAnimation',
  'withTiming',
]);

const TO_JS_HOP = new Set(['runOnJS', 'scheduleOnRN']);
const UI_HOP = new Set(['runOnUI', 'scheduleOnUI']);

const SAFE_GLOBALS = new Set([
  'Math',
  'Number',
  'String',
  'Boolean',
  'Array',
  'Object',
  'JSON',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
  'encodeURI',
  'decodeURI',
  'encodeURIComponent',
  'decodeURIComponent',
  'undefined',
  'NaN',
  'Infinity',
]);

interface FunctionInfo {
  mod: SourceModule;
  name: string;
  fn: ts.FunctionLikeDeclaration;
}

interface ImportInfo {
  module: string;
  imported: string;
}

interface CallbackRoot {
  mod: SourceModule;
  api: string;
  fn: ts.FunctionLikeDeclaration;
  line: number;
}

interface SourceModule {
  key: string;
  sf: ts.SourceFile;
  functions: FunctionInfo[];
  imports: Map<string, ImportInfo>;
  stateSetters: Set<string>;
}

interface CheckedCallback {
  file: string;
  line: number;
  api: string;
}

interface CheckedFunction {
  from: string;
  file: string;
  line: number;
  name: string;
  hasWorklet: boolean;
}

interface WorkletError {
  callback: string;
  detail: string;
}

interface AnalysisResult {
  callbacks: CheckedCallback[];
  checked: CheckedFunction[];
  errors: WorkletError[];
}

function lineOf(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function scriptKindFor(key: string): ts.ScriptKind {
  return key.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

function isFunctionLiteral(node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

function hasWorkletDirective(fn: ts.FunctionLikeDeclaration): boolean {
  const body = fn.body;
  if (!body || !ts.isBlock(body)) return false;
  const first = body.statements[0];
  if (!first || !ts.isExpressionStatement(first)) return false;
  const expr = first.expression;
  return ts.isStringLiteral(expr) && expr.text === 'worklet';
}

function isUseStateCall(node: ts.Expression): boolean {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text === 'useState';
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text === 'useState';
  return false;
}

function parseModule(key: string, text: string): SourceModule {
  const sf = ts.createSourceFile(key, text, ts.ScriptTarget.Latest, true, scriptKindFor(key));
  const mod: SourceModule = {
    key,
    sf,
    functions: [],
    imports: new Map(),
    stateSetters: new Set(),
  };

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.importClause && !stmt.importClause.isTypeOnly) {
      const moduleName = ts.isStringLiteral(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : null;
      if (!moduleName) continue;
      const clause = stmt.importClause;
      if (clause.name) mod.imports.set(clause.name.text, { module: moduleName, imported: 'default' });
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (element.isTypeOnly) continue;
          const imported = element.propertyName ? element.propertyName.text : element.name.text;
          mod.imports.set(element.name.text, { module: moduleName, imported });
        }
      }
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      stmt.exportClause &&
      ts.isNamedExports(stmt.exportClause)
    ) {
      for (const element of stmt.exportClause.elements) {
        const imported = element.propertyName ? element.propertyName.text : element.name.text;
        mod.imports.set(element.name.text, { module: stmt.moduleSpecifier.text, imported });
      }
    }
  }

  const addFunction = (name: string, fn: ts.FunctionLikeDeclaration) => {
    mod.functions.push({ mod, name, fn });
  };

  const collect = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      addFunction(node.name.text, node);
    }
    if (ts.isFunctionExpression(node) && node.name && node.body) {
      addFunction(node.name.text, node);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (isFunctionLiteral(node.initializer)) {
        addFunction(node.name.text, node.initializer);
      }
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isArrayBindingPattern(node.name) &&
      node.initializer &&
      isUseStateCall(node.initializer)
    ) {
      const second = node.name.elements[1];
      if (second && ts.isBindingElement(second) && ts.isIdentifier(second.name)) {
        mod.stateSetters.add(second.name.text);
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);

  return mod;
}

function inGestureChain(call: ts.CallExpression): boolean {
  let expr: ts.Expression = call;
  while (ts.isCallExpression(expr)) {
    const callee = expr.expression;
    if (!ts.isPropertyAccessExpression(callee)) return false;
    if (ts.isIdentifier(callee.expression) && callee.expression.text === 'Gesture') return true;
    expr = callee.expression;
  }
  return false;
}

function collectCallbackArg(mod: SourceModule, arg: ts.Expression | undefined, api: string, out: CallbackRoot[]): void {
  if (!arg) return;
  if (isFunctionLiteral(arg)) {
    out.push({ mod, api, fn: arg, line: lineOf(mod.sf, arg.getStart(mod.sf)) });
    return;
  }
  if (ts.isObjectLiteralExpression(arg)) {
    for (const prop of arg.properties) {
      if (ts.isPropertyAssignment(prop) && isFunctionLiteral(prop.initializer)) {
        out.push({ mod, api, fn: prop.initializer, line: lineOf(mod.sf, prop.initializer.getStart(mod.sf)) });
      }
    }
  }
}

function findCallbacks(mod: SourceModule): CallbackRoot[] {
  const out: CallbackRoot[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && (ANIMATED_HOOKS.has(callee.text) || WITH_ANIMATIONS.has(callee.text))) {
        for (const arg of node.arguments) collectCallbackArg(mod, arg, callee.text, out);
      } else if (
        ts.isPropertyAccessExpression(callee) &&
        /^on[A-Z]/.test(callee.name.text) &&
        inGestureChain(node)
      ) {
        collectCallbackArg(mod, node.arguments[0], `Gesture.${callee.name.text}`, out);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(mod.sf);
  return out;
}

function collectFunctionNames(node: ts.Node, names: Set<string>): void {
  if (ts.isFunctionDeclaration(node) && node.name) names.add(node.name.text);
  if (ts.isFunctionExpression(node) && node.name) names.add(node.name.text);
  if (
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    node.initializer &&
    isFunctionLiteral(node.initializer)
  ) {
    names.add(node.name.text);
  }
  ts.forEachChild(node, (child) => collectFunctionNames(child, names));
}

function normalizeSourcePath(fromKey: string, spec: string, files: Map<string, string>): string | null {
  if (!spec.startsWith('.')) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromKey), spec));
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`];
  for (const candidate of candidates) {
    if (files.has(candidate)) return candidate;
  }
  return null;
}

function analyze(files: Map<string, string>): AnalysisResult {
  const modules = new Map<string, SourceModule>();
  for (const [key, text] of files) modules.set(key, parseModule(key, text));

  const callbacks: CheckedCallback[] = [];
  const roots: CallbackRoot[] = [];
  for (const mod of modules.values()) {
    for (const root of findCallbacks(mod)) {
      roots.push(root);
      callbacks.push({ file: mod.key, line: root.line, api: root.api });
    }
  }

  const checked: CheckedFunction[] = [];
  const checkedKeys = new Set<string>();
  const errors: WorkletError[] = [];
  const errorKeys = new Set<string>();

  const resolveLocal = (mod: SourceModule, name: string, depth: number): FunctionInfo[] | null => {
    if (depth > 8) return null;
    const imp = mod.imports.get(name);
    if (imp) {
      if (!imp.module.startsWith('.')) return null;
      const key = normalizeSourcePath(mod.key, imp.module, files);
      if (!key) return null;
      const target = modules.get(key);
      if (!target) return null;
      const direct = target.functions.filter((entry) => entry.name === imp.imported);
      if (direct.length) return direct;
      return resolveLocal(target, imp.imported, depth + 1);
    }
    const local = mod.functions.filter((entry) => entry.name === name);
    return local.length ? local : null;
  };

  for (const root of roots) {
    const rootLabel = `${root.mod.key}:${root.line} ${root.api}`;
    const seen = new Set<string>();

    const report = (detail: string) => {
      const key = `${rootLabel}|${detail}`;
      if (errorKeys.has(key)) return;
      errorKeys.add(key);
      errors.push({ callback: rootLabel, detail });
    };

    const recordChecked = (entry: CheckedFunction) => {
      const key = `${entry.from}|${entry.file}:${entry.line}:${entry.name}`;
      if (checkedKeys.has(key)) return;
      checkedKeys.add(key);
      checked.push(entry);
    };

    const viaText = (via: string[]): string => (via.length ? ` (through ${via.join(' -> ')})` : '');

    const checkTarget = (target: FunctionInfo, via: string[], name: string) => {
      const has = hasWorkletDirective(target.fn);
      const line = lineOf(target.mod.sf, target.fn.getStart(target.mod.sf));
      recordChecked({ from: rootLabel, file: target.mod.key, line, name, hasWorklet: has });
      if (!has) {
        report(`${target.mod.key}:${line} ${name} has no 'worklet' directive${viaText(via)}`);
      }
      walkFunction(target.mod, target.fn, [...via, name]);
    };

    const handleCallee = (mod: SourceModule, name: string, via: string[]) => {
      const imp = mod.imports.get(name);
      if (imp) {
        if (!imp.module.startsWith('.')) {
          if (ALLOWED_EXTERNAL.has(imp.module)) return;
          report(
            `${name} comes from '${imp.module}', which is not reanimated, worklets or gesture handler, and is called on the UI thread${viaText(via)}`,
          );
          return;
        }
        const targets = resolveLocal(mod, name, 0);
        if (!targets) {
          report(`${name} (imported from '${imp.module}') was not found in src, so it is not known to be a worklet${viaText(via)}`);
          return;
        }
        for (const target of targets) checkTarget(target, via, name);
        return;
      }
      if (mod.stateSetters.has(name)) {
        report(`${name} is a React state setter called directly on the UI thread; call it through runOnJS${viaText(via)}`);
        return;
      }
      const locals = mod.functions.filter((entry) => entry.name === name);
      if (locals.length) {
        for (const target of locals) checkTarget(target, via, name);
        return;
      }
      if (SAFE_GLOBALS.has(name)) return;
      report(
        `${name} is not a worklet, not a reanimated/worklets/gesture-handler function and not a known global, and it is called on the UI thread${viaText(via)}`,
      );
    };

    const visit = (node: ts.Node | undefined, mod: SourceModule, via: string[], locals: Set<string>): void => {
      if (!node) return;
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isIdentifier(callee)) {
          const name = callee.text;
          if (TO_JS_HOP.has(name)) {
            // runOnJS(setter)(args): a function literal passed here runs on the JS side.
            for (const arg of node.arguments) {
              if (!isFunctionLiteral(arg)) visit(arg, mod, via, locals);
            }
            return;
          }
          if (UI_HOP.has(name)) {
            for (const arg of node.arguments) visit(arg, mod, via, locals);
            return;
          }
          if (!locals.has(name)) handleCallee(mod, name, via);
        }
      }
      ts.forEachChild(node, (child) => visit(child, mod, via, locals));
    };

    const walkFunction = (mod: SourceModule, fn: ts.FunctionLikeDeclaration, via: string[]): void => {
      const key = `${mod.key}:${fn.getStart(mod.sf)}`;
      if (seen.has(key)) return;
      seen.add(key);
      const body = fn.body;
      if (!body) return;
      const locals = new Set<string>();
      collectFunctionNames(body, locals);
      visit(body, mod, via, locals);
    };

    walkFunction(root.mod, root.fn, []);
  }

  return { callbacks, checked, errors };
}

function collectRealFiles(): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.tsx?$/.test(entry.name)) {
        const key = path.relative(ROOT, full).split(path.sep).join('/');
        files.set(key, fs.readFileSync(full, 'utf8'));
      }
    }
  };
  walk(SRC);
  return files;
}

// --- the real source --------------------------------------------------------

test('every function called inside a UI-thread callback in src is a worklet', () => {
  const result = analyze(collectRealFiles());
  const details = result.errors
    .map((error) => `${error.callback}: ${error.detail}`)
    .join('\n');
  assert.equal(result.errors.length, 0, `functions called on the UI thread without 'worklet':\n${details}`);

  // The scan saw the callbacks of the app.
  assert.ok(result.callbacks.some((entry) => entry.file.endsWith('SideMenu.tsx') && entry.api === 'useAnimatedStyle'));
  assert.ok(result.callbacks.some((entry) => entry.file.endsWith('AnswerDots.tsx') && entry.api === 'useAnimatedStyle'));
  assert.ok(result.callbacks.some((entry) => entry.file.endsWith('image.tsx') && entry.api === 'Gesture.onEnd'));
  assert.ok(result.callbacks.some((entry) => entry.api.startsWith('with')));

  // The helper from the crash at 02:08 is checked and is a worklet.
  const helper = result.checked.find(
    (entry) => entry.file === 'src/lib/side-menu.ts' && entry.name === 'sideMenuPageStyle',
  );
  assert.ok(helper, 'sideMenuPageStyle must be resolved from the SideMenu useAnimatedStyle callback');
  assert.equal(helper.hasWorklet, true);
});

// --- proof that the test finds the fault ------------------------------------

test('the check fails when a helper called inside useAnimatedStyle has no worklet directive', () => {
  const files = new Map<string, string>([
    ['src/lib/helper.ts', 'export function pageStyle(progress: number) {\n  return { translateX: progress * 100 };\n}\n'],
    [
      'src/components/Screen.tsx',
      "import { useAnimatedStyle } from 'react-native-reanimated';\nimport { pageStyle } from '../lib/helper';\n\nexport function Screen() {\n  const style = useAnimatedStyle(() => ({ transform: [{ translateX: pageStyle(0.5).translateX }] }));\n  return null;\n}\n",
    ],
  ]);
  const result = analyze(files);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0]!.detail, /pageStyle/);
  assert.match(result.errors[0]!.detail, /worklet/);
  assert.equal(result.callbacks.some((entry) => entry.api === 'useAnimatedStyle'), true);
});

test('the check fails through a second function that a helper calls', () => {
  const files = new Map<string, string>([
    ['src/lib/a.ts', "import { inner } from './b';\nexport function outer(p: number) {\n  'worklet';\n  return inner(p);\n}\n"],
    ['src/lib/b.ts', 'export function inner(p: number) {\n  return p * 2;\n}\n'],
    [
      'src/components/Screen.tsx',
      "import { useAnimatedStyle } from 'react-native-reanimated';\nimport { outer } from '../lib/a';\n\nexport function Screen() {\n  const style = useAnimatedStyle(() => ({ opacity: outer(0.5) }));\n  return null;\n}\n",
    ],
  ]);
  const result = analyze(files);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0]!.detail, /src\/lib\/b\.ts:\d+ inner has no 'worklet' directive/);
  assert.match(result.errors[0]!.detail, /through outer/);
});

test('the check fails for a Gesture callback and for a with* callback too', () => {
  const files = new Map<string, string>([
    ['src/lib/helper.ts', 'export function toPixels(v: number) {\n  return v * 10;\n}\n'],
    [
      'src/components/Screen.tsx',
      "import { Gesture } from 'react-native-gesture-handler';\nimport { withTiming } from 'react-native-reanimated';\nimport { toPixels } from '../lib/helper';\n\nexport function make() {\n  const pan = Gesture.Pan().onEnd(() => toPixels(1));\n  const value = withTiming(1, { duration: 100 }, () => toPixels(2));\n  return { pan, value };\n}\n",
    ],
  ]);
  const result = analyze(files);
  assert.equal(result.errors.length, 2);
  assert.ok(result.errors.some((error) => error.callback.endsWith('Gesture.onEnd')));
  assert.ok(result.errors.some((error) => error.callback.endsWith('withTiming')));
});

test('the check passes when the helper has the worklet directive, also through a second function', () => {
  const files = new Map<string, string>([
    ['src/lib/a.ts', "import { inner } from './b';\nexport function outer(p: number) {\n  'worklet';\n  return inner(p);\n}\n"],
    ['src/lib/b.ts', "export function inner(p: number) {\n  'worklet';\n  return p * 2;\n}\n"],
    [
      'src/components/Screen.tsx',
      "import { Gesture } from 'react-native-gesture-handler';\nimport { useAnimatedStyle } from 'react-native-reanimated';\nimport { outer } from '../lib/a';\n\nexport function Screen() {\n  const style = useAnimatedStyle(() => ({ opacity: outer(0.5) }));\n  const pan = Gesture.Pan().onUpdate(() => outer(0.2));\n  return null;\n}\n",
    ],
  ]);
  const result = analyze(files);
  assert.deepEqual(result.errors, []);
  assert.ok(result.checked.some((entry) => entry.name === 'outer' && entry.hasWorklet));
  assert.ok(result.checked.some((entry) => entry.name === 'inner' && entry.hasWorklet));
});

test('a state setter must go through runOnJS, not be called on the UI thread', () => {
  const bad = new Map<string, string>([
    [
      'src/components/Screen.tsx',
      "import { useState } from 'react';\nimport { useAnimatedStyle } from 'react-native-reanimated';\n\nexport function Screen() {\n  const [open, setOpen] = useState(false);\n  const style = useAnimatedStyle(() => {\n    setOpen(true);\n    return { opacity: 1 };\n  });\n  return null;\n}\n",
    ],
  ]);
  const badResult = analyze(bad);
  assert.equal(badResult.errors.length, 1);
  assert.match(badResult.errors[0]!.detail, /setOpen/);
  assert.match(badResult.errors[0]!.detail, /runOnJS/);

  const good = new Map<string, string>([
    [
      'src/components/Screen.tsx',
      "import { useState } from 'react';\nimport { runOnJS, useAnimatedStyle } from 'react-native-reanimated';\n\nexport function Screen() {\n  const [open, setOpen] = useState(false);\n  const style = useAnimatedStyle(() => {\n    runOnJS(setOpen)(true);\n    return { opacity: 1 };\n  });\n  return null;\n}\n",
    ],
  ]);
  assert.deepEqual(analyze(good).errors, []);
});

test('a function from another library is not allowed on the UI thread', () => {
  const files = new Map<string, string>([
    [
      'src/components/Screen.tsx',
      "import { useAnimatedStyle } from 'react-native-reanimated';\nimport { something } from 'some-other-library';\n\nexport function Screen() {\n  const style = useAnimatedStyle(() => ({ opacity: something() }));\n  return null;\n}\n",
    ],
  ]);
  const result = analyze(files);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0]!.detail, /some-other-library/);
});
