/**
 * The legacy `ctx.pipelines` is deprecated in the SDK: Kanban pipelines
 * replace it. TypeScript only attaches a `@deprecated` tag to a declaration
 * (an alias, a property), never to a member of a string-literal union, so the
 * legacy permissions and event kinds live in named aliases and the event map
 * spells their properties out. This test proves the tags are where an editor
 * reads them, and that the accepted strings and handler types did not change.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import type { Assert, Equals } from '../type-equality.js';
import type { PluginLegacyPipelinePermission, PluginPermission } from './sdk-contract/permissions.js';
import type {
  PluginAutomationEventKind, PluginAutomationEventMap, PluginLegacyPipelineEventKind,
  PluginPipelineEvent, PluginPipelineRunStartedEvent,
} from './sdk-contract/automation.js';

// Same strings and handler types as before the aliases.
type _LegacyPermissions = Assert<Equals<PluginLegacyPipelinePermission, 'pipelines:read' | 'pipelines:write' | 'pipelines:run'>>;
type _LegacyPermissionsAccepted = Assert<Equals<Extract<PluginPermission, `pipelines:${string}`>, PluginLegacyPipelinePermission>>;
type _LegacyKinds = Assert<Equals<Extract<PluginAutomationEventKind, `pipeline_${string}`>, PluginLegacyPipelineEventKind>>;
type _MapKeys = Assert<Equals<keyof PluginAutomationEventMap, PluginAutomationEventKind>>;
type _Created = Assert<Equals<PluginAutomationEventMap['pipeline_created'], PluginPipelineEvent>>;
type _RunStarted = Assert<Equals<PluginAutomationEventMap['pipeline_run_started'], PluginPipelineRunStartedEvent>>;

const CONTRACT = join(import.meta.dirname, '..', '..', '..', 'packages', 'sdk', 'src', 'contract');
const parse = (name: string): ts.SourceFile =>
  ts.createSourceFile(name, readFileSync(join(CONTRACT, name), 'utf8'), ts.ScriptTarget.Latest, true);

function alias(file: ts.SourceFile, name: string): ts.TypeAliasDeclaration {
  const found = file.statements.find((s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === name);
  assert.ok(found, `${name} is declared in ${file.fileName}`);
  return found;
}

const deprecation = (node: ts.Node): string => {
  const tag = ts.getJSDocDeprecatedTag(node);
  assert.ok(tag, 'carries @deprecated');
  return ts.getTextOfJSDocComment(tag.comment) ?? '';
};

test('the legacy pipeline permissions carry their deprecation on a declaration', () => {
  const text = deprecation(alias(parse('permissions.ts'), 'PluginLegacyPipelinePermission'));
  assert.match(text, /ctx\.kanban\.pipelines/);
});

test('the legacy pipeline event kinds and each event-map property carry their deprecation', () => {
  const file = parse('automation.ts');
  assert.match(deprecation(alias(file, 'PluginLegacyPipelineEventKind')), /ctx\.kanban\.pipelines/);

  const map = alias(file, 'PluginAutomationEventMap').type;
  assert.ok(ts.isIntersectionTypeNode(map), 'the event map spells the legacy kinds out');
  const props = new Map<string, ts.PropertySignature>();
  for (const part of map.types) {
    if (!ts.isTypeLiteralNode(part)) continue;
    for (const m of part.members) if (ts.isPropertySignature(m) && ts.isIdentifier(m.name)) props.set(m.name.text, m);
  }
  for (const kind of ['pipeline_created', 'pipeline_updated', 'pipeline_deleted', 'pipeline_run_started']) {
    const prop = props.get(kind);
    assert.ok(prop, `${kind} is an explicit property`);
    assert.match(deprecation(prop), /Kanban pipeline|ctx\.kanban\.pipelines/, kind);
  }
});
