/**
 * The workflow gallery and the builder are two separate loads: opening the
 * list must not fetch the builder's code (canvas, palette, settings, design
 * chat), and a direct link to a workflow still opens its builder.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

const ROOT = join(process.cwd(), 'src', 'plugins-client');
const read = (file: string) => readFileSync(file, 'utf8');

/** Files reached from `entry` through static imports and re-exports, within the workflows folder. */
function staticClosure(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = read(file);
    for (const match of source.matchAll(/^\s*(?:import|export)\s+(?!type\s)[\s\S]*?\bfrom\s+['"](\.[^'"]+)['"]/gm)) {
      const base = resolve(dirname(file), match[1]!);
      const found = ['.tsx', '.ts'].map((ext) => base + ext).find((candidate) => { try { read(candidate); return true; } catch { return false; } });
      if (found) queue.push(found);
    }
  }
  return seen;
}

test('the entry still routes the gallery, a workflow, its runs and a trace to their views', () => {
  const entry = read(join(ROOT, 'workflows.tsx'));
  assert.match(entry, /registerPage\(ctx, \{ route: '\/workflows', Component: WorkflowsPage \}\)/);
  assert.match(entry, /registerPage\(ctx, \{ route: '\/workflows\/\*', Component: WorkflowRoutePage \}\)/);
  assert.match(entry, /registerPage\(ctx, \{ route: '\/trace\/\*', Component: TraceRoutePage \}\)/);
  // A direct link to a workflow opens its builder, one instance per workflow (its draft stays its own).
  assert.match(entry, /return <WorkflowBuilder key=\{parts\[1\] \?\? ''\} slug=\{parts\[1\] \?\? ''\} \/>;/);
  assert.match(entry, /parts\[2\] === 'runs' && parts\[3\]\) return <WorkflowRunPage/);
});

test('the builder is loaded on its own, never with the gallery', () => {
  const entry = read(join(ROOT, 'workflows.tsx'));
  assert.match(entry, /const WorkflowBuilder = dynamic\(\(\) => import\('\.\/workflows\/builder'\)\.then\(\(m\) => m\.WorkflowBuilder\), \{ ssr: false \}\)/);
  assert.match(entry, /const WorkflowsPage = dynamic\(\(\) => import\('\.\/workflows\/page'\)\.then\(\(m\) => m\.WorkflowsPage\), \{ ssr: false \}\)/);
  const gallery = staticClosure(join(ROOT, 'workflows', 'page.tsx'));
  for (const heavy of ['builder.tsx', 'workflow-canvas.tsx', 'palette.tsx', 'node-settings.tsx', 'architect-chat.tsx', 'workspace.tsx']) {
    assert.ok(![...gallery].some((file) => file.endsWith(join('workflows', heavy))), `the gallery pulls ${heavy} in`);
  }
});
