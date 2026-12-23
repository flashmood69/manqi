// The signed-in user in the browser. RequireSession guards the app shell: it asks the server
// who is signed in (GET /api/v1/auth/me) and sends everyone else to /login, remembering where
// they wanted to go. The server enforces every permission itself; this only routes the UI.
//
// Device hygiene (ARCHITECTURE §9, §10, DECISIONS B-86):
// - Signing out wipes the offline store; with changes not sent yet, the user confirms first.
// - When a session starts and the store belongs to someone else, it is wiped (nothing unsent) or
//   the new user decides (unsent changes): those are never sent with another account.
// - Without a connection, the app opens as the stored user when their work package was pulled
//   within the longest session (14 days); when the connection is back, the server is asked again.

import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { can } from '../shared/domain/permissions.ts';
import { t } from '../shared/i18n/index.ts';
import type { SessionUser } from '../shared/schemas/auth.ts';
import { DeviceOwnerScreen, SignOutDialog } from './features/sync/DeviceDialogs.tsx';
import { applyAccountLanguage, forgetAccountLanguage } from './lib/language.ts';
import { useLiveEvents } from './lib/live-events.ts';
import { endPendingLogout, endSession } from './lib/pending-logout.ts';
import { loginPath } from './lib/redirect.ts';
import { type DeviceState, readDevice, wipeDevice } from './offline/device.ts';
import { deviceDecision, offlineStartAllowed } from './offline/device-rules.ts';
import { onStoreChange, startSync } from './offline/engine.ts';
import { OFFLINE_KEY } from './offline/useWorkPackage.ts';
import { dropPushAtSignOut, relinkPush } from './push/client.ts';

type Session = {
  user: SessionUser;
  /** Opened from the device without reaching the server (B-86). */
  offline: boolean;
  signOut: () => Promise<void>;
};

const SessionContext = createContext<Session | null>(null);

/** The signed-in user; only inside RequireSession. */
export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession() is used outside <RequireSession>');
  return session;
}

/** The server could not be reached at all (no answer, not an error answer). */
export class SessionUnreachable extends Error {}

/**
 * The signed-in user, with the UI switched to their language (B-114); null when signed out;
 * throws on network or server errors.
 */
export async function fetchSessionUser(): Promise<SessionUser | null> {
  let res: Response;
  try {
    res = await fetch('/api/v1/auth/me');
  } catch {
    throw new SessionUnreachable('GET /api/v1/auth/me: no answer');
  }
  if (res.status === 401) {
    forgetAccountLanguage();
    return null;
  }
  if (!res.ok) throw new Error(`GET /api/v1/auth/me: ${res.status}`);
  const { user } = (await res.json()) as { user: SessionUser };
  await applyAccountLanguage(user.locale ?? null);
  return user;
}

/** The store, or null where IndexedDB cannot be used (then there is nothing to check). */
async function deviceOrNull(): Promise<DeviceState | null> {
  try {
    return await readDevice();
  } catch {
    return null;
  }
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
    const stop = startSync(user.id);
    return () => {
      stop();
      unsubscribe();
    };
  }, [mayWorkOffline, queryClient, user.id]);
  return null;
}

type State =
  | { kind: 'loading' }
  | { kind: 'signed_out' }
  | { kind: 'error' }
  | { kind: 'signed_in'; user: SessionUser; offline: boolean };

/** Whose store this is, for a session that just started. */
type DeviceCheck =
  | { kind: 'checking' }
  | { kind: 'ready' }
  | { kind: 'ask'; ownerName: string; unsent: number };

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
  const [device, setDevice] = useState<DeviceCheck>({ kind: 'checking' });
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // A sign-out made offline ends its server session first (B-86).
      await endPendingLogout();
      let next: State;
      try {
        const user = await fetchSessionUser();
        next = user ? { kind: 'signed_in', user, offline: false } : { kind: 'signed_out' };
      } catch (err) {
        next = { kind: 'error' };
        if (err instanceof SessionUnreachable) {
          const stored = await deviceOrNull();
          if (
            stored?.owner &&
            offlineStartAllowed(stored, new Date()) &&
            can(stored.owner, 'sync.use')
          ) {
            next = { kind: 'signed_in', user: stored.owner, offline: true };
          }
        }
      }
      if (!cancelled) setState(next);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const signedInId = state.kind === 'signed_in' ? state.user.id : null;
  const offline = state.kind === 'signed_in' && state.offline;

  // Whose store is this? Checked whenever a (new) user's session is confirmed by the server.
  useEffect(() => {
    if (signedInId === null) return;
    if (offline) {
      // Opened from the store: it is the stored user's own.
      setDevice({ kind: 'ready' });
      return;
    }
    let cancelled = false;
    setDevice({ kind: 'checking' });
    void (async () => {
      const stored = await deviceOrNull();
      const decision = stored ? deviceDecision(stored, signedInId) : 'keep';
      if (decision === 'wipe') await wipeDevice().catch(() => undefined);
      if (cancelled) return;
      setDevice(
        decision === 'ask' && stored
          ? {
              kind: 'ask',
              ownerName: stored.owner?.name ?? '',
              unsent: stored.pending + stored.rejected,
            }
          : { kind: 'ready' },
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [signedInId, offline]);

  // Opened offline: when the connection is back, the server says who is signed in.
  useEffect(() => {
    if (!offline) return;
    const recheck = () => {
      fetchSessionUser().then(
        (user) =>
          setState(user ? { kind: 'signed_in', user, offline: false } : { kind: 'signed_out' }),
        () => undefined,
      );
    };
    window.addEventListener('online', recheck);
    return () => window.removeEventListener('online', recheck);
  }, [offline]);

  const leave = useCallback(
    async (wipe: boolean) => {
      setBusy(true);
      // The next user of this device must not get this user's push notifications (B-68).
      await dropPushAtSignOut();
      // Nothing of this user's work stays on the device (§10), unless it is another user's
      // unsent changes, kept for them to send (B-86).
      if (wipe) await wipeDevice().catch(() => undefined);
      // Even if the server cannot be reached, the user asked to leave: show the sign-in page.
      await endSession();
      setBusy(false);
      setConfirming(false);
      navigate('/login', { replace: true });
    },
    [navigate],
  );

  const signOut = useCallback(async () => {
    const stored = await deviceOrNull();
    const unsent = stored ? stored.pending + stored.rejected : 0;
    if (unsent > 0 && stored?.owner_id === signedInId) setConfirming(true);
    else await leave(true);
  }, [leave, signedInId]);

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
  if (device.kind === 'checking') {
    return <p className="p-6 text-muted-foreground">{t('session.loading')}</p>;
  }
  if (device.kind === 'ask') {
    return (
      <DeviceOwnerScreen
        ownerName={device.ownerName}
        unsent={device.unsent}
        busy={busy}
        onRemove={() => {
          setBusy(true);
          void wipeDevice()
            .catch(() => undefined)
            .then(() => {
              setBusy(false);
              setDevice({ kind: 'ready' });
            });
        }}
        onSignOut={() => void leave(false)}
      />
    );
  }
  return (
    <SessionContext.Provider value={{ user: state.user, offline: state.offline, signOut }}>
      {!state.offline && <LiveEvents userId={state.user.id} />}
      <OfflineSync key={state.user.id} user={state.user} />
      {children}
      {confirming && (
        <SignOutDialog
          busy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void leave(true)}
        />
      )}
    </SessionContext.Provider>
  );
}
