'use client';

import { useApolloClient } from '@apollo/client';
import { useRouter } from 'next/navigation';
import { CHECK_DEVICE_AUTHORIZATION } from '@/graphql/auth';
import { loginUrlForCurrentPage, useLoginRenewal } from '@/hooks/useLoginRenewal';
import { getOrCreateDeviceId } from '@/lib/device';

/**
 * Keeps signed-in sessions active on pages that have no AuthProvider.
 * When the login ends, an approved device stays on the page. Any other browser
 * goes to the login page. Renders nothing.
 */
export default function StandaloneLoginRenewal() {
  const apolloClient = useApolloClient();
  const router = useRouter();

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

  const handleEnded = async () => {
    if (await isDeviceApproved()) return;
    const loginUrl = loginUrlForCurrentPage();
    if (loginUrl) router.push(loginUrl);
  };

  useLoginRenewal({ listen: true, runTimer: true, onEnded: handleEnded });

  return null;
}
