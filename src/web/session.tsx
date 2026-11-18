// The signed-in user in the browser. RequireSession guards the app shell: it asks the server
// who is signed in (GET /api/v1/auth/me) and sends everyone else to /login, remembering where
// they wanted to go. The server enforces every permission itself; this only routes the UI.

import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { can } from '../shared/domain/permissions.ts';
import { t } from '../shared/i18n/index.ts';
import type { SessionUser } from '../shared/schemas/auth.ts';
import { useLiveEvents } from './lib/live-events.ts';
import { loginPath } from './lib/redirect.ts';
import { onStoreChange, startSync } from './offline/engine.ts';
import { OFFLINE_KEY } from './offline/useWorkPackage.ts';
import { dropPushAtSignOut, relinkPush } from './push/client.ts';

type Session = { user: SessionUser; signOut: () => Promise<void> };

const SessionContext = createContext<Session | null>(null);

/** The signed-in user; only inside RequireSession. */
export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession() is used outside <RequireSession>');
  return session;
}

/** The signed-in user, null when signed out; throws on network or server errors. */
export async function fetchSessionUser(): Promise<SessionUser | null> {
  const res = await fetch('/api/v1/auth/me');
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`GET /api/v1/auth/me: ${res.status}`);
  return ((await res.json()) as { user: SessionUser }).user;
}

/**
 * Real-time updates for signed-in users only (ARCHITECTURE §13), and this browser's push
 * subscription linked to the new session if this user turned push on here (B-68).
 */
function LiveEvents({ userId }: { userId: string }) {
  useLiveEvents();
  useEffect(() => {
    void relinkPush(userId);
  }, [userId]);
  return null;
}

/**
 * The offline sync engine for users who may work offline (ARCHITECTURE §10, B-83): started
 * with the session, stopped when it ends. Changes to the store refresh the technician screens.
 */
function OfflineSync({ user }: { user: SessionUser }) {
  const queryClient = useQueryClient();
  const mayWorkOffline = can(user, 'sync.use');
  useEffect(() => {
    if (!mayWorkOffline) return;
    const unsubscribe = onStoreChange(() => {
      void queryClient.invalidateQueries({ queryKey: OFFLINE_KEY });
    });
    const stop = startSync();
    return () => {
      stop();
      unsubscribe();
    };
  }, [mayWorkOffline, queryClient]);
  return null;
}

type State =
  | { kind: 'loading' }
  | { kind: 'signed_out' }
  | { kind: 'error' }
  | { kind: 'signed_in'; user: SessionUser };

/**
 * Renders `children` for a signed-in user. Signed out: the sign-in page (remembering where the
 * user was), or `signedOut` when given (the public form of a scanned label, B-27), which is also
 * shown when the session cannot be checked.
 */
export function RequireSession({
  children,
  signedOut,
}: {
  children: ReactNode;
  signedOut?: ReactNode;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    fetchSessionUser().then(
      (user) => {
        if (!cancelled) setState(user ? { kind: 'signed_in', user } : { kind: 'signed_out' });
      },
      () => {
        if (!cancelled) setState({ kind: 'error' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const signOut = useCallback(async () => {
    // The next user of this device must not get this user's push notifications (B-68).
    await dropPushAtSignOut();
    // Even if the request fails, the user asked to leave: show the sign-in page.
    await fetch('/api/v1/auth/logout', { method: 'POST' }).catch(() => undefined);
    navigate('/login', { replace: true });
  }, [navigate]);

  if (state.kind === 'loading') {
    return <p className="p-6 text-muted-foreground">{t('session.loading')}</p>;
  }
  // Behind a proxy that publishes only the request portal (B-27), /auth/me is blocked and
  // answers with the proxy's error: the visitor cannot be signed in here, so show the public page.
  if (state.kind === 'error' && signedOut !== undefined) return signedOut;
  if (state.kind === 'error') {
    return (
      <p role="alert" className="p-6 text-destructive">
        {t('login.error.generic')}
      </p>
    );
  }
  if (state.kind === 'signed_out') {
    if (signedOut !== undefined) return signedOut;
    const here = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to={loginPath(here)} replace />;
  }
  // A temporary password must be changed first (B-21); the server refuses everything else.
  if (state.user.is_password_temporary) return <Navigate to="/change-password" replace />;
  return (
    <SessionContext.Provider value={{ user: state.user, signOut }}>
      <LiveEvents userId={state.user.id} />
      <OfflineSync key={state.user.id} user={state.user} />
      {children}
    </SessionContext.Provider>
  );
}
