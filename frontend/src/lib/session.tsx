import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { api, ApiError, setUnauthorizedHandler } from '../api/client';
import type { MeResponse, Organisation, Role, SessionUser } from '../api/types';
import { closeSocket } from './realtime';

interface Session {
  user: SessionUser;
  org: Organisation;
  /** The signed-in user's timezone: every date and time on screen is shown in it. */
  tz: string;
  currency: string;
  is: (...roles: Role[]) => boolean;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}

export const meQueryKey = ['me'] as const;

export function useMe() {
  return useQuery({
    queryKey: meQueryKey,
    queryFn: async () => {
      try {
        return await api<MeResponse>('/me');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/**
 * Forget the signed-in user in this tab: close the live connection, show the sign-in page and drop
 * every cached response, so the next person to sign in never sees the previous person's data.
 */
function endSession(qc: QueryClient) {
  closeSocket();
  // Mark "signed out" on the query the app is watching first. Clearing the whole cache before this
  // would remove that query, leaving the app subscribed to a dead copy and still showing the old
  // user until the page was reloaded.
  qc.setQueryData(meQueryKey, null);
  qc.removeQueries({ predicate: (q) => q.queryKey[0] !== meQueryKey[0] });
  qc.getMutationCache().clear();
}

export function SessionProvider({ me, children }: { me: MeResponse; children: ReactNode }) {
  const qc = useQueryClient();
  useEffect(() => {
    setUnauthorizedHandler(() => endSession(qc));
  }, [qc]);
  const value: Session = {
    user: me.user,
    org: me.organisation,
    tz: me.user.timezone,
    currency: me.organisation.currency,
    is: (...roles) => roles.includes(me.user.role),
    signOut: async () => {
      await api('/auth/logout', { method: 'POST' }).catch(() => {});
      endSession(qc);
    },
  };
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export const ROLE_LABEL: Record<Role, string> = { handler: 'Handler', adjuster: 'Adjuster', admin: 'Admin' };
