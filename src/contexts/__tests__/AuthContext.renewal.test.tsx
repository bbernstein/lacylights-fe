import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { ApolloClient, ApolloLink, FetchResult, Observable } from '@apollo/client';
import { MockedProvider } from '@apollo/client/testing';
import {
  LOGIN_ENDED_EVENT,
  LOGIN_RENEWED_EVENT,
  RENEWAL_CHECK_MS,
  resetAuthRenewalForTests,
} from '@/lib/auth-renewal';
import { clearTokens, storeTokens } from '@/lib/auth-storage';
import { UserRole } from '@/types';
import { AuthProvider, useAuth } from '../AuthContext';

jest.mock('@/lib/device', () => ({
  ...jest.requireActual('@/lib/device'),
  getOrCreateDeviceId: () => 'test-device-fingerprint',
}));

// A new router object on each render, with one stable push. After 100 renders
// the object stays the same, so that an endless page load fails the test
// instead of running out of memory.
const mockPush = jest.fn();
const mockLastRouter = { push: mockPush };
let mockRenders = 0;
jest.mock('next/navigation', () => ({
  useRouter: () => {
    mockRenders += 1;
    return mockRenders > 100 ? mockLastRouter : { push: mockPush };
  },
}));

const NOW = new Date('2026-12-02T12:00:00Z').getTime();
const MINUTE = 60 * 1000;
const LOGIN_URL = '/login?redirect=%2Flooks%2F%3Fa%3D1';

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
/** An access token that lives 15 minutes. */
const FRESH_TOKEN =
  `${base64url({ alg: 'HS256' })}.${base64url({ iat: NOW / 1000, exp: NOW / 1000 + 900 })}.sig`;

const user = {
  __typename: 'AuthUser',
  id: 'user-1',
  email: 'user@example.com',
  name: 'Test User',
  phone: null,
  role: UserRole.USER,
  emailVerified: true,
  phoneVerified: false,
  isActive: true,
  lastLoginAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  groups: [],
  permissions: [],
};

const approvedDevice = {
  __typename: 'DeviceAuthStatus',
  isAuthorized: true,
  isPending: false,
  device: {
    __typename: 'Device',
    id: 'device-1',
    name: 'Booth Tablet',
    fingerprint: 'test-device-fingerprint',
    isAuthorized: true,
    defaultRole: 'OPERATOR',
    lastSeenAt: null,
    lastIPAddress: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    defaultUser: {
      __typename: 'User',
      id: 'device-user-1',
      email: 'device@example.com',
      name: 'Device User',
    },
    groups: [],
  },
  defaultUser: {
    __typename: 'User',
    id: 'device-user-1',
    email: 'device@example.com',
    name: 'Device User',
    role: UserRole.USER,
    createdAt: '2026-01-01T00:00:00Z',
  },
};

const unknownDevice = {
  __typename: 'DeviceAuthStatus',
  isAuthorized: false,
  isPending: false,
  device: null,
  defaultUser: null,
};

const offline = () => { throw new Error('offline'); };

// The server's answers. A test makes one throw to take the network down.
const authEnabled = jest.fn<boolean, []>();
const me = jest.fn<typeof user | null, []>();
const deviceStatus = jest.fn<typeof approvedDevice | typeof unknownDevice, []>();
/** Answers renewal requests, which do not go through Apollo. */
const refreshFetch = jest.fn<unknown, []>();

const answers: Record<string, () => Record<string, unknown>> = {
  GetAuthEnabled: () => ({ authEnabled: authEnabled() }),
  GetMe: () => ({ me: me() }),
  CheckDeviceAuthorization: () => ({ checkDeviceAuthorization: deviceStatus() }),
  Login: () => ({ login: signInPayload }),
  Register: () => ({ register: signInPayload }),
  Logout: () => ({ logout: true }),
  LogoutAll: () => ({ logoutAll: true }),
};

const signInPayload = {
  __typename: 'AuthPayload',
  user: { ...user, __typename: 'User' },
  accessToken: FRESH_TOKEN,
  refreshToken: 'r9',
  expiresAt: '2026-12-02T12:15:00Z',
};

/** Answers that wait until the test lets them go, by request name. */
let held: Record<string, Promise<void>> = {};
function hold(name: string): () => void {
  let release!: () => void;
  held[name] = new Promise((resolve) => { release = resolve; });
  return () => {
    delete held[name];
    release();
  };
}

const serverLink = new ApolloLink(
  (operation) =>
    new Observable<FetchResult>((observer) => {
      const answer = () => {
        try {
          observer.next({ data: answers[operation.operationName]() });
          observer.complete();
        } catch (error) {
          observer.error(error);
        }
      };
      const wait = held[operation.operationName];
      if (wait) void wait.then(answer);
      else answer();
    })
);

const renewed = { data: { refreshToken: { accessToken: 'a2', refreshToken: 'r2' } } };
const refused = (message: string) => ({ data: null, errors: [{ message }] });

/** `me` is answered just after a renewal started elsewhere ended the login. */
const endedElsewhere = () => {
  clearTokens();
  window.dispatchEvent(new CustomEvent(LOGIN_ENDED_EVENT));
  return null;
};

/** What the browser sends to this tab after another tab changed the login. */
const storageEvent = (oldValue: string | null, newValue: string | null) =>
  window.dispatchEvent(
    new StorageEvent('storage', { key: 'refreshToken', oldValue, newValue, storageArea: localStorage })
  );
const signOutElsewhere = () => {
  clearTokens();
  storageEvent('r1', null);
};
const signInElsewhere = () => {
  storeTokens(FRESH_TOKEN, 'r9');
  storageEvent(null, 'r9');
};
const newUser = { ...user, id: 'user-2', email: 'new@example.com' };

const tokens = () => [localStorage.getItem('token'), localStorage.getItem('refreshToken')];
const shown = () => screen.getByTestId('user').textContent;
const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

async function dispatch(name: string) {
  act(() => { window.dispatchEvent(new CustomEvent(name)); });
  await advance(0);
}

let auth: ReturnType<typeof useAuth>;

function Page() {
  auth = useAuth();
  return (
    <>
      <p data-testid="user">{auth.user?.email ?? 'nobody'}</p>
      <p data-testid="device">{auth.isDeviceAuth ? 'device' : 'not-device'}</p>
      <p data-testid="auth">{auth.isAuthEnabled ? 'enabled' : 'disabled'}</p>
    </>
  );
}

const app = () => (
  <MockedProvider link={serverLink}>
    <AuthProvider>
      <Page />
    </AuthProvider>
  </MockedProvider>
);

async function renderApp() {
  const view = render(app());
  await advance(0);
  return view;
}

describe('AuthContext login renewal', () => {
  const originalFetch = global.fetch;
  let resetStore: jest.SpyInstance;
  let reFetchQueries: jest.SpyInstance;
  let clearStore: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    localStorage.clear();
    held = {};
    resetAuthRenewalForTests();
    for (const name of ['lacylights_auth_enabled', 'lacylights_device_auth', 'lacylights_token']) {
      document.cookie = `${name}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
    }
    window.history.pushState({}, '', '/looks/?a=1');
    mockPush.mockReset();
    mockRenders = 0;
    authEnabled.mockReset().mockReturnValue(true);
    me.mockReset().mockReturnValue(user);
    deviceStatus.mockReset().mockReturnValue(unknownDevice);
    refreshFetch.mockReset().mockReturnValue(renewed);
    global.fetch = jest.fn(async (url: string) =>
      url === '/api/config' ? { ok: false } : { ok: true, json: async () => refreshFetch() }
    ) as unknown as typeof fetch;
    jest.spyOn(console, 'error').mockImplementation(() => {});
    resetStore = jest.spyOn(ApolloClient.prototype, 'resetStore');
    reFetchQueries = jest.spyOn(ApolloClient.prototype, 'reFetchObservableQueries');
    clearStore = jest.spyOn(ApolloClient.prototype, 'clearStore');
    storeTokens(FRESH_TOKEN, 'r1');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    global.fetch = originalFetch;
    window.history.pushState({}, '', '/');
  });

  describe('on page load', () => {
    it('keeps the login when the network is down on page load', async () => {
      me.mockImplementation(offline);
      deviceStatus.mockImplementation(offline);
      refreshFetch.mockImplementation(offline);
      await renderApp();

      expect(refreshFetch).toHaveBeenCalled();
      expect(tokens()).toEqual([FRESH_TOKEN, 'r1']);
      expect(shown()).toBe('nobody');
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('renews on page load', async () => {
      me.mockReturnValueOnce(null);
      await renderApp();

      expect(refreshFetch).toHaveBeenCalledTimes(1);
      expect(me).toHaveBeenCalledTimes(2);
      expect(shown()).toBe('user@example.com');
      expect(tokens()).toEqual(['a2', 'r2']);
      expect(document.cookie).toContain('lacylights_token=1');
      expect(deviceStatus).not.toHaveBeenCalled();
    });

    it('sets the session cookie again when the user is found', async () => {
      document.cookie = 'lacylights_token=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      await renderApp();

      expect(refreshFetch).not.toHaveBeenCalled();
      expect(document.cookie).toContain('lacylights_token=1');
    });

    it('shows the login page when the session ended on page load', async () => {
      me.mockReturnValue(null);
      refreshFetch.mockReturnValue(refused('session has expired'));
      await renderApp();

      expect(tokens()).toEqual([null, null]);
      expect(shown()).toBe('nobody');
      expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
    });

    it('falls back to an approved device when the session ended', async () => {
      me.mockReturnValue(null);
      refreshFetch.mockReturnValue(refused('session has expired'));
      deviceStatus.mockReturnValue(approvedDevice);
      await renderApp();

      expect(tokens()).toEqual([null, null]);
      expect(shown()).toBe('device@example.com');
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('shows the login page when another renewal ended the session on page load', async () => {
      me.mockImplementationOnce(endedElsewhere);
      await renderApp();

      expect(refreshFetch).not.toHaveBeenCalled();
      expect(shown()).toBe('nobody');
      expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
    });

    it('falls back to an approved device when another renewal ended the session', async () => {
      me.mockImplementationOnce(endedElsewhere);
      deviceStatus.mockReturnValue(approvedDevice);
      await renderApp();

      expect(shown()).toBe('device@example.com');
      expect(mockPush).not.toHaveBeenCalled();
      // Page load does this once. The handler for later ends did not run too.
      expect(deviceStatus).toHaveBeenCalledTimes(1);
      expect(resetStore).not.toHaveBeenCalled();
    });

    it('does not show the login page when someone logged out during page load', async () => {
      me.mockImplementationOnce(() => {
        clearTokens();
        return null;
      });
      await renderApp();

      expect(shown()).toBe('nobody');
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('loads the user when a late renewal works', async () => {
      me.mockImplementation(offline);
      refreshFetch.mockImplementation(offline);
      await renderApp();
      expect(shown()).toBe('nobody');

      me.mockReturnValue(user);
      refreshFetch.mockReturnValue(renewed);
      await advance(RENEWAL_CHECK_MS);

      expect(shown()).toBe('user@example.com');
      expect(reFetchQueries).toHaveBeenCalledTimes(1);
    });

    it('recovers when the network was down for the whole page load', async () => {
      authEnabled.mockImplementation(offline);
      me.mockImplementation(offline);
      refreshFetch.mockImplementation(offline);
      await renderApp();
      expect(shown()).toBe('nobody');
      expect(screen.getByTestId('auth')).toHaveTextContent('disabled');

      authEnabled.mockReturnValue(true);
      me.mockReturnValue(user);
      refreshFetch.mockReturnValue(renewed);
      await advance(RENEWAL_CHECK_MS);

      expect(shown()).toBe('user@example.com');
      expect(screen.getByTestId('auth')).toHaveTextContent('enabled');
      expect(document.cookie).toContain('lacylights_auth_enabled=true');
    });

    it('recovers when only the first check failed', async () => {
      authEnabled.mockImplementationOnce(offline);
      await renderApp();

      expect(shown()).toBe('user@example.com');
      expect(screen.getByTestId('auth')).toHaveTextContent('enabled');
    });

    it('runs page load only once', async () => {
      const { rerender } = await renderApp();
      mockRenders = 0; // new router objects again
      for (let i = 0; i < 10; i += 1) {
        rerender(app());
        await advance(0);
      }

      expect(authEnabled).toHaveBeenCalledTimes(1);
    });
  });

  describe('in the background', () => {
    it('renews in the background', async () => {
      await renderApp();
      await advance(9 * MINUTE);
      expect(refreshFetch).toHaveBeenCalledTimes(0);

      await advance(2 * MINUTE);
      expect(refreshFetch).toHaveBeenCalledTimes(1);
      expect(tokens()).toEqual(['a2', 'r2']);
    });

    it('does nothing when auth is off', async () => {
      authEnabled.mockReturnValue(false);
      await renderApp();
      await advance(60 * MINUTE);

      expect(refreshFetch).toHaveBeenCalledTimes(0);
      expect(tokens()).toEqual([FRESH_TOKEN, 'r1']);
    });

    it('does not load the user again for a normal renewal', async () => {
      await renderApp();
      await dispatch(LOGIN_RENEWED_EVENT);

      expect(me).toHaveBeenCalledTimes(1);
      expect(reFetchQueries).not.toHaveBeenCalled();
    });

    it('replaces a device login when a late renewal works', async () => {
      me.mockReturnValue(null);
      refreshFetch.mockImplementation(offline);
      deviceStatus.mockReturnValue(approvedDevice);
      await renderApp();
      expect(shown()).toBe('device@example.com');
      expect(document.cookie).toContain('lacylights_device_auth=1');

      me.mockReturnValue(user);
      refreshFetch.mockReturnValue(renewed);
      await advance(RENEWAL_CHECK_MS);

      expect(shown()).toBe('user@example.com');
      expect(screen.getByTestId('device')).toHaveTextContent('not-device');
      expect(document.cookie).not.toContain('lacylights_device_auth');
    });

    it('stays as it is when the user cannot be loaded after a renewal', async () => {
      me.mockReturnValue(null);
      refreshFetch.mockImplementation(offline);
      await renderApp();
      await dispatch(LOGIN_RENEWED_EVENT);

      expect(shown()).toBe('nobody');
      expect(reFetchQueries).not.toHaveBeenCalled();
    });

    it('does not bring back an earlier user when loading the user fails', async () => {
      await renderApp();
      await dispatch(LOGIN_ENDED_EVENT);
      me.mockImplementation(offline);
      await dispatch(LOGIN_RENEWED_EVENT);

      expect(me).toHaveBeenCalledTimes(2);
      expect(shown()).toBe('nobody');
    });

    it('ignores an error from refetching page data', async () => {
      me.mockReturnValueOnce(null);
      refreshFetch.mockImplementation(offline);
      await renderApp();
      reFetchQueries.mockRejectedValue(new Error('offline'));
      await dispatch(LOGIN_RENEWED_EVENT);

      expect(reFetchQueries).toHaveBeenCalledTimes(1);
      expect(shown()).toBe('user@example.com');
    });
  });

  describe('when the session ends later', () => {
    it('shows the login page when the session ends later', async () => {
      await renderApp();
      expect(shown()).toBe('user@example.com');
      await dispatch(LOGIN_ENDED_EVENT);

      expect(shown()).toBe('nobody');
      expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
      expect(resetStore).not.toHaveBeenCalled();
    });

    it('does not push the login page onto itself', async () => {
      window.history.pushState({}, '', '/login');
      await renderApp();
      await dispatch(LOGIN_ENDED_EVENT);

      expect(mockPush).not.toHaveBeenCalled();
    });

    it('refreshes page data after falling back to the device', async () => {
      deviceStatus.mockReturnValue(approvedDevice);
      await renderApp();
      resetStore.mockRejectedValue(new Error('offline')); // ignored, as in logout
      await dispatch(LOGIN_ENDED_EVENT);

      expect(shown()).toBe('device@example.com');
      expect(screen.getByTestId('device')).toHaveTextContent(/^device$/);
      expect(resetStore).toHaveBeenCalledTimes(1);
      expect(mockPush).not.toHaveBeenCalled();
    });
  });

  describe('the old data when the session ends', () => {
    it('is removed before the login page is shown', async () => {
      await renderApp();
      clearStore.mockRejectedValue(new Error('offline')); // ignored
      await dispatch(LOGIN_ENDED_EVENT);

      expect(clearStore).toHaveBeenCalledTimes(1);
      expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
      expect(clearStore.mock.invocationCallOrder[0]).toBeLessThan(
        mockPush.mock.invocationCallOrder[0]
      );
    });

    it('is removed on the login page too', async () => {
      window.history.pushState({}, '', '/login');
      await renderApp();
      await dispatch(LOGIN_ENDED_EVENT);

      expect(clearStore).toHaveBeenCalledTimes(1);
    });

    it('is removed during page load before the login page is shown', async () => {
      me.mockImplementationOnce(endedElsewhere);
      await renderApp();

      expect(clearStore).toHaveBeenCalledTimes(1);
      expect(clearStore.mock.invocationCallOrder[0]).toBeLessThan(
        mockPush.mock.invocationCallOrder[0]
      );
    });

    it('is removed during page load when a device takes over', async () => {
      me.mockImplementationOnce(endedElsewhere);
      deviceStatus.mockReturnValue(approvedDevice);
      await renderApp();

      expect(clearStore).toHaveBeenCalledTimes(1);
      expect(shown()).toBe('device@example.com');
    });

    it('is kept during page load when nothing ended', async () => {
      me.mockReturnValue(null);
      refreshFetch.mockImplementation(offline);
      await renderApp();

      expect(clearStore).not.toHaveBeenCalled();
    });

    it('shows that auth is on when a device takes over after a failed check', async () => {
      authEnabled.mockImplementation(offline);
      me.mockImplementation(offline);
      refreshFetch.mockImplementation(offline);
      deviceStatus.mockReturnValue(approvedDevice);
      await renderApp();
      expect(screen.getByTestId('auth')).toHaveTextContent('disabled');

      refreshFetch.mockReturnValue(refused('session has expired'));
      await advance(RENEWAL_CHECK_MS);

      expect(shown()).toBe('device@example.com');
      expect(screen.getByTestId('auth')).toHaveTextContent('enabled');
      expect(document.cookie).toContain('lacylights_auth_enabled=true');
    });
  });

  describe('when another tab changes the login', () => {
    it('shows the login page after a sign-out elsewhere', async () => {
      await renderApp();
      signOutElsewhere();
      await advance(0);

      expect(shown()).toBe('nobody');
      expect(clearStore).toHaveBeenCalledTimes(1);
      expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
    });

    it('uses an approved device after a sign-out elsewhere', async () => {
      deviceStatus.mockReturnValue(approvedDevice);
      await renderApp();
      signOutElsewhere();
      await advance(0);

      expect(shown()).toBe('device@example.com');
      expect(resetStore).toHaveBeenCalledTimes(1);
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('loads the user after a sign-in elsewhere', async () => {
      clearTokens();
      await renderApp();
      expect(shown()).toBe('nobody');

      signInElsewhere();
      await advance(0);

      expect(shown()).toBe('user@example.com');
      expect(reFetchQueries).toHaveBeenCalledTimes(1);
      expect(resetStore).not.toHaveBeenCalled();
    });

    it('changes nothing for a normal renewal elsewhere', async () => {
      await renderApp();
      storeTokens(FRESH_TOKEN, 'r2');
      storageEvent('r1', 'r2');
      await advance(0);

      expect(shown()).toBe('user@example.com');
      expect(me).toHaveBeenCalledTimes(1);
      expect(deviceStatus).not.toHaveBeenCalled();
      expect(resetStore).not.toHaveBeenCalled();
      expect(clearStore).not.toHaveBeenCalled();
      expect(reFetchQueries).not.toHaveBeenCalled();
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('does nothing for a sign-out elsewhere when auth is off', async () => {
      authEnabled.mockReturnValue(false);
      await renderApp();
      signOutElsewhere();
      await advance(0);

      expect(deviceStatus).not.toHaveBeenCalled();
      expect(clearStore).not.toHaveBeenCalled();
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('stays on the login page after a sign-out elsewhere', async () => {
      window.history.pushState({}, '', '/login');
      clearTokens();
      await renderApp();
      deviceStatus.mockClear();
      signOutElsewhere();
      await advance(60 * MINUTE);

      expect(mockPush).not.toHaveBeenCalled();
      expect(authEnabled).toHaveBeenCalledTimes(1);
      expect(deviceStatus).toHaveBeenCalledTimes(1);
    });

    it('opens the login page once for two ends at the same time', async () => {
      await renderApp();
      signOutElsewhere();
      window.dispatchEvent(new CustomEvent(LOGIN_ENDED_EVENT));
      await advance(0);

      expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
    });

    it('opens the login page once for a sign-out elsewhere during page load', async () => {
      // `me` still answers with the old user
      const release = hold('GetMe');
      await renderApp();
      signOutElsewhere();
      release();
      await advance(60 * MINUTE);

      expect(shown()).toBe('nobody');
      expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
      expect(authEnabled).toHaveBeenCalledTimes(1);
    });

    it('ends with the new user when all of it happens during page load', async () => {
      const release = hold('GetMe');
      await renderApp();
      signOutElsewhere();
      signInElsewhere();
      release();
      me.mockReturnValueOnce(user).mockReturnValue(newUser);
      await advance(0);

      expect(shown()).toBe('new@example.com');
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('loads the user after a sign-in elsewhere during page load', async () => {
      clearTokens();
      const release = hold('CheckDeviceAuthorization');
      await renderApp();
      signInElsewhere();
      release();
      await advance(0);

      expect(shown()).toBe('user@example.com');
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('ends with the new user after a sign-out and sign-in elsewhere', async () => {
      const release = hold('CheckDeviceAuthorization');
      await renderApp();
      me.mockReturnValue(newUser);
      signOutElsewhere();
      signInElsewhere(); // before the device check is answered
      release();
      await advance(0);

      expect(shown()).toBe('new@example.com');
      expect(resetStore).toHaveBeenCalledTimes(1); // the old user's data is gone
      expect(clearStore).not.toHaveBeenCalled();
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('ends with the new user when the sign-out is heard after the sign-in', async () => {
      await renderApp();
      me.mockReturnValue(newUser);
      storeTokens(FRESH_TOKEN, 'r9');
      storageEvent('r1', null);
      storageEvent(null, 'r9');
      await advance(0);

      expect(shown()).toBe('new@example.com');
      expect(resetStore).toHaveBeenCalledTimes(1);
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('keeps the new user when the device is approved late', async () => {
      const release = hold('CheckDeviceAuthorization');
      deviceStatus.mockReturnValue(approvedDevice);
      await renderApp();
      me.mockReturnValue(newUser);
      signOutElsewhere();
      await advance(0);
      signInElsewhere();
      await advance(0);
      expect(shown()).toBe('new@example.com');

      release();
      await advance(0);

      expect(shown()).toBe('new@example.com');
      expect(screen.getByTestId('device')).toHaveTextContent('not-device');
      expect(document.cookie).not.toContain('lacylights_device_auth');
    });

    it('ignores a device answer that arrives while the new user is loaded', async () => {
      const releaseDevice = hold('CheckDeviceAuthorization');
      deviceStatus.mockReturnValue(approvedDevice);
      await renderApp();
      const releaseMe = hold('GetMe');
      me.mockReturnValue(newUser);
      signOutElsewhere();
      signInElsewhere();
      releaseDevice();
      await advance(0);
      expect(shown()).toBe('nobody');
      expect(document.cookie).not.toContain('lacylights_device_auth');

      releaseMe();
      await advance(0);
      expect(shown()).toBe('new@example.com');
    });

    it('removes the old data even when the new user cannot be loaded', async () => {
      const release = hold('CheckDeviceAuthorization');
      await renderApp();
      me.mockImplementation(offline);
      signOutElsewhere();
      signInElsewhere();
      release();
      await advance(0);

      expect(shown()).toBe('nobody');
      expect(resetStore).toHaveBeenCalledTimes(1);
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('does not show a user who signed out while the page loaded them', async () => {
      clearTokens();
      await renderApp();
      const release = hold('GetMe');
      signInElsewhere();
      await advance(0);
      signOutElsewhere();
      release();
      await advance(0);

      expect(shown()).toBe('nobody');
      expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
    });

    it('keeps page data at a later sign-in, once the old data is gone', async () => {
      await renderApp();
      signOutElsewhere();
      await advance(0);
      signInElsewhere();
      await advance(0);

      expect(shown()).toBe('user@example.com');
      expect(clearStore).toHaveBeenCalledTimes(1);
      expect(resetStore).not.toHaveBeenCalled();
    });
  });

  describe('while the device check after an end is waiting', () => {
    it.each([
      ['sign-in', () => auth.login('new@example.com', 'x')],
      ['registration', () => auth.register({ email: 'new@example.com', password: 'x' })],
    ])('a %s on this page wins', async (_name, signIn) => {
      deviceStatus.mockReturnValue(approvedDevice);
      const { unmount } = await renderApp();
      const release = hold('CheckDeviceAuthorization');
      signOutElsewhere();
      await advance(0);

      me.mockReturnValue(newUser);
      await act(async () => { await signIn(); });
      expect(resetStore).toHaveBeenCalledTimes(1); // the old user's data is gone
      release();
      await advance(0);

      expect(shown()).toBe('new@example.com');
      expect(screen.getByTestId('device')).toHaveTextContent('not-device');
      expect(tokens()).toEqual([FRESH_TOKEN, 'r9']);
      expect(clearStore).not.toHaveBeenCalled();
      expect(resetStore).toHaveBeenCalledTimes(1);
      expect(mockPush).not.toHaveBeenCalled();

      // Leaving the login page keeps the new user's data
      unmount();
      expect(clearStore).not.toHaveBeenCalled();
    });

    it.each([
      ['sign-out', () => auth.logout()],
      ['sign-out everywhere', () => auth.logoutAll()],
    ])('a %s on this page wins', async (_name, signOut) => {
      deviceStatus.mockReturnValue(approvedDevice);
      const { unmount } = await renderApp();
      const release = hold('CheckDeviceAuthorization');
      signOutElsewhere();
      await advance(0);

      let done: Promise<void> | undefined;
      act(() => { done = signOut(); });
      await advance(0);
      release();
      await act(async () => { await done; });
      await advance(0);

      expect(shown()).toBe('device@example.com');
      expect(mockPush).not.toHaveBeenCalled();

      unmount();
      expect(clearStore).not.toHaveBeenCalled();
    });

    it.each([
      ['sign-out', () => auth.logout()],
      ['sign-out everywhere', () => auth.logoutAll()],
    ])('a sign-in elsewhere wins over a %s on this page', async (_name, signOut) => {
      deviceStatus.mockReturnValue(approvedDevice);
      await renderApp();
      const release = hold('CheckDeviceAuthorization');
      let done: Promise<void> | undefined;
      act(() => { done = signOut(); });
      await advance(0);

      me.mockReturnValue(newUser);
      signInElsewhere();
      await advance(0);
      release();
      await act(async () => { await done; });
      await advance(0);

      expect(shown()).toBe('new@example.com');
      expect(screen.getByTestId('device')).toHaveTextContent('not-device');
      expect(document.cookie).not.toContain('lacylights_device_auth');
    });

    it('leaving the page removes the old data and opens no login page', async () => {
      const { unmount } = await renderApp();
      const release = hold('CheckDeviceAuthorization');
      signOutElsewhere();
      await advance(0);
      expect(clearStore).not.toHaveBeenCalled();

      unmount();
      expect(clearStore).toHaveBeenCalledTimes(1);
      release();
      await advance(0);

      expect(clearStore).toHaveBeenCalledTimes(1);
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('a late answer changes nothing after the page was left', async () => {
      const { unmount } = await renderApp();
      const release = hold('CheckDeviceAuthorization');
      signOutElsewhere();
      await advance(0);
      unmount();

      // The next page uses the device
      document.cookie = 'lacylights_device_auth=1; path=/';
      release();
      await advance(0);

      expect(document.cookie).toContain('lacylights_device_auth=1');
    });

    it('a sign-in elsewhere replaces a device whose data is still loading', async () => {
      deviceStatus.mockReturnValue(approvedDevice);
      let loaded!: () => void;
      await renderApp();
      resetStore.mockReturnValueOnce(new Promise<void>((resolve) => { loaded = resolve; }));
      signOutElsewhere();
      await advance(0);
      me.mockReturnValue(newUser);
      signInElsewhere();
      await advance(0);
      loaded();
      await advance(0);

      expect(shown()).toBe('new@example.com');
      expect(screen.getByTestId('device')).toHaveTextContent('not-device');
      expect(resetStore).toHaveBeenCalledTimes(2); // also removes what the device loaded
    });

    it('a sign-out elsewhere wins while the data of a new user is still loading', async () => {
      await renderApp();
      let loaded!: () => void;
      reFetchQueries.mockReturnValueOnce(new Promise((resolve) => { loaded = () => resolve([]); }));
      await dispatch(LOGIN_ENDED_EVENT);
      mockPush.mockReset();
      signInElsewhere();
      await advance(0);
      signOutElsewhere();
      await advance(0);
      loaded();
      await advance(0);

      expect(shown()).toBe('nobody');
      expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
    });

    it('once a device took over, a sign-in elsewhere removes no old data again', async () => {
      deviceStatus.mockReturnValue(approvedDevice);
      await renderApp();
      signOutElsewhere();
      await advance(0);
      expect(resetStore).toHaveBeenCalledTimes(1);
      signInElsewhere();
      await advance(0);

      expect(shown()).toBe('user@example.com');
      expect(resetStore).toHaveBeenCalledTimes(1);
    });

    it('leaving the page removes nothing when no login ended', async () => {
      const { unmount } = await renderApp();
      unmount();

      expect(clearStore).not.toHaveBeenCalled();
    });
  });

  describe('refresh()', () => {
    it('refresh() uses the shared renewal', async () => {
      await renderApp();
      me.mockReturnValue({ ...user, email: 'updated@example.com' });

      await act(async () => {
        await Promise.all([auth.refresh(), auth.refresh()]);
      });
      expect(refreshFetch).toHaveBeenCalledTimes(1);
      expect(tokens()).toEqual(['a2', 'r2']);
      expect(shown()).toBe('updated@example.com');

      refreshFetch.mockImplementation(offline);
      await act(async () => {
        await expect(auth.refresh()).rejects.toThrow('Token refresh failed');
      });
      expect(tokens()).toEqual(['a2', 'r2']);
    });

    it('refresh() needs a refresh token', async () => {
      await renderApp();
      localStorage.removeItem('refreshToken');

      await expect(auth.refresh()).rejects.toThrow('No refresh token available');
    });
  });
});
