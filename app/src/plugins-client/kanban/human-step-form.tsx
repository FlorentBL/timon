'use client';

/**
 * The form a person's step is closed with, drawn from its output contract:
 * a choice for an enum, a line or a text area for text, a number, a check box,
 * one line per item for a list (paths for a list of files). The same form is
 * the pipeline editor's preview of the step (`preview`: nothing can be typed)
 * and the board's form its assignee answers.
 */
import { useId, type ReactElement } from 'react';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { controlOf, verdictPasses, type HumanFormValues, type HumanVerdict } from './human-step-form-model';
import type { PipelineOutputField } from './pipeline-types';

/** The hint under a list field: what one line holds. */
const LINES_HINT: Partial<Record<PipelineOutputField['type'], string>> = {
  file_list: 'kanbanPipelines.humanForm.filesHint',
  link_list: 'kanbanPipelines.humanForm.linksHint',
  list: 'kanbanPipelines.humanForm.listHint',
};

function HumanField({ name, field, value, verdict, preview, error, onChange }: {
  name: string;
  field: PipelineOutputField;
  value: string | boolean | undefined;
  verdict: HumanVerdict | null;
  preview: boolean;
  error: string | null;
  onChange: (value: string | boolean) => void;
}): ReactElement {
  const id = useId();
  const control = controlOf(field);
  const text = typeof value === 'string' ? value : '';
  const ring = error ? 'ring-1 ring-destructive' : undefined;
  const label = (
    <span className="flex items-baseline gap-1.5 text-[12px] font-medium">
      <span>{name}</span>
      {!field.required && <span className="text-[11px] font-normal text-muted-foreground">{t('kanbanPipelines.humanForm.optional')}</span>}
      {verdict?.field === name && <span className="text-[11px] font-normal text-muted-foreground">{t('kanbanPipelines.humanForm.decides')}</span>}
    </span>
  );
  let body: ReactElement;
  switch (control) {
    case 'choice': {
      const values = field.type === 'enum' ? field.values : [];
      body = (
        <div role="radiogroup" aria-labelledby={id} className="flex flex-wrap gap-1.5">
          {values.map((option) => {
            const passes = verdictPasses(verdict, name, option);
            const chosen = text === option;
            return (
              <button key={option} type="button" role="radio" aria-checked={chosen} disabled={preview}
                data-human-choice={option} data-human-passes={passes === null ? undefined : String(passes)}
                onClick={() => onChange(option)}
                className={cn(
                  'flex flex-col items-start rounded-lg px-2.5 py-1.5 text-left text-[12.5px] transition-colors disabled:cursor-default',
                  chosen ? 'bg-primary/15 text-foreground ring-1 ring-primary' : 'bg-muted/60 hover:bg-muted',
                  ring,
                )}>
                <span className="font-medium">{option}</span>
                {passes !== null && (
                  <span className="text-[11px] text-muted-foreground">
                    {t(passes ? 'kanbanPipelines.humanForm.passes' : 'kanbanPipelines.humanForm.fails')}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      );
      return (
        <div data-human-field={name} data-human-control={control} className="flex flex-col gap-1">
          <span id={id}>{label}</span>
          {body}
          {error && <span role="alert" className="text-[11.5px] text-destructive">{error}</span>}
        </div>
      );
    }
    case 'check':
      return (
        <label data-human-field={name} data-human-control={control} className="flex items-center gap-2 text-[12.5px]">
          <input type="checkbox" checked={value === true} disabled={preview} onChange={(e) => onChange(e.target.checked)} />
          {label}
        </label>
      );
    case 'text':
    case 'lines':
      body = (
        <Textarea id={id} rows={control === 'text' ? 4 : 3} value={text} disabled={preview}
          placeholder={control === 'lines' ? t(LINES_HINT[field.type] ?? 'kanbanPipelines.humanForm.listHint') : undefined}
          onChange={(e) => onChange(e.target.value)} className={cn('text-[12.5px] md:text-[12.5px]', ring)} />
      );
      break;
    default:
      body = (
        <Input id={id} type={control === 'number' ? 'number' : 'text'} value={text} disabled={preview}
          inputMode={control === 'number' ? 'decimal' : undefined}
          onChange={(e) => onChange(e.target.value)} className={cn('h-8 text-[12.5px] md:text-[12.5px]', ring)} />
      );
  }
  return (
    <div data-human-field={name} data-human-control={control} className="flex flex-col gap-1">
      <label htmlFor={id}>{label}</label>
      {body}
      {error && <span role="alert" className="text-[11.5px] text-destructive">{error}</span>}
    </div>
  );
}

/**
 * The fields of a person's step. `errors`: a message by field name (what the
 * daemon refused, or a required field left empty). An empty contract says
 * that closing the step is the decision itself.
 */
export function HumanStepForm({ fields, verdict, values, onChange, preview = false, errors = {} }: {
  fields: Readonly<Record<string, PipelineOutputField>>;
  verdict: HumanVerdict | null;
  values: HumanFormValues;
  onChange?: (values: HumanFormValues) => void;
  preview?: boolean;
  errors?: Readonly<Record<string, string>>;
}): ReactElement {
  const entries = Object.entries(fields);
  return (
    <div data-human-form={preview ? 'preview' : 'answer'} className="flex flex-col gap-3">
      {entries.length === 0 && <p className="m-0 text-[12px] text-muted-foreground">{t('kanbanPipelines.humanForm.nothing')}</p>}
      {entries.map(([name, field]) => (
        <HumanField key={name} name={name} field={field} value={values[name]} verdict={verdict} preview={preview}
          error={errors[name] ?? null}
          onChange={(value) => onChange?.({ ...values, [name]: value })} />
      ))}
    </div>
  );
}
