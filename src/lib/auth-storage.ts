/**
 * Where the browser keeps the login: two tokens, the time they arrived, and
 * cookies that tell the middleware a session or an approved device exists.
 */

/** The localStorage key of the access token. */
export const ACCESS_TOKEN_KEY = 'token';
/** The localStorage key of the refresh token. */
export const REFRESH_TOKEN_KEY = 'refreshToken';
/** When the tokens arrived, by this browser's clock (milliseconds as text). */
export const TOKEN_RECEIVED_AT_KEY = 'tokenReceivedAt';
const AUTH_TOKEN_COOKIE = 'lacylights_token';
const DEVICE_AUTH_COOKIE = 'lacylights_device_auth';

/**
 * Sets a session indicator cookie so middleware can detect authenticated state.
 * This is NOT the actual JWT - just a flag that a session exists.
 * The actual token is stored in localStorage for API requests.
 */
export function setSessionCookie(): void {
  try {
    if (typeof document !== 'undefined') {
      // Set a session cookie (expires when browser closes or after 7 days)
      const expires = new Date();
      expires.setDate(expires.getDate() + 7);
      document.cookie = `${AUTH_TOKEN_COOKIE}=1; path=/; SameSite=Lax; expires=${expires.toUTCString()}`;
    }
  } catch {
    // Cookie operations may fail in some environments
  }
}

/**
 * Clears the session indicator cookie.
 */
function clearSessionCookie(): void {
  try {
    if (typeof document !== 'undefined') {
      document.cookie = `${AUTH_TOKEN_COOKIE}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
    }
  } catch {
    // Cookie operations may fail in some environments
  }
}

/**
 * Sets a cookie to indicate device-level authentication for middleware.
 */
export function setDeviceAuthCookie(): void {
  try {
    if (typeof document !== 'undefined') {
      document.cookie = `${DEVICE_AUTH_COOKIE}=1; path=/; SameSite=Lax`;
    }
  } catch {
    // Cookie operations may fail in some environments
  }
}

/**
 * Clears the device auth cookie.
 */
export function clearDeviceAuthCookie(): void {
  try {
    if (typeof document !== 'undefined') {
      document.cookie = `${DEVICE_AUTH_COOKIE}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
    }
  } catch {
    // Cookie operations may fail in some environments
  }
}

/**
 * Stores tokens in localStorage, notes when they arrived, and sets a session
 * cookie for middleware. Returns false if storage failed. The receive time is
 * written last: if storing stops halfway, the old time makes the login due for
 * renewal, which is safe.
 *
 * In future, these could be migrated to HTTP-only cookies set by the server.
 */
export function storeTokens(accessToken: string, refreshToken: string): boolean {
  try {
    localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
    localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
    localStorage.setItem(TOKEN_RECEIVED_AT_KEY, String(Date.now()));
    // Set session cookie so middleware knows we're authenticated
    setSessionCookie();
    return true;
  } catch {
    // localStorage may not be available (SSR, privacy mode, etc.)
    return false;
  }
}

/**
 * Clears the tokens and their receive time from localStorage, and the session cookie.
 */
export function clearTokens(): void {
  try {
    localStorage.removeItem(ACCESS_TOKEN_KEY);
    localStorage.removeItem(REFRESH_TOKEN_KEY);
    localStorage.removeItem(TOKEN_RECEIVED_AT_KEY);
    // Clear session cookie
    clearSessionCookie();
  } catch {
    // localStorage may not be available
  }
}

/**
 * Gets the refresh token from localStorage.
 */
export function getRefreshToken(): string | null {
  try {
    return localStorage.getItem(REFRESH_TOKEN_KEY);
  } catch {
    return null;
  }
}

/**
 * Gets the access token from localStorage.
 */
export function getAccessToken(): string | null {
  try {
    return localStorage.getItem(ACCESS_TOKEN_KEY);
  } catch {
    return null;
  }
}

/**
 * Gets the time the tokens arrived, or null if it is missing or not a number.
 */
export function getTokenReceivedAt(): number | null {
  try {
    const stored = localStorage.getItem(TOKEN_RECEIVED_AT_KEY);
    const time = stored ? Number(stored) : NaN;
    return Number.isFinite(time) ? time : null;
  } catch {
    return null;
  }
}

/**
 * Reads the content of a token without checking it. Throws if it cannot be read.
 */
export function readTokenPayload(token: string): { iat: number; exp: number; uid?: string } {
  const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')));
}

/**
 * The user ID that a token belongs to, or null if it cannot be read.
 */
export function getTokenOwner(token: string): string | null {
  try {
    return readTokenPayload(token).uid ?? null;
  } catch {
    return null;
  }
}
