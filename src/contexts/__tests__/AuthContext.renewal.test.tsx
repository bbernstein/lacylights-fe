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
};

const serverLink = new ApolloLink(
  (operation) =>
    new Observable<FetchResult>((observer) => {
      try {
        observer.next({ data: answers[operation.operationName]() });
        observer.complete();
      } catch (error) {
        observer.error(error);
      }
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

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    localStorage.clear();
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
