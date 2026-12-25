'use client';

/**
 * "Back to the workflow" on the Pipelines page, when a workflow's Pipeline
 * block sent the person there (`?return=`). Nothing otherwise: the page keeps
 * its own way back to the Kanban.
 */
import { useEffect, useState, type ReactElement } from 'react';
import Link from 'next/link';
import { Workflow } from 'lucide-react';
import { t } from '@/lib/i18n';
import { workflowReturnOf } from './pipeline-block-model';

export function WorkflowReturnLink(): ReactElement | null {
  const [href, setHref] = useState<string | null>(null);
  useEffect(() => { setHref(workflowReturnOf(window.location.search)); }, []);
  if (!href) return null;
  return (
    <Link href={href} data-workflow-return="" className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary/10 px-2.5 text-[12.5px] font-medium text-primary transition-colors hover:bg-primary/15">
      <Workflow className="size-3.5" aria-hidden />{t('workflows.pipelineBlock.backToWorkflow')}
    </Link>
  );
}
