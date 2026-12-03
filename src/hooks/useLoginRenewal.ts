import { useEffect, useRef } from 'react';
import { LOGIN_ENDED_EVENT, LOGIN_RENEWED_EVENT, startRenewalTimer } from '@/lib/auth-renewal';

interface UseLoginRenewalOptions {
  /** React to the two login events. */
  listen: boolean;
  /** Run the timer that renews the login early. */
  runTimer: boolean;
  /** The server no longer accepts the login. */
  onEnded?: () => void;
  /** The login was renewed. */
  onRenewed?: () => void;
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
    const handleRenewed = () => callbacks.current.onRenewed?.();
    window.addEventListener(LOGIN_ENDED_EVENT, handleEnded);
    window.addEventListener(LOGIN_RENEWED_EVENT, handleRenewed);
    return () => {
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
