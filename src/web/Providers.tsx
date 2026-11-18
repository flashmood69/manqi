// App-wide providers, as the root route element so the real app and component tests (which
// render `routes` directly) get the same setup.

import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { Outlet } from 'react-router';
import { OFFLINE_KEY } from './offline/useWorkPackage.ts';

export function Providers() {
  // One client per mounted app: tests never share a cache.
  const [client] = useState(() => {
    const queryClient: QueryClient = new QueryClient({
      defaultOptions: {
        // Errors are shown by the screens; a 4xx will not succeed on retry.
        queries: { retry: false, refetchOnWindowFocus: false },
        mutations: { retry: false },
      },
      // Any save, done or refused, may change the user's work: the technician screens on
      // display pull their package again (B-82). Screens not on display do nothing.
      mutationCache: new MutationCache({
        // Not awaited: the save is done when the server answered, as before (B-82).
        onSettled: () => {
          void queryClient.invalidateQueries({ queryKey: OFFLINE_KEY });
        },
      }),
    });
    return queryClient;
  });
  return (
    <QueryClientProvider client={client}>
      <Outlet />
    </QueryClientProvider>
  );
}
