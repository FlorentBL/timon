'use client';

import { SecretsClient } from './secrets-page';

export function SecretsPage(): React.ReactElement {
  return (
    <div className="relative z-[1] h-full overflow-auto px-7 pt-8 pb-10">
      <SecretsClient />
    </div>
  );
}
