import { createContext, useContext, useEffect, useId, useState } from 'react';
import type { ClaimAction, ClaimDetail } from '../../api/types';

export interface ClaimCtx {
  claim: ClaimDetail;
  can: (action: ClaimAction) => boolean;
  /**
   * Sends a change to the claim. The response replaces what's on screen. On a version conflict the
   * conflict dialog opens instead and nothing is overwritten. Resolves true when it was saved.
   */
  mutate: (
    path: string,
    body: object,
    opts?: { method?: 'POST' | 'PATCH'; done?: string; /** Return true when the error was shown in place. */ onError?: (e: unknown) => boolean },
  ) => Promise<boolean>;
  /** Forms report the version they were opened at, so the page can warn when the claim moves on underneath them. */
  registerForm: (id: string, version: number | null) => void;
}

export const ClaimContext = createContext<ClaimCtx | null>(null);

export function useClaim(): ClaimCtx {
  const c = useContext(ClaimContext);
  if (!c) throw new Error('useClaim outside ClaimContext');
  return c;
}

/**
 * The claim version a form was opened at. Saving sends this version, so if anyone changed the claim
 * since, the server refuses (409) rather than overwriting their change.
 */
export function useFormVersion(open: boolean): number {
  const { claim, registerForm } = useClaim();
  const id = useId();
  const [state, setState] = useState({ open, version: claim.version });
  if (open !== state.open) setState({ open, version: claim.version });
  const version = open ? state.version : claim.version;
  useEffect(() => {
    if (!open) return;
    registerForm(id, version);
    return () => registerForm(id, null);
  }, [open, version, id, registerForm]);
  return version;
}
