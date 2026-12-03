import { useEffect, useRef } from 'react';
import {
  isServerAuthOff,
  LOGIN_ENDED_EVENT,
  LOGIN_RENEWED_EVENT,
  startRenewalTimer,
} from '@/lib/auth-renewal';
import { getRefreshToken, REFRESH_TOKEN_KEY } from '@/lib/auth-storage';

interface UseLoginRenewalOptions {
  /** React to the two login events, and to other tabs that change the login. */
  listen: boolean;
  /** Run the timer that renews the login early. */
  runTimer: boolean;
  /** The server no longer accepts the login, or another tab removed it. */
  onEnded?: () => void;
  /**
   * The login was renewed, or another tab stored new tokens. `isSignIn` is true
   * if another tab stored them while there was no login.
   */
  onRenewed?: (isSignIn: boolean) => void;
}

/**
 * Keeps the signed-in session active while the component is mounted.
 * The callbacks may change on every render without restarting anything.
 */
export function useLoginRenewal({
  listen,
  runTimer,
  onEnded,
  onRenewed,
}: UseLoginRenewalOptions): void {
  const callbacks = useRef({ onEnded, onRenewed });
  useEffect(() => {
    callbacks.current = { onEnded, onRenewed };
  });

  // Before the timer effect, so that the timer's first check is heard.
  useEffect(() => {
    if (!listen) return;

    const handleEnded = () => callbacks.current.onEnded?.();
    const handleRenewed = () => callbacks.current.onRenewed?.(false);
    /** The browser sends this only for changes that other tabs made. */
    const handleStorage = (event: StorageEvent) => {
      if (event.storageArea !== localStorage) return;
      // The key is null when a tab cleared all of the storage.
      if (event.key !== REFRESH_TOKEN_KEY && event.key !== null) return;

      if (event.newValue === null && !isServerAuthOff()) handleEnded();
      // Also after a removal: someone may have signed in again before this tab heard of it.
      if (getRefreshToken()) {
        callbacks.current.onRenewed?.(event.oldValue === null && event.newValue !== null);
      }
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener(LOGIN_ENDED_EVENT, handleEnded);
    window.addEventListener(LOGIN_RENEWED_EVENT, handleRenewed);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(LOGIN_ENDED_EVENT, handleEnded);
      window.removeEventListener(LOGIN_RENEWED_EVENT, handleRenewed);
    };
  }, [listen]);

  useEffect(() => {
    if (!runTimer) return;
    return startRenewalTimer();
  }, [runTimer]);
}

/**
 * The login page URL that leads back to the current page, or null if this is
 * the login page.
 */
export function loginUrlForCurrentPage(): string | null {
  const { pathname, search } = window.location;
  if (pathname === '/login' || pathname === '/login/') return null;
  return `/login?redirect=${encodeURIComponent(pathname + search)}`;
}
