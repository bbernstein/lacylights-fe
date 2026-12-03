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
import { useRouter } from 'next/navigation';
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
import { renewLogin, setServerAuthOff } from '@/lib/auth-renewal';
import {
  ACCESS_TOKEN_KEY,
  clearDeviceAuthCookie,
  clearTokens,
  getRefreshToken,
  setDeviceAuthCookie,
  setSessionCookie,
  storeTokens,
} from '@/lib/auth-storage';
import { getOrCreateDeviceId } from '@/lib/device';

// Cookie name
const AUTH_ENABLED_COOKIE = 'lacylights_auth_enabled';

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

  // The router may be a new object on each render. In a ref, it cannot make
  // page load run again.
  const router = useRouter();
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  });

  // Core state
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isAuthEnabled, setIsAuthEnabled] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isInitialized, setIsInitialized] = useState(false);
  const [isDeviceAuth, setIsDeviceAuth] = useState(false);
  const [deviceName, setDeviceName] = useState<string | null>(null);

  /** Whether the page has a signed-in user, for code that runs after a wait. */
  const hasSignedInUser = useRef(false);
  useEffect(() => {
    hasSignedInUser.current = user !== null && !isDeviceAuth;
  }, [user, isDeviceAuth]);

  /** Whether page load got no answer to whether auth is enabled. */
  const authCheckFailed = useRef(false);

  /** Whether the login ended during page load, here or in another tab. */
  const endedDuringLoad = useRef(false);

  /** Whether new tokens were stored during page load, here or in another tab. */
  const renewedDuringLoad = useRef(false);

  /** Counts changes of the login after page load. Only the latest one may act. */
  const lastLoginChange = useRef(0);

  /** Whether the cache may still hold data of a user whose login ended. */
  const hasOldData = useRef(false);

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
   * Returns true if device auth succeeded. An answer is ignored if `isCurrent`
   * says that it came too late. `loadData` runs before the device user is shown.
   */
  const tryDeviceAuth = useCallback(async (
    isCurrent: () => boolean = () => true,
    loadData?: () => Promise<void>
  ): Promise<boolean> => {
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
        if (deviceUser && isCurrent()) await loadData?.();
        if (deviceUser && isCurrent()) {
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
    if (!isCurrent()) return false;
    // Device auth did not succeed — clear any stale cookie/state
    clearDeviceAuthCookie();
    setIsDeviceAuth(false);
    setDeviceName(null);
    return false;
  }, [apolloClient]);

  /**
   * Notes that the login changes now, so that everything that still works on an
   * earlier change stops. Returns whether this change is still the latest one.
   */
  const startLoginChange = useCallback(() => {
    const thisChange = ++lastLoginChange.current;
    return () => lastLoginChange.current === thisChange;
  }, []);

  /**
   * Loads the signed-in user. Returns null if there is none or the request failed.
   */
  const loadUser = useCallback(async (): Promise<AuthUser | null> => {
    try {
      // After an error, `data` can still be the answer to an earlier request.
      const { data, error } = await fetchMe();
      return error ? null : data?.me ?? null;
    } catch {
      return null;
    }
  }, [fetchMe]);

  /**
   * Shows the login page, unless it is already shown.
   */
  const goToLoginPage = useCallback(() => {
    const loginUrl = loginUrlForCurrentPage();
    if (loginUrl) routerRef.current.push(loginUrl);
  }, []);

  /**
   * Removes the cached data of the user whose login ended.
   */
  const removeOldData = useCallback(async () => {
    hasOldData.current = false;
    try {
      await apolloClient.clearStore();
    } catch {
      // Ignore errors - the data is removed first
    }
  }, [apolloClient]);

  // When the page is left, nothing may act for it later. The old data must
  // still go.
  useEffect(
    () => () => {
      startLoginChange();
      if (hasOldData.current) void removeOldData();
    },
    [startLoginChange, removeOldData]
  );

  /**
   * Notes that the server has auth on, even if the check at page load failed.
   */
  const noteAuthOn = useCallback(() => {
    setIsAuthEnabled(true);
    setAuthEnabledCookie(true);
  }, []);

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
        authCheckFailed.current = typeof authEnabledData?.authEnabled !== 'boolean';
        if (!authCheckFailed.current) setServerAuthOff(!authEnabled);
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

        if (signedInUser && !endedDuringLoad.current) {
          setUser(signedInUser);
          // Ensure session cookie is set (may have expired between sessions)
          setSessionCookie();
        } else {
          // If JWT auth didn't succeed, try device auth as fallback
          const deviceAuthSucceeded = await tryDeviceAuth();
          if (endedDuringLoad.current) {
            await removeOldData();
            // If someone signed in meanwhile, their user is loaded after page load
            if (!deviceAuthSucceeded && !getRefreshToken()) goToLoginPage();
          }
        }
      } catch (error) {
        // If we can't check auth status, assume it's disabled
        console.error('Failed to initialize auth:', error);
        authCheckFailed.current = true;
        setIsAuthEnabled(false);
        clearAuthEnabledCookie();
      }

      setIsLoading(false);
      setIsInitialized(true);
    }

    initialize();
  }, [checkAuthEnabled, loadUser, tryDeviceAuth, removeOldData, goToLoginPage]);

  /**
   * The login is over: use the device login if there is one, else show the
   * login page. A new login that arrives meanwhile wins.
   */
  const handleLoginEnded = useCallback(async () => {
    const isLatest = startLoginChange();

    // At once: new tokens may arrive before the next render
    hasSignedInUser.current = false;
    hasOldData.current = true;
    setUser(null);
    noteAuthOn();

    const deviceAuthSucceeded = await tryDeviceAuth(isLatest, async () => {
      try {
        // Do not keep showing data that only the old user could see
        await apolloClient.resetStore();
      } catch {
        // Ignore errors - each component shows its own
      }
    });
    if (!isLatest()) return;

    if (deviceAuthSucceeded) {
      hasOldData.current = false;
      return;
    }
    await removeOldData();
    goToLoginPage();
  }, [startLoginChange, tryDeviceAuth, removeOldData, noteAuthOn, goToLoginPage, apolloClient]);

  /**
   * The login was renewed. If the page has no signed-in user, load the user
   * now. Examples: the network was down while the page loaded, or someone
   * signed in on another tab.
   */
  const handleLoginRenewed = useCallback(async () => {
    if (hasSignedInUser.current) return;

    const isLatest = startLoginChange();
    const renewedUser = await loadUser();
    if (!isLatest()) return;

    const removeFirst = hasOldData.current;
    if (!renewedUser && !removeFirst) return;
    if (renewedUser) {
      setUser(null); // a device user, until the new user's data is here
      noteAuthOn();
    }
    try {
      await (removeFirst ? apolloClient.resetStore() : apolloClient.reFetchObservableQueries());
    } catch {
      // Ignore errors - each component shows its own
    }
    if (!isLatest()) return;

    hasOldData.current = false;
    if (renewedUser) {
      setUser(renewedUser);
      setIsDeviceAuth(false);
      setDeviceName(null);
      clearDeviceAuthCookie();
    }
  }, [startLoginChange, loadUser, noteAuthOn, apolloClient]);

  // During page load, only note what happened. Page load then acts on it.
  const noteEndedDuringLoad = useCallback(() => {
    endedDuringLoad.current = true;
  }, []);
  const noteRenewedDuringLoad = useCallback(() => {
    renewedDuringLoad.current = true;
  }, []);

  // Not limited to isAuthEnabled: it is also false when the check at page load
  // failed, and then the timer is what brings the user back.
  useLoginRenewal({
    listen: true,
    runTimer: isInitialized,
    onEnded: isInitialized ? handleLoginEnded : noteEndedDuringLoad,
    onRenewed: isInitialized ? handleLoginRenewed : noteRenewedDuringLoad,
  });

  // After a failed check the token may still be fresh, so no renewal is due.
  // Try one anyway: it brings the user back, or makes the timer keep trying.
  useEffect(() => {
    if (isInitialized && authCheckFailed.current) void renewLogin();
  }, [isInitialized]);

  // Loads the user if page load ended without one, although there are new tokens.
  useEffect(() => {
    if (isInitialized && renewedDuringLoad.current) void handleLoginRenewed();
  }, [isInitialized, handleLoginRenewed]);

  /**
   * Login with email and password.
   */
  const login = useCallback(async (email: string, password: string) => {
    const { data } = await loginMutation({
      variables: { email, password },
    });

    if (data?.login) {
      startLoginChange();
      hasOldData.current = false; // resetStore() below removes it
      storeTokens(data.login.accessToken, data.login.refreshToken);
      // Clear device auth state — we're upgrading to JWT
      setIsDeviceAuth(false);
      setDeviceName(null);
      clearDeviceAuthCookie();
      // Fetch full user profile after storing tokens
      const { data: meData } = await fetchMe();
      if (meData?.me) {
        setUser(meData.me);
      }
      // Clear Apollo cache to refetch any queries that depend on auth
      await apolloClient.resetStore();
    } else {
      throw new Error('Login failed');
    }
  }, [loginMutation, fetchMe, apolloClient, startLoginChange]);

  /**
   * Logout current session.
   */
  const logout = useCallback(async () => {
    try {
      await logoutMutation();
    } catch {
      // Ignore errors - we're logging out anyway
    }

    const isLatest = startLoginChange();
    hasOldData.current = false; // resetStore() below removes it
    clearTokens();
    setUser(null);
    setIsDeviceAuth(false);
    setDeviceName(null);
    clearDeviceAuthCookie();
    // Clear Apollo cache
    await apolloClient.resetStore();

    // Try device auth fallback — approved devices stay authenticated
    await tryDeviceAuth(isLatest);
  }, [logoutMutation, apolloClient, tryDeviceAuth, startLoginChange]);

  /**
   * Logout all sessions for current user.
   */
  const logoutAll = useCallback(async () => {
    try {
      await logoutAllMutation();
    } catch {
      // Ignore errors - we're logging out anyway
    }

    const isLatest = startLoginChange();
    hasOldData.current = false; // resetStore() below removes it
    clearTokens();
    setUser(null);
    setIsDeviceAuth(false);
    setDeviceName(null);
    clearDeviceAuthCookie();
    // Clear Apollo cache
    await apolloClient.resetStore();

    // Try device auth fallback — approved devices stay authenticated
    await tryDeviceAuth(isLatest);
  }, [logoutAllMutation, apolloClient, tryDeviceAuth, startLoginChange]);

  /**
   * Refresh the current session.
   */
  const refresh = useCallback(async () => {
    if (!getRefreshToken()) {
      throw new Error('No refresh token available');
    }

    if ((await renewLogin()) !== 'renewed') {
      throw new Error('Token refresh failed');
    }

    // Fetch full user profile after storing new tokens
    const { data: meData } = await fetchMe();
    if (meData?.me) {
      setUser(meData.me);
    }
  }, [fetchMe]);

  /**
   * Register a new account.
   */
  const register = useCallback(async (input: RegisterInput) => {
    const { data } = await registerMutation({
      variables: { input },
    });

    if (data?.register) {
      startLoginChange();
      hasOldData.current = false; // resetStore() below removes it
      storeTokens(data.register.accessToken, data.register.refreshToken);
      // Fetch full user profile after storing tokens
      const { data: meData } = await fetchMe();
      if (meData?.me) {
        setUser(meData.me);
      }
      // Clear Apollo cache to refetch any queries that depend on auth
      await apolloClient.resetStore();
    } else {
      throw new Error('Registration failed');
    }
  }, [registerMutation, fetchMe, apolloClient, startLoginChange]);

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
  // This prevents flash of unauthenticated content
  if (!isInitialized) {
    return null;
  }

  return (
    <AuthContext.Provider value={value}>
      {children}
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
