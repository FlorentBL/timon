import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import postcss, { type AtRule, type ChildNode, type Rule } from 'postcss';
import React, { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import tailwindcss from 'tailwindcss';
import ts from 'typescript';
import tailwindConfig from '../../tailwind.config';
import { SetupComposer } from '@/components/chat/setup-composer';
import type { ChatComposerValue } from '@/components/chat/composer';
import { SettingsSearchField } from '@/components/settings/settings-search';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { INPUT_CLASS as TASK_INPUT_CLASS } from '@/components/task-form/task-form-parts';
import { WIDGET_SELECT } from '@/components/widget-toolbar';
import { cn } from '@/lib/utils';

// Components in this tree use the automatic JSX runtime; the test runner compiles classic.
Object.defineProperty(globalThis, 'React', { value: React, configurable: true, writable: true });

const SRC_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

interface MediaEnv {
  pointer: 'coarse' | 'fine';
  widthPx: number;
}

function unescapeCssClassToken(selector: string): string | null {
  const trimmed = selector.trim();
  if (!trimmed.startsWith('.')) return null;
  let token = '';
  for (let i = 1; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === '\\' && i + 1 < trimmed.length) {
      token += trimmed[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === ':' || ch === ' ' || ch === '>' || ch === '+' || ch === '~' || ch === '[') {
      const rest = trimmed.slice(i);
      // Pseudo-elements (::file-selector-button, ::placeholder) and combinators
      // do not set the input element's own font-size; only bare or :focus(-visible) rules do.
      if (rest !== ':focus' && rest !== ':focus-visible') {
        return null;
      }
      break;
    }
    token += ch;
  }
  return token || null;
}

function matchesMedia(params: string, env: MediaEnv): boolean {
  const normalized = params.replace(/\s+/g, ' ').trim();
  if (normalized === '(pointer: coarse)' || normalized === '(pointer:coarse)') {
    return env.pointer === 'coarse';
  }
  const minWidth = /^\(min-width:\s*(\d+(?:\.\d+)?)px\)$/.exec(normalized);
  if (minWidth) {
    return env.widthPx >= Number(minWidth[1]);
  }
  return false;
}

function parseFontSizePx(value: string): number | null {
  const trimmed = value.trim();
  const px = /^(\d+(?:\.\d+)?)px$/.exec(trimmed);
  if (px) return Number(px[1]);
  const rem = /^(\d+(?:\.\d+)?)rem$/.exec(trimmed);
  if (rem) return Number(rem[1]) * 16;
  return null;
}

function computeFontSizePx(cssRoot: postcss.Root, classList: readonly string[], env: MediaEnv): number | null {
  const classes = new Set(classList);
  let resolved: number | null = null;

  const visitNodes = (nodes: readonly ChildNode[]): void => {
    for (const node of nodes) {
      if (node.type === 'atrule') {
        const atRule = node as AtRule;
        if (atRule.name === 'media' && atRule.nodes && matchesMedia(atRule.params, env)) {
          visitNodes(atRule.nodes);
        }
        continue;
      }
      if (node.type !== 'rule') continue;
      const rule = node as Rule;
      const matched = rule.selectors.some((sel) => {
        const token = unescapeCssClassToken(sel);
        return token !== null && classes.has(token);
      });
      if (!matched) continue;
      rule.walkDecls('font-size', (decl) => {
        const px = parseFontSizePx(decl.value);
        if (px !== null) resolved = px;
      });
    }
  };

  visitNodes(cssRoot.nodes);
  return resolved;
}

function extractFirstTagClassList(html: string, tag: 'input' | 'textarea'): string[] {
  const re = new RegExp(`<${tag}\\b[^>]*\\bclass="([^"]*)"`, 'i');
  const match = re.exec(html);
  assert.ok(match, `expected <${tag}> with a class attribute in rendered markup`);
  return match[1]!.split(/\s+/).filter(Boolean);
}

function extractComposerTextareaClasses(): string[] {
  const source = readFileSync(join(SRC_ROOT, 'components', 'chat', 'composer.tsx'), 'utf8');
  const sf = ts.createSourceFile('composer.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found: string[] | null = null;

  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      if (node.tagName.getText(sf) === 'textarea') {
        for (const prop of node.attributes.properties) {
          if (ts.isJsxAttribute(prop) && prop.name.getText(sf) === 'className' && prop.initializer) {
            if (ts.isStringLiteral(prop.initializer)) {
              found = prop.initializer.text.split(/\s+/).filter(Boolean);
              return;
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  assert.ok(found, 'expected <textarea className="..."> in components/chat/composer.tsx');
  return found;
}

function setupComposerStub(): ChatComposerValue {
  return {
    agent: { name: 'nova', model: 'sonnet', kind: 'live', status: 'idle' },
    liveStats: { model: null },
    currentMissionId: 'm1',
    pendingModelOverride: null,
    pendingBackendOverride: null,
    effBackend: 'claude',
    effModel: 'sonnet',
    modelSwitching: false,
    setLlmOpen: () => {},
    applyLlm: async () => {},
    pendingReasoningEffort: null,
    missionReasoningEffort: null,
    applyReasoningEffort: async () => {},
    dense: false,
    narrow: false,
    input: '',
    setInput: () => {},
    placeholder: 'Write…',
    send: () => {},
    taRef: createRef<HTMLTextAreaElement>(),
    recording: false,
    toggleDictation: () => {},
    dictationUnavailable: false,
    thinking: false,
  } as unknown as ChatComposerValue;
}

test('mobile-focusable inputs compute to >= 16px under coarse pointer while preserving desktop font sizes', async () => {
  const cases: Array<{
    name: string;
    classes: string[];
    expectedDesktopPx: number;
    expectedNarrowFinePx?: number;
  }> = [
    {
      name: 'chat composer textarea',
      classes: extractComposerTextareaClasses(),
      expectedDesktopPx: 13.5,
    },
    {
      name: 'setup composer textarea',
      classes: extractFirstTagClassList(
        renderToStaticMarkup(createElement(SetupComposer, { value: setupComposerStub() })),
        'textarea',
      ),
      expectedDesktopPx: 14,
    },
    {
      name: 'shared Input primitive',
      classes: extractFirstTagClassList(renderToStaticMarkup(createElement(Input)), 'input'),
      expectedDesktopPx: 14,
    },
    {
      name: 'shared Input primitive with text-xs override',
      classes: extractFirstTagClassList(
        renderToStaticMarkup(createElement(Input, { className: 'text-xs' })),
        'input',
      ),
      expectedDesktopPx: 14,
      expectedNarrowFinePx: 12,
    },
    {
      name: 'shared Textarea primitive',
      classes: extractFirstTagClassList(renderToStaticMarkup(createElement(Textarea)), 'textarea'),
      expectedDesktopPx: 14,
    },
    {
      name: 'shared Textarea primitive with text-xs override',
      classes: extractFirstTagClassList(
        renderToStaticMarkup(createElement(Textarea, { className: 'text-xs' })),
        'textarea',
      ),
      expectedDesktopPx: 14,
      expectedNarrowFinePx: 12,
    },
    {
      name: 'settings search input',
      classes: extractFirstTagClassList(
        renderToStaticMarkup(
          createElement(SettingsSearchField, {
            value: '',
            onChange: () => {},
          }),
        ),
        'input',
      ),
      expectedDesktopPx: 13,
    },
    {
      name: 'task form INPUT_CLASS',
      classes: TASK_INPUT_CLASS.split(/\s+/).filter(Boolean),
      expectedDesktopPx: 13,
    },
    {
      name: 'task form INPUT_CLASS merged with text-xs via cn()',
      classes: cn(TASK_INPUT_CLASS, 'font-mono text-xs').split(/\s+/).filter(Boolean),
      expectedDesktopPx: 12,
    },
    {
      name: 'widget toolbar WIDGET_SELECT',
      classes: WIDGET_SELECT.split(/\s+/).filter(Boolean),
      expectedDesktopPx: 11,
    },
  ];

  const rawHtml = cases.map((c) => `<div class="${c.classes.join(' ')}"></div>`).join('\n');
  const compiled = await postcss([
    tailwindcss({
      ...tailwindConfig,
      content: [{ raw: rawHtml, extension: 'html' }],
    }),
  ]).process('@tailwind utilities;', { from: undefined });

  const phoneTouch: MediaEnv = { pointer: 'coarse', widthPx: 390 };
  const tabletTouch: MediaEnv = { pointer: 'coarse', widthPx: 820 };
  const desktopFine: MediaEnv = { pointer: 'fine', widthPx: 1280 };
  const narrowFine: MediaEnv = { pointer: 'fine', widthPx: 500 };

  for (const item of cases) {
    const phonePx = computeFontSizePx(compiled.root, item.classes, phoneTouch);
    const tabletPx = computeFontSizePx(compiled.root, item.classes, tabletTouch);
    const desktopPx = computeFontSizePx(compiled.root, item.classes, desktopFine);

    assert.ok(
      phonePx !== null && phonePx >= 16,
      `${item.name}: expected >= 16px on coarse-pointer phone, got ${String(phonePx)}px`,
    );
    assert.ok(
      tabletPx !== null && tabletPx >= 16,
      `${item.name}: expected >= 16px on coarse-pointer tablet (>= 768px), got ${String(tabletPx)}px`,
    );
    assert.equal(
      desktopPx,
      item.expectedDesktopPx,
      `${item.name}: desktop fine-pointer font-size must stay ${item.expectedDesktopPx}px`,
    );
    if (item.expectedNarrowFinePx !== undefined) {
      assert.equal(
        computeFontSizePx(compiled.root, item.classes, narrowFine),
        item.expectedNarrowFinePx,
        `${item.name}: narrow fine-pointer font-size must stay ${item.expectedNarrowFinePx}px`,
      );
    }
  }
});

const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'file',
  'hidden',
  'range',
  'color',
  'button',
  'submit',
  'reset',
  'image',
]);

function collectTsxFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsxFiles(full, acc);
    } else if (entry.isFile() && entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx')) {
      acc.push(full);
    }
  }
  return acc;
}

function resolveRelativeModuleFile(fromFile: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith('.')) {
    base = resolve(dirname(fromFile), specifier);
  } else if (specifier.startsWith('@/')) {
    base = resolve(SRC_ROOT, specifier.slice(2));
  } else if (specifier === '@timon/ui') {
    base = join(SRC_ROOT, 'lib', 'plugin-host', 'ui-kit.ts');
  } else {
    return null;
  }
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
  }
  return null;
}

function isClassConstantInitializer(expr: ts.Expression): boolean {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr) || ts.isTemplateExpression(expr)) {
    return true;
  }
  if (ts.isCallExpression(expr)) {
    if (ts.isIdentifier(expr.expression) && expr.expression.text === 'cn') return true;
    if (
      ts.isPropertyAccessExpression(expr.expression) &&
      expr.expression.name.text === 'join' &&
      ts.isArrayLiteralExpression(expr.expression.expression)
    ) {
      return true;
    }
  }
  return false;
}

function collectExportedStringConstants(file: string, cache: Map<string, Map<string, string>>): Map<string, string> {
  const cached = cache.get(file);
  if (cached) return cached;
  const map = new Map<string, string>();
  cache.set(file, map);
  if (file.endsWith('.generated.ts')) return map;
  const source = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const localConsts = new Map<string, string>();

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.importClause?.namedBindings) {
      if (!ts.isNamedImports(stmt.importClause.namedBindings)) continue;
      const target = resolveRelativeModuleFile(file, stmt.moduleSpecifier.text);
      if (!target) continue;
      const exported = collectExportedStringConstants(target, cache);
      for (const el of stmt.importClause.namedBindings.elements) {
        const importedName = (el.propertyName ?? el.name).text;
        const val = exported.get(importedName);
        if (val !== undefined) localConsts.set(el.name.text, val);
      }
    }
  }

  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      const isExported = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer || !isClassConstantInitializer(decl.initializer)) continue;
        const tokens = extractClassTokensFromExpr(decl.initializer, localConsts);
        if (tokens.length > 0) {
          const joined = tokens.join(' ');
          localConsts.set(decl.name.text, joined);
          if (isExported) map.set(decl.name.text, joined);
        }
      }
    } else if (ts.isExportDeclaration(stmt)) {
      if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const target = resolveRelativeModuleFile(file, stmt.moduleSpecifier.text);
        if (!target) continue;
        const exported = collectExportedStringConstants(target, cache);
        if (!stmt.exportClause) {
          for (const [k, v] of exported) map.set(k, v);
        } else if (ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            const orig = (el.propertyName ?? el.name).text;
            const val = exported.get(orig);
            if (val !== undefined) map.set(el.name.text, val);
          }
        }
      } else if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          const orig = (el.propertyName ?? el.name).text;
          const val = localConsts.get(orig);
          if (val !== undefined) map.set(el.name.text, val);
        }
      }
    }
  }
  return map;
}

function collectStringConstants(
  file: string,
  sf: ts.SourceFile,
  exportCache: Map<string, Map<string, string>>,
): Map<string, string> {
  const map = new Map<string, string>();

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.importClause?.namedBindings) {
      if (!ts.isNamedImports(stmt.importClause.namedBindings)) continue;
      const target = resolveRelativeModuleFile(file, stmt.moduleSpecifier.text);
      if (!target) continue;
      const exported = collectExportedStringConstants(target, exportCache);
      for (const el of stmt.importClause.namedBindings.elements) {
        const importedName = (el.propertyName ?? el.name).text;
        const val = exported.get(importedName);
        if (val !== undefined) map.set(el.name.text, val);
      }
    }
  }

  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer || !isClassConstantInitializer(decl.initializer)) continue;
      const tokens = extractClassTokensFromExpr(decl.initializer, map);
      if (tokens.length > 0) map.set(decl.name.text, tokens.join(' '));
    }
  }

  const visitVars = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isClassConstantInitializer(node.initializer)
    ) {
      const tokens = extractClassTokensFromExpr(node.initializer, map);
      if (tokens.length > 0) map.set(node.name.text, tokens.join(' '));
    }
    ts.forEachChild(node, visitVars);
  };
  visitVars(sf);

  return map;
}

function extractClassTokensFromExpr(expr: ts.Expression, consts: ReadonlyMap<string, string>): string[] {
  const tokens: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      tokens.push(...node.text.split(/\s+/).filter(Boolean));
      return;
    }
    if (ts.isTemplateExpression(node)) {
      tokens.push(...node.head.text.split(/\s+/).filter(Boolean));
      for (const span of node.templateSpans) {
        visit(span.expression);
        tokens.push(...span.literal.text.split(/\s+/).filter(Boolean));
      }
      return;
    }
    if (ts.isIdentifier(node)) {
      const val = consts.get(node.text);
      if (val) tokens.push(...val.split(/\s+/).filter(Boolean));
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(expr);
  return tokens;
}

function isSub16FontClass(token: string): boolean {
  // Strip responsive or state prefixes (except pointer:coarse variants).
  if (token.includes('pointer:coarse')) return false;
  const base = token.split(':').pop() ?? token;
  if (base === 'text-xs' || base === 'text-sm') return true;
  const pxMatch = /^text-\[(\d+(?:\.\d+)?)px\]$/.exec(base);
  if (pxMatch) return Number(pxMatch[1]) < 16;
  return false;
}

function hasCoarse16Override(tokens: readonly string[]): boolean {
  return tokens.some((token) => {
    // Require the underscore after @media (`[@media_(pointer:coarse)]:...`) so
    // Tailwind emits `@media (pointer:coarse)` with a space that PostCSS parses
    // as a standard `@media` at-rule.
    if (!token.startsWith('[@media_(pointer:coarse)]:')) return false;
    const base = token.split(':').pop() ?? '';
    if (base === 'text-base' || base === 'text-lg') return true;
    const pxMatch = /^text-\[(\d+(?:\.\d+)?)px\]$/.exec(base);
    return pxMatch ? Number(pxMatch[1]) >= 16 : false;
  });
}

test('all focusable text inputs, textareas, and selects with sub-16px classes carry a coarse-pointer >= 16px override', () => {
  const files = collectTsxFiles(SRC_ROOT);
  const offences: string[] = [];
  const exportCache = new Map<string, Map<string, string>>();

  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const consts = collectStringConstants(file, sf, exportCache);

    const visit = (node: ts.Node): void => {
      if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
        const tag = node.tagName.getText(sf);
        if (tag === 'input' || tag === 'textarea' || tag === 'select') {
          let inputType = 'text';
          let classTokens: string[] = [];

          for (const prop of node.attributes.properties) {
            if (!ts.isJsxAttribute(prop)) continue;
            const attrName = prop.name.getText(sf);
            if (attrName === 'type' && prop.initializer && ts.isStringLiteral(prop.initializer)) {
              inputType = prop.initializer.text.toLowerCase();
            }
            if (attrName === 'className' && prop.initializer) {
              if (ts.isStringLiteral(prop.initializer)) {
                classTokens = prop.initializer.text.split(/\s+/).filter(Boolean);
              } else if (ts.isJsxExpression(prop.initializer) && prop.initializer.expression) {
                classTokens = extractClassTokensFromExpr(prop.initializer.expression, consts);
              }
            }
          }

          const skipNonText = tag === 'input' && NON_TEXT_INPUT_TYPES.has(inputType);
          if (!skipNonText && classTokens.some(isSub16FontClass) && !hasCoarse16Override(classTokens)) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            const rel = relative(SRC_ROOT, file).split(sep).join('/');
            offences.push(`${rel}:${line + 1} (<${tag}> has sub-16px font class without coarse-pointer >=16px override)`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(sf);
  }

  assert.deepEqual(offences, []);
});

test('the coarse-pointer font-size checks reject unguarded or malformed sub-16px classes', async () => {
  const unguarded = ['text-[13.5px]'];
  const malformed = ['text-[13.5px]', '[@media(pointer:coarse)]:text-[16px]'];
  const valid = ['text-[13.5px]', '[@media_(pointer:coarse)]:text-[16px]'];

  assert.equal(unguarded.some(isSub16FontClass), true);
  assert.equal(hasCoarse16Override(unguarded), false);
  assert.equal(hasCoarse16Override(malformed), false);
  assert.equal(hasCoarse16Override(valid), true);

  const compiled = await postcss([
    tailwindcss({
      ...tailwindConfig,
      content: [
        {
          raw: `<div class="${[...unguarded, ...malformed, ...valid].join(' ')}"></div>`,
          extension: 'html',
        },
      ],
    }),
  ]).process('@tailwind utilities;', { from: undefined });

  const phoneTouch: MediaEnv = { pointer: 'coarse', widthPx: 390 };
  assert.equal(computeFontSizePx(compiled.root, unguarded, phoneTouch), 13.5);
  assert.equal(computeFontSizePx(compiled.root, malformed, phoneTouch), 13.5);
  assert.equal(computeFontSizePx(compiled.root, valid, phoneTouch), 16);

  // Verify alias ('@/') imports and cn(...) constants are resolved by the AST scanner.
  const syntheticSource = [
    "import { WIDGET_SELECT } from '@/components/widget-toolbar';",
    "const LOCAL_CN = cn('h-7 text-[13px]', WIDGET_SELECT);",
  ].join('\n');
  const syntheticFile = join(SRC_ROOT, 'plugins-client', 'kanban', '__synthetic__.tsx');
  const syntheticSf = ts.createSourceFile(syntheticFile, syntheticSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const resolvedConsts = collectStringConstants(syntheticFile, syntheticSf, new Map());
  assert.ok(resolvedConsts.get('WIDGET_SELECT')?.includes('text-[11px]'));
  assert.ok(resolvedConsts.get('LOCAL_CN')?.includes('text-[13px]'));
});

test('company client stylesheet raises input and select font-size to >= 16px under coarse pointer only', () => {
  const companyFile = join(SRC_ROOT, 'plugins-client', 'company', 'client.tsx');
  const source = readFileSync(companyFile, 'utf8');
  const sf = ts.createSourceFile(companyFile, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let cssText: string | null = null;

  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === 'CSS' && decl.initializer) {
        if (ts.isNoSubstitutionTemplateLiteral(decl.initializer) || ts.isStringLiteral(decl.initializer)) {
          cssText = decl.initializer.text;
        }
      }
    }
  }
  assert.ok(cssText, 'expected const CSS stylesheet in plugins-client/company/client.tsx');

  const root = postcss.parse(cssText);
  const resolveControlFontPx = (tag: 'input' | 'select', inheritedPx: number, env: MediaEnv): number => {
    let px = inheritedPx;
    const targetSelector = `.timon-company ${tag}`;
    const visitNodes = (nodes: readonly ChildNode[]): void => {
      for (const node of nodes) {
        if (node.type === 'atrule') {
          const atRule = node as AtRule;
          if (atRule.name === 'media' && atRule.nodes && matchesMedia(atRule.params, env)) {
            visitNodes(atRule.nodes);
          }
          continue;
        }
        if (node.type !== 'rule') continue;
        const rule = node as Rule;
        if (!rule.selectors.some((s) => s.trim() === targetSelector)) continue;
        rule.walkDecls((decl) => {
          if (decl.prop === 'font' && decl.value.trim() === 'inherit') {
            px = inheritedPx;
          } else if (decl.prop === 'font-size') {
            const parsed = parseFontSizePx(decl.value);
            if (parsed !== null) px = parsed;
          }
        });
      }
    };
    visitNodes(root.nodes);
    return px;
  };

  const phoneTouch: MediaEnv = { pointer: 'coarse', widthPx: 390 };
  const desktopFine: MediaEnv = { pointer: 'fine', widthPx: 1280 };

  // Search box inherits 13px from .timon-company; editor controls inherit 12px from .co-editor label.
  assert.equal(resolveControlFontPx('input', 13, desktopFine), 13);
  assert.equal(resolveControlFontPx('input', 12, desktopFine), 12);
  assert.equal(resolveControlFontPx('select', 12, desktopFine), 12);
  assert.ok(resolveControlFontPx('input', 13, phoneTouch) >= 16);
  assert.ok(resolveControlFontPx('input', 12, phoneTouch) >= 16);
  assert.ok(resolveControlFontPx('select', 12, phoneTouch) >= 16);
});

