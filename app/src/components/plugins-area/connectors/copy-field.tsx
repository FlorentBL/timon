'use client';

/** A value to take away, with its copy picto inside the field. */
import type { ReactElement } from 'react';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { copyToClipboard } from '@/lib/clipboard';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

export function CopyField({ value, label, code = false }: {
  value: string;
  /** What the value is, for the field and its picto. */
  label: string;
  /** A command or an address a program reads: set in the code font. */
  code?: boolean;
}): ReactElement {
  const copy = async (): Promise<void> => {
    if (await copyToClipboard(value)) toast.success(t('connectorsSpace.copied'));
    else toast.error(t('connectorsSpace.copyFailed'));
  };
  return (
    <div className="relative min-w-0">
      <Input
        readOnly
        value={value}
        aria-label={label}
        onFocus={(event) => event.target.select()}
        className={cn('pr-11', code && 'font-mono text-[12.5px]' /* code-font: a command or an address */)}
      />
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="absolute right-1 top-1/2 h-7 w-7 -translate-y-1/2"
        title={t('connectorsSpace.copy')}
        aria-label={t('connectorsSpace.copyNamed', { name: label })}
        onClick={() => void copy()}
      >
        <Copy className="h-3.5 w-3.5" aria-hidden />
      </Button>
    </div>
  );
}
