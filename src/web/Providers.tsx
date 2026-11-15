// App-wide providers, as the root route element so the real app and component tests (which
// render `routes` directly) get the same setup.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { Outlet } from 'react-router';

export function Providers() {
  // One client per mounted app: tests never share a cache.
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          // Errors are shown by the screens; a 4xx will not succeed on retry.
          queries: { retry: false, refetchOnWindowFocus: false },
          mutations: { retry: false },
        },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <Outlet />
    </QueryClientProvider>
  );
}
