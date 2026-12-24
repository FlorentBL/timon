/**
 * The form a person's step is closed with, made from its output contract
 * (`humanStepView` of the daemon's `human-step.ts`): one control per field,
 * chosen by the field's type, and the output the form hands over. Pure, so
 * the pipeline editor's preview and the board's form read the same rules.
 */
import type { PipelineOutputField } from './pipeline-types';

/** The control a field is filled with. */
export type HumanFieldControl = 'choice' | 'line' | 'text' | 'number' | 'check' | 'lines';

export function controlOf(field: PipelineOutputField): HumanFieldControl {
  switch (field.type) {
    case 'enum': return 'choice';
    case 'markdown': return 'text';
    case 'number': return 'number';
    case 'boolean': return 'check';
    case 'list':
    case 'file_list':
    case 'link_list': return 'lines';
    default: return 'line';
  }
}

/** What the person typed or chose, by field: the controls' raw values. */
export type HumanFormValues = Record<string, string | boolean>;

/** Each line of a list control, trimmed, empty ones dropped. */
export function linesOf(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/**
 * The output the form hands over, and the fields it cannot send yet: a
 * required field left empty, a number that is not one. An empty optional
 * field is left out; a check box always says true or false. The daemon checks
 * the rest of the contract (a sha's shape, a URL) and names what it refuses.
 */
export function formOutput(
  fields: Readonly<Record<string, PipelineOutputField>>, values: HumanFormValues,
): { output: Record<string, unknown>; missing: string[]; invalid: string[] } {
  const output: Record<string, unknown> = {};
  const missing: string[] = [];
  const invalid: string[] = [];
  for (const [name, field] of Object.entries(fields)) {
    const raw = values[name];
    const control = controlOf(field);
    if (control === 'check') {
      output[name] = raw === true;
      continue;
    }
    const text = typeof raw === 'string' ? raw : '';
    if (control === 'lines') {
      const items = linesOf(text);
      if (items.length) output[name] = items;
      else if (field.required) missing.push(name);
      continue;
    }
    if (text.trim() === '') {
      if (field.required) missing.push(name);
      continue;
    }
    if (control === 'number') {
      const n = Number(text);
      if (Number.isFinite(n)) output[name] = n;
      else invalid.push(name);
      continue;
    }
    output[name] = control === 'text' ? text : text.trim();
  }
  return { output, missing, invalid };
}

/** The field a step's verdict proof reads, and the value that passes. */
export type HumanVerdict = { field: string; passes: string };

/** Does choosing `value` on the verdict field pass the step? Null on any other field. */
export function verdictPasses(verdict: HumanVerdict | null, field: string, value: string): boolean | null {
  if (!verdict || verdict.field !== field || !value) return null;
  return value === verdict.passes;
}
