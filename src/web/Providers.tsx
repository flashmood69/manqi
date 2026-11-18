// App-wide providers, as the root route element so the real app and component tests (which
// render `routes` directly) get the same setup.

import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { Outlet } from 'react-router';
import { requestSync } from './offline/engine.ts';

export function Providers() {
  // One client per mounted app: tests never share a cache.
  const [client] = useState(() => {
    const queryClient: QueryClient = new QueryClient({
      defaultOptions: {
        // Errors are shown by the screens; a 4xx will not succeed on retry.
        queries: { retry: false, refetchOnWindowFocus: false },
        mutations: { retry: false },
      },
      // Any save, done or refused, may change the user's work: the sync engine pushes and pulls
      // the work package (B-82, B-83; nothing when it is not running). Not awaited.
      mutationCache: new MutationCache({ onSettled: () => requestSync() }),
    });
    return queryClient;
  });
  return (
    <QueryClientProvider client={client}>
      <Outlet />
    </QueryClientProvider>
  );
}
