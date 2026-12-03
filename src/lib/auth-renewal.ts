/**
 * Keeps a signed-in session active by renewing its tokens before they expire.
 *
 * The request does not go through Apollo, so Apollo's links can call
 * `renewLogin()` without waiting on themselves.
 */

import { print } from 'graphql';
import { REFRESH_TOKEN } from '@/graphql/auth';
import {
  clearTokens,
  getAccessToken,
  getRefreshToken,
  getTokenReceivedAt,
  storeTokens,
} from '@/lib/auth-storage';
import { ensureRuntimeConfig, getGraphQLUrl } from '@/lib/runtime-config';

/**
 * - `renewed`: the stored tokens are new (from this call or another tab).
 * - `ended`: the server no longer accepts this login. It was cleared.
 * - `unavailable`: no clear answer. The login is kept and tried again later.
 * - `none`: there is nothing to renew.
 */
export type RenewalOutcome = 'renewed' | 'ended' | 'unavailable' | 'none';

/** Window event: this page stored new tokens. */
export const LOGIN_RENEWED_EVENT = 'login-renewed';
/** Window event: this page cleared a login that the server no longer accepts. */
export const LOGIN_ENDED_EVENT = 'login-ended';

/** How long one `renewLogin()` call may take before it gives up. */
export const RENEWAL_TIMEOUT_MS = 10_000;
/** How often the timer checks whether a renewal is due. */
export const RENEWAL_CHECK_MS = 15_000;

/** Token lifetime to assume when the token cannot be read. */
const DEFAULT_LIFETIME_MS = 15 * 60 * 1000;

const AUTH_OFF_MESSAGE = 'authentication is not enabled';

/** The only server answers that mean the login is over. */
const ENDED_MESSAGES = new Set([
  'invalid token',
  'token has expired',
  'invalid token type',
  'session not found',
  'session has expired',
  'user not found',
]);

interface RenewalAnswer {
  data?: { refreshToken?: { accessToken?: string; refreshToken?: string } | null } | null;
  errors?: Array<{ message: string }>;
}

let serverAuthOff = false;
/** The refresh token of the last failed renewal, so the next check tries again. */
let retryToken: string | null = null;
/** The renewal that is running now. Calls made meanwhile share it. */
let inFlight: Promise<RenewalOutcome> | null = null;

/** Tells `isRenewalDue()` whether the server has auth off. */
export function setServerAuthOff(off: boolean): void {
  serverAuthOff = off;
}

/** Whether the server is known to have auth off. */
export function isServerAuthOff(): boolean {
  return serverAuthOff;
}

/**
 * Reads the lifetime from the token itself (`exp - iat`). Both times come from
 * the server, so a wrong browser clock does not matter.
 */
function getLifetimeMs(accessToken: string): number {
  try {
    const base64 = accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    const { iat, exp } = JSON.parse(atob(padded));
    const lifetimeMs = (exp - iat) * 1000;
    return Number.isFinite(lifetimeMs) && lifetimeMs > 0 ? lifetimeMs : DEFAULT_LIFETIME_MS;
  } catch {
    return DEFAULT_LIFETIME_MS;
  }
}

/** Whether the login should be renewed now. */
export function isRenewalDue(): boolean {
  const refreshToken = getRefreshToken();
  if (!refreshToken || serverAuthOff) return false;

  const accessToken = getAccessToken();
  if (!accessToken || refreshToken === retryToken) return true;

  const receivedAt = getTokenReceivedAt();
  if (receivedAt === null) return true;

  const age = Date.now() - receivedAt;
  return age < 0 || age >= (getLifetimeMs(accessToken) * 2) / 3;
}

/** Sends one renewal request and acts on the answer, unless it was aborted. */
async function requestRenewal(sentToken: string, signal: AbortSignal): Promise<RenewalOutcome> {
  await ensureRuntimeConfig();
  if (signal.aborted) return 'unavailable';

  const response = await fetch(getGraphQLUrl(), {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: print(REFRESH_TOKEN),
      variables: { refreshToken: sentToken },
    }),
    signal,
  });
  if (!response.ok) return 'unavailable';

  const answer: RenewalAnswer = await response.json();
  if (signal.aborted) return 'unavailable';

  const { accessToken, refreshToken } = answer.data?.refreshToken ?? {};
  const messages = (answer.errors ?? []).map((error) => error.message);
  const succeeded = Boolean(accessToken && refreshToken);

  if (!succeeded && messages.includes(AUTH_OFF_MESSAGE)) {
    setServerAuthOff(true);
    return 'none';
  }

  // The login may have changed while we waited. If so, leave it alone.
  const storedToken = getRefreshToken();
  if (!storedToken) return 'none';
  if (storedToken !== sentToken) return 'renewed';

  if (accessToken && refreshToken) {
    if (!storeTokens(accessToken, refreshToken)) return 'unavailable';
    setServerAuthOff(false);
    window.dispatchEvent(new CustomEvent(LOGIN_RENEWED_EVENT));
    return 'renewed';
  }

  if (messages.some((message) => ENDED_MESSAGES.has(message))) {
    clearTokens();
    if (getRefreshToken()) return 'unavailable'; // storage refused
    window.dispatchEvent(new CustomEvent(LOGIN_ENDED_EVENT));
    return 'ended';
  }

  return 'unavailable';
}

async function runRenewal(): Promise<RenewalOutcome> {
  const sentToken = getRefreshToken();
  if (!sentToken) {
    retryToken = null;
    return 'none';
  }

  // The timeout covers the whole call, so a stuck config request cannot block it.
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<RenewalOutcome>((resolve) => {
    timeout = setTimeout(() => {
      controller.abort();
      resolve('unavailable');
    }, RENEWAL_TIMEOUT_MS);
  });

  let outcome: RenewalOutcome;
  try {
    outcome = await Promise.race([requestRenewal(sentToken, controller.signal), timedOut]);
  } catch {
    outcome = 'unavailable';
  } finally {
    clearTimeout(timeout);
  }

  retryToken = outcome === 'unavailable' ? sentToken : null;
  return outcome;
}

/**
 * Renews the stored login. Calls made at the same time share one request.
 * Never rejects.
 */
export function renewLogin(): Promise<RenewalOutcome> {
  if (!inFlight) {
    inFlight = runRenewal().finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

/**
 * Checks regularly, and whenever the page wakes up, whether a renewal is due.
 * Returns a function that stops the checks.
 */
export function startRenewalTimer(): () => void {
  const check = () => {
    if (isRenewalDue()) void renewLogin();
  };
  const checkIfVisible = () => {
    if (document.visibilityState === 'visible') check();
  };

  const interval = setInterval(check, RENEWAL_CHECK_MS);
  document.addEventListener('visibilitychange', checkIfVisible);
  window.addEventListener('online', check);
  window.addEventListener('pageshow', check);
  check();

  return () => {
    clearInterval(interval);
    document.removeEventListener('visibilitychange', checkIfVisible);
    window.removeEventListener('online', check);
    window.removeEventListener('pageshow', check);
  };
}

/** Forgets everything this module remembers. For tests only. */
export function resetAuthRenewalForTests(): void {
  serverAuthOff = false;
  retryToken = null;
  inFlight = null;
}
