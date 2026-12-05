'use client';

import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import { useLazyQuery, useMutation, useApolloClient } from '@apollo/client';
import {
  GET_ME,
  GET_AUTH_ENABLED,
  LOGIN,
  LOGOUT,
  LOGOUT_ALL,
  REGISTER,
  CHECK_DEVICE_AUTHORIZATION,
} from '@/graphql/auth';
import type {
  AuthUser,
  AuthContextType,
  RegisterInput,
  DeviceAuthStatus,
  UserGroup,
} from '@/types/auth';
import { UserRole } from '@/types';
import { loginUrlForCurrentPage, useLoginRenewal } from '@/hooks/useLoginRenewal';
import { isServerAuthOff, renewLogin, setServerAuthOff } from '@/lib/auth-renewal';
import {
  ACCESS_TOKEN_KEY,
  clearDeviceAuthCookie,
  clearTokens,
  getAccessToken,
  getRefreshToken,
  getTokenOwner,
  setDeviceAuthCookie,
  setSessionCookie,
  storeTokens,
} from '@/lib/auth-storage';
import { getOrCreateDeviceId } from '@/lib/device';
import { openPage, reloadPage } from '@/lib/page-load';

// Cookie name
const AUTH_ENABLED_COOKIE = 'lacylights_auth_enabled';

/** How often a page that waits for the server asks again. */
const WAITING_CHECK_MS = 5_000;
/** How long such a page waits for an answer before it gives up and asks again. */
const WAITING_TIMEOUT_MS = 30_000;

/**
 * Authentication context for managing user sessions.
 */
const AuthContext = createContext<AuthContextType | undefined>(undefined);

/**
 * Sets a cookie that the middleware can read to know if auth is enabled.
 * This allows the server-side middleware to redirect unauthenticated users.
 */
function setAuthEnabledCookie(enabled: boolean): void {
  try {
    if (typeof document !== 'undefined') {
      const value = enabled ? 'true' : 'false';
      // Set cookie with path=/ so it's available to all routes
      // Use SameSite=Lax for security while allowing top-level navigation
      document.cookie = `${AUTH_ENABLED_COOKIE}=${value}; path=/; SameSite=Lax`;
    }
  } catch {
    // Cookie operations may fail in some environments
  }
}

/**
 * Clears the auth enabled cookie.
 */
function clearAuthEnabledCookie(): void {
  try {
    if (typeof document !== 'undefined') {
      // Clear by setting expiration in the past
      document.cookie = `${AUTH_ENABLED_COOKIE}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
    }
  } catch {
    // Cookie operations may fail in some environments
  }
}

/**
 * Builds an AuthUser from device authorization data.
 * Maps the device's defaultUser and groups into the AuthUser shape.
 */
function buildDeviceAuthUser(deviceAuth: DeviceAuthStatus): AuthUser | null {
  const { device, defaultUser } = deviceAuth;
  if (!defaultUser) return null;

  const now = new Date().toISOString();

  // Map device groups to UserGroup format
  const groups: UserGroup[] = (device?.groups ?? []).map((g) => ({
    id: g.id,
    name: g.name,
    isPersonal: g.isPersonal,
    description: undefined,
    permissions: [],
    memberCount: 0,
    createdAt: now,
    updatedAt: now,
  }));

  return {
    id: defaultUser.id,
    email: defaultUser.email,
    name: defaultUser.name,
    role: defaultUser.role,
    emailVerified: false,
    phoneVerified: false,
    isActive: true,
    createdAt: defaultUser.createdAt,
    updatedAt: now,
    groups,
    permissions: [],
  };
}

interface AuthProviderProps {
  children: React.ReactNode;
}

/**
 * Provider component for authentication state.
 *
 * Manages user authentication state, including:
 * - Checking if auth is enabled globally
 * - Loading current user on mount
 * - Login/logout functionality
 * - Token refresh
 *
 * @example
 * ```tsx
 * <AuthProvider>
 *   <App />
 * </AuthProvider>
 * ```
 */
export function AuthProvider({ children }: AuthProviderProps) {
  const apolloClient = useApolloClient();

  // Core state
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isAuthEnabled, setIsAuthEnabled] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isInitialized, setIsInitialized] = useState(false);
  const [isDeviceAuth, setIsDeviceAuth] = useState(false);
  const [deviceName, setDeviceName] = useState<string | null>(null);

  /** Whether this page is about to be replaced by a full page load. */
  const [isLeaving, setIsLeaving] = useState(false);
  const isLeavingNow = useRef(false);

  /** The signed-in user on this page. A device user does not count. */
  const signedInUserId = user && !isDeviceAuth ? user.id : null;

  // GraphQL queries and mutations
  const [checkAuthEnabled] = useLazyQuery(GET_AUTH_ENABLED, {
    fetchPolicy: 'network-only',
  });

  const [fetchMe] = useLazyQuery(GET_ME, {
    fetchPolicy: 'network-only',
  });

  const [loginMutation] = useMutation(LOGIN);
  const [logoutMutation] = useMutation(LOGOUT);
  const [logoutAllMutation] = useMutation(LOGOUT_ALL);
  const [registerMutation] = useMutation(REGISTER);

  /**
   * Attempt device-based authentication fallback.
   * Queries the backend to check if this device is authorized and has a default user.
   * Returns true if device auth succeeded.
   */
  const tryDeviceAuth = useCallback(async (): Promise<boolean> => {
    try {
      const fingerprint = getOrCreateDeviceId();
      if (!fingerprint) return false;

      const { data } = await apolloClient.query({
        query: CHECK_DEVICE_AUTHORIZATION,
        variables: { fingerprint },
        fetchPolicy: 'network-only',
      });

      const deviceAuth = data?.checkDeviceAuthorization as DeviceAuthStatus | undefined;
      if (deviceAuth?.isAuthorized && deviceAuth.defaultUser) {
        const deviceUser = buildDeviceAuthUser(deviceAuth);
        if (deviceUser) {
          setUser(deviceUser);
          setIsDeviceAuth(true);
          setDeviceName(deviceAuth.device?.name ?? null);
          setDeviceAuthCookie();
          return true;
        }
      }
    } catch {
      // Device auth check failed - silently continue
    }
    // Device auth did not succeed — clear any stale cookie/state
    clearDeviceAuthCookie();
    setIsDeviceAuth(false);
    setDeviceName(null);
    return false;
  }, [apolloClient]);

  /**
   * Loads the signed-in user. Returns null if there is none or the request failed.
   */
  const loadUser = useCallback(async (): Promise<AuthUser | null> => {
    try {
      const { data, error } = await fetchMe();
      // After an error, `data` can still be the answer to an earlier request
      return error ? null : data?.me ?? null;
    } catch {
      return null;
    }
  }, [fetchMe]);

  /**
   * Empties the Apollo cache and loads the page's data again. Never rejects.
   */
  const reloadData = useCallback(async (): Promise<void> => {
    try {
      await apolloClient.resetStore();
    } catch {
      // A failed request must not stop the caller; each part of the page shows its own error
    }
  }, [apolloClient]);

  /**
   * Initialize auth state on mount.
   * Checks if auth is enabled and loads current user if token exists.
   * Falls back to device auth if JWT auth fails.
   */
  useEffect(() => {
    async function initialize() {
      setIsLoading(true);

      try {
        // First, check if auth is enabled
        const { data: authEnabledData } = await checkAuthEnabled();
        const authEnabled: boolean = authEnabledData?.authEnabled ?? false;
        // A failed check says nothing about the server
        if (typeof authEnabledData?.authEnabled === 'boolean') setServerAuthOff(!authEnabled);
        setIsAuthEnabled(authEnabled);
        setAuthEnabledCookie(authEnabled);

        // If auth is not enabled, we're done
        if (!authEnabled) {
          setIsLoading(false);
          setIsInitialized(true);
          return;
        }

        // If auth is enabled and we have a token, try to get current user
        let signedInUser: AuthUser | null = null;
        const token = localStorage.getItem(ACCESS_TOKEN_KEY);
        if (token) {
          signedInUser = await loadUser();
          if (!signedInUser && getRefreshToken()) {
            // The token may have expired. Only renewLogin decides whether the
            // login is over, so network trouble does not sign the user out.
            const outcome = await renewLogin();
            if (outcome === 'renewed') signedInUser = await loadUser();
          }
        }

        if (signedInUser) {
          setUser(signedInUser);
          // Ensure session cookie is set (may have expired between sessions)
          setSessionCookie();
        } else if (!getRefreshToken()) {
          // If JWT auth didn't succeed, try device auth as fallback. Not while
          // a login is stored: requests would still be sent with that login.
          const deviceAuthSucceeded = await tryDeviceAuth();
          // The login page is not loaded again for a sign-in on another tab
          if (!deviceAuthSucceeded && getRefreshToken()) {
            setUser(await loadUser());
            setSessionCookie();
          }
        }
      } catch (error) {
        // If we can't check auth status, assume it's disabled
        console.error('Failed to initialize auth:', error);
        setIsAuthEnabled(false);
        clearAuthEnabledCookie();
      }

      setIsLoading(false);
      setIsInitialized(true);
    }

    initialize();
  }, [checkAuthEnabled, loadUser, tryDeviceAuth]);

  /**
   * Leaves this page with a full page load, because the person changed. Page
   * load then decides what to show. The login page never leaves.
   */
  const leavePage = useCallback(() => {
    const loginUrl = loginUrlForCurrentPage();
    if (!loginUrl || isLeavingNow.current) return;

    isLeavingNow.current = true;
    setIsLeaving(true);
    if (getRefreshToken()) reloadPage();
    else openPage(loginUrl);
  }, []);

  /**
   * Leaves this page if the stored login belongs to somebody else than the
   * person on it.
   */
  const checkPerson = useCallback((isSignIn = false) => {
    if (!getRefreshToken()) {
      if (!isDeviceAuth) leavePage();
    } else if (!signedInUserId) {
      if (isSignIn) leavePage();
    } else {
      // A token that cannot be read says nothing about its owner
      const owner = getTokenOwner(getAccessToken() ?? '');
      if (owner && owner !== signedInUserId) leavePage();
    }
  }, [isDeviceAuth, signedInUserId, leavePage]);

  useLoginRenewal({
    listen: true,
    // Not limited to isAuthEnabled: it is also false after a failed check
    runTimer: isInitialized,
    onEnded: checkPerson,
    onRenewed: checkPerson,
  });

  // The login may have changed hands while the page loaded
  useEffect(() => {
    if (signedInUserId && getRefreshToken()) checkPerson();
  }, [signedInUserId, checkPerson]);

  // There is a login, but page load could not show its user, for example
  // because the network was down. The page stays hidden until the server
  // answers, so there are no edits that the next page load could lose.
  const waitingLoginUrl =
    isInitialized && !user && getRefreshToken() && !isServerAuthOff()
      ? loginUrlForCurrentPage()
      : null;
  const isWaiting = waitingLoginUrl !== null;

  useEffect(() => {
    if (!isWaiting) return;

    let stopped = false;
    let isAsking = false;
    const askAgain = async () => {
      if (isAsking) return;
      isAsking = true;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), WAITING_TIMEOUT_MS);
      try {
        const options = {
          fetchPolicy: 'network-only',
          context: { fetchOptions: { signal: controller.signal } },
        } as const;
        const { data: auth } = await apolloClient.query({ query: GET_AUTH_ENABLED, ...options });
        const isAnswered =
          auth.authEnabled === false ||
          (await apolloClient.query({ query: GET_ME, ...options })).data.me;
        if (!stopped && isAnswered) leavePage();
      } catch {
        // Ask again next time
      }
      clearTimeout(timeout);
      isAsking = false;
    };
    const timer = setInterval(askAgain, WAITING_CHECK_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [isWaiting, apolloClient, leavePage]);

  /**
   * Login with email and password.
   */
  const login = useCallback(async (email: string, password: string) => {
    const { data } = await loginMutation({
      variables: { email, password },
    });

    if (data?.login) {
      storeTokens(data.login.accessToken, data.login.refreshToken);
      // Clear device auth state — we're upgrading to JWT
      setIsDeviceAuth(false);
      setDeviceName(null);
      clearDeviceAuthCookie();
      // Show nobody until the new user's data is here
      setUser(null);
      const newUser = await loadUser();
      await reloadData();
      setUser(newUser);
    } else {
      throw new Error('Login failed');
    }
  }, [loginMutation, loadUser, reloadData]);

  /**
   * Logout current session.
   */
  const logout = useCallback(async () => {
    try {
      await logoutMutation();
    } catch {
      // Ignore errors - we're logging out anyway
    }

    clearTokens();
    setUser(null);
    setIsDeviceAuth(false);
    setDeviceName(null);
    clearDeviceAuthCookie();
    await reloadData();

    // Try device auth fallback — approved devices stay authenticated
    await tryDeviceAuth();
  }, [logoutMutation, reloadData, tryDeviceAuth]);

  /**
   * Logout all sessions for current user.
   */
  const logoutAll = useCallback(async () => {
    try {
      await logoutAllMutation();
    } catch {
      // Ignore errors - we're logging out anyway
    }

    clearTokens();
    setUser(null);
    setIsDeviceAuth(false);
    setDeviceName(null);
    clearDeviceAuthCookie();
    await reloadData();

    // Try device auth fallback — approved devices stay authenticated
    await tryDeviceAuth();
  }, [logoutAllMutation, reloadData, tryDeviceAuth]);

  /**
   * Refresh the current session.
   *
   * Rejects when there is no refresh token, when the renewal fails, or when
   * the renewed user cannot be loaded. In the last case the shown user and
   * the new tokens are kept.
   */
  const refresh = useCallback(async () => {
    if (!getRefreshToken()) {
      throw new Error('No refresh token available');
    }

    if ((await renewLogin()) !== 'renewed') {
      throw new Error('Token refresh failed');
    }

    // Fetch full user profile after storing new tokens
    const renewedUser = await loadUser();
    if (!renewedUser) throw new Error('Could not load the user');
    setUser(renewedUser);
  }, [loadUser]);

  /**
   * Register a new account.
   */
  const register = useCallback(async (input: RegisterInput) => {
    const { data } = await registerMutation({
      variables: { input },
    });

    if (data?.register) {
      storeTokens(data.register.accessToken, data.register.refreshToken);
      // Clear device auth state — we're upgrading to JWT
      setIsDeviceAuth(false);
      setDeviceName(null);
      clearDeviceAuthCookie();
      // Show nobody until the new user's data is here
      setUser(null);
      const newUser = await loadUser();
      await reloadData();
      setUser(newUser);
    } else {
      throw new Error('Registration failed');
    }
  }, [registerMutation, loadUser, reloadData]);

  /**
   * Check if user has a specific permission.
   */
  const hasPermission = useCallback((permission: string): boolean => {
    if (!user) return false;
    // Admins have all permissions
    if (user.role === UserRole.ADMIN) return true;
    // Check explicit permissions (safely handle undefined permissions)
    return user.permissions?.includes(permission) ?? false;
  }, [user]);

  /**
   * Whether the current user is an admin.
   */
  const isAdmin = useMemo(() => {
    return user?.role === UserRole.ADMIN;
  }, [user]);

  /**
   * Whether the user is authenticated.
   */
  const isAuthenticated = useMemo(() => {
    return user !== null;
  }, [user]);

  const value = useMemo<AuthContextType>(() => ({
    user,
    isAuthenticated,
    isAuthEnabled,
    isLoading,
    isDeviceAuth,
    deviceName,
    login,
    logout,
    logoutAll,
    refresh,
    register,
    hasPermission,
    isAdmin,
  }), [
    user,
    isAuthenticated,
    isAuthEnabled,
    isLoading,
    isDeviceAuth,
    deviceName,
    login,
    logout,
    logoutAll,
    refresh,
    register,
    hasPermission,
    isAdmin,
  ]);

  // Don't render children until we've initialized
  // This prevents flash of unauthenticated content.
  // When leaving, the old person's data must not stay on screen.
  if (!isInitialized || isLeaving) {
    return null;
  }

  return (
    <AuthContext.Provider value={value}>
      {waitingLoginUrl && (
        <p className="p-8 text-center text-gray-700 dark:text-gray-300">
          The server did not confirm your login. Trying again&hellip;{' '}
          <a href={waitingLoginUrl} className="underline">
            Sign in again
          </a>
        </p>
      )}
      {/* Without an answer about auth, ProjectProvider could create a project */}
      {isWaiting ? isAuthEnabled && <div hidden>{children}</div> : children}
    </AuthContext.Provider>
  );
}

/**
 * Hook to access authentication state and actions.
 *
 * @returns Authentication context with user, actions, and helpers
 * @throws Error if used outside AuthProvider
 *
 * @example
 * ```tsx
 * function MyComponent() {
 *   const { user, isAuthenticated, login, logout } = useAuth();
 *
 *   if (!isAuthenticated) {
 *     return <LoginForm onLogin={login} />;
 *   }
 *
 *   return (
 *     <div>
 *       Welcome, {user?.name}!
 *       <button onClick={logout}>Logout</button>
 *     </div>
 *   );
 * }
 * ```
 */
export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

/**
 * Hook to check if the user can access a resource.
 * Returns true if auth is disabled or user has permission.
 *
 * @param permission - Permission string to check
 * @returns Whether the user can access the resource
 *
 * @example
 * ```tsx
 * function AdminPanel() {
 *   const canAccess = useCanAccess('admin.users.manage');
 *
 *   if (!canAccess) {
 *     return <AccessDenied />;
 *   }
 *
 *   return <AdminContent />;
 * }
 * ```
 */
export function useCanAccess(permission: string): boolean {
  const { isAuthEnabled, hasPermission } = useAuth();

  // If auth is disabled, allow access
  if (!isAuthEnabled) {
    return true;
  }

  return hasPermission(permission);
}

/**
 * Hook to require authentication.
 * Returns loading state and redirect info.
 *
 * @returns Object with loading state and whether to redirect
 *
 * @example
 * ```tsx
 * function ProtectedPage() {
 *   const { isLoading, shouldRedirect } = useRequireAuth();
 *
 *   if (isLoading) return <Loading />;
 *   if (shouldRedirect) {
 *     redirect('/login');
 *   }
 *
 *   return <ProtectedContent />;
 * }
 * ```
 */
export function useRequireAuth(): { isLoading: boolean; shouldRedirect: boolean } {
  const { isLoading, isAuthEnabled, isAuthenticated } = useAuth();

  return {
    isLoading,
    // Only redirect if auth is enabled and user is not authenticated
    shouldRedirect: !isLoading && isAuthEnabled && !isAuthenticated,
  };
}
