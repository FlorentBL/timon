import type { ReactNode } from 'react';
import { ConnectorActionsProvider } from '@/components/plugins-area/connectors/actions';

export default function ConnectorsLayout({ children }: { children: ReactNode }) {
  return <ConnectorActionsProvider>{children}</ConnectorActionsProvider>;
}
