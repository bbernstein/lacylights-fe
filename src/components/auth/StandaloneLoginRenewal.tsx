'use client';

import { useEffect, useRef } from 'react';
import { ApolloError, useApolloClient } from '@apollo/client';
import { useRouter } from 'next/navigation';
import { CHECK_DEVICE_AUTHORIZATION } from '@/graphql/auth';
import { loginUrlForCurrentPage, useLoginRenewal } from '@/hooks/useLoginRenewal';
import { RENEWAL_CHECK_MS } from '@/lib/auth-renewal';
import { setDeviceAuthCookie } from '@/lib/auth-storage';
import { getOrCreateDeviceId } from '@/lib/device';

/**
 * Keeps signed-in sessions active on pages that have no AuthProvider.
 * When the login ends, an approved device stays on the page. Any other browser
 * goes to the login page. Either way, the old user's data is removed.
 * Renders nothing.
 */
export default function StandaloneLoginRenewal() {
  const apolloClient = useApolloClient();
  const router = useRouter();

  /** Counts changes of the login. Only the latest one may act. */
  const lastChange = useRef(0);
  /** Whether the login ended and it is not yet clear what comes next. */
  const endPending = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // When the page is left, nothing may act for it later. The old data must
  // still go.
  useEffect(
    () => () => {
      lastChange.current += 1;
      clearTimeout(retryTimer.current);
      if (endPending.current) apolloClient.clearStore().catch(() => {});
    },
    [apolloClient]
  );

  const isDeviceApproved = async (): Promise<boolean> => {
    try {
      const { data } = await apolloClient.query({
        query: CHECK_DEVICE_AUTHORIZATION,
        variables: { fingerprint: getOrCreateDeviceId() },
        fetchPolicy: 'network-only',
      });
      return data?.checkDeviceAuthorization?.isAuthorized === true;
    } catch {
      return false;
    }
  };

  /** Removes the old user's data and loads the page's data again. */
  const reloadData = async () => {
    const thisChange = lastChange.current;
    try {
      await apolloClient.resetStore();
    } catch (error) {
      // Each component shows its own error. After network trouble, try again
      // later, or the page would keep showing the old data until it is reloaded.
      if (!(error instanceof ApolloError && error.networkError)) return;
      if (lastChange.current !== thisChange) return;
      retryTimer.current = setTimeout(reloadData, RENEWAL_CHECK_MS);
    }
  };

  const handleEnded = async () => {
    const thisChange = ++lastChange.current;
    clearTimeout(retryTimer.current);
    endPending.current = true;

    const approved = await isDeviceApproved();
    if (lastChange.current !== thisChange) return;
    endPending.current = false;

    if (approved) {
      setDeviceAuthCookie();
      await reloadData();
      return;
    }
    try {
      await apolloClient.clearStore();
    } catch {
      // Ignore errors - the data is removed first
    }
    if (lastChange.current !== thisChange) return;
    const loginUrl = loginUrlForCurrentPage();
    if (loginUrl) router.push(loginUrl);
  };

  const handleRenewed = async (isSignIn: boolean) => {
    // A normal renewal changes nothing on the page.
    if (!endPending.current && !isSignIn) return;

    // Someone signed in elsewhere, maybe while we asked about the device. Stay here.
    lastChange.current += 1;
    clearTimeout(retryTimer.current);
    endPending.current = false;
    await reloadData();
  };

  useLoginRenewal({
    listen: true,
    runTimer: true,
    onEnded: handleEnded,
    onRenewed: handleRenewed,
  });

  return null;
}
