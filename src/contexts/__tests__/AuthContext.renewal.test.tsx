import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { ApolloClient, ApolloLink, FetchResult, Observable } from '@apollo/client';
import { MockedProvider } from '@apollo/client/testing';
import { GraphQLError } from 'graphql';
import {
  LOGIN_ENDED_EVENT,
  LOGIN_RENEWED_EVENT,
  RENEWAL_CHECK_MS,
  resetAuthRenewalForTests,
} from '@/lib/auth-renewal';
import { clearTokens, storeTokens } from '@/lib/auth-storage';
import { openPage, reloadPage } from '@/lib/page-load';
import { UserRole } from '@/types';
import { AuthProvider, useAuth } from '../AuthContext';

// What one page does. AuthContext.reload.test.tsx has tests across page loads.

jest.mock('@/lib/device', () => ({
  ...jest.requireActual('@/lib/device'),
  getOrCreateDeviceId: () => 'test-device-fingerprint',
}));
jest.mock('@/lib/page-load', () => ({ reloadPage: jest.fn(), openPage: jest.fn() }));

const NOW = new Date('2026-12-02T12:00:00Z').getTime();
const MINUTE = 60 * 1000;
const LOGIN_URL = '/login?redirect=%2Flooks%2F%3Fa%3D1';
/** How often a waiting page asks the server. */
const WAITING_CHECK_MS = 5_000;
/** When a waiting page stops waiting for an answer. */
const WAITING_TIMEOUT_MS = 30_000;

/** A token that lives 15 minutes. */
const tokenOf = (uid: string) => {
  const payload = { uid, iat: NOW / 1000, exp: NOW / 1000 + 900 };
  return `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;
};
const FRESH_TOKEN = tokenOf('user-1');
const OTHER_TOKEN = tokenOf('user-2');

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
const otherUser = { ...user, id: 'user-2', email: 'other@example.com' };

const deviceUser = {
  __typename: 'User',
  id: 'device-user-1',
  email: 'device@example.com',
  name: 'Device User',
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
    defaultUser: deviceUser,
    groups: [],
  },
  defaultUser: { ...deviceUser, role: UserRole.USER, createdAt: '2026-01-01T00:00:00Z' },
};

const unknownDevice = {
  __typename: 'DeviceAuthStatus',
  isAuthorized: false,
  isPending: false,
  device: null,
  defaultUser: null,
};

const signInPayload = {
  __typename: 'AuthPayload',
  user: { ...otherUser, __typename: 'User' },
  accessToken: OTHER_TOKEN,
  refreshToken: 'r9',
  expiresAt: '2026-12-02T12:15:00Z',
};

const offline = () => { throw new Error('offline'); };

/** The server answers with an error instead of data. */
class Refusal extends Error {}
const refusedByServer = () => { throw new Refusal('internal error'); };

// The server's answers. A test makes one throw to take the network down.
const authEnabled = jest.fn<boolean, []>();
const me = jest.fn<typeof user | null, []>();
const deviceStatus = jest.fn<typeof approvedDevice | typeof unknownDevice, []>();
const logout = jest.fn<boolean, []>();
/** Answers renewal requests, which do not go through Apollo. */
const refreshFetch = jest.fn<unknown, []>();

const answers: Record<string, () => Record<string, unknown>> = {
  GetAuthEnabled: () => ({ authEnabled: authEnabled() }),
  GetMe: () => ({ me: me() }),
  CheckDeviceAuthorization: () => ({ checkDeviceAuthorization: deviceStatus() }),
  Login: () => ({ login: signInPayload }),
  Register: () => ({ register: signInPayload }),
  Logout: () => ({ logout: logout() }),
  LogoutAll: () => ({ logoutAll: logout() }),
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
          if (error instanceof Refusal) {
            observer.next({ data: null, errors: [new GraphQLError(error.message)] });
            observer.complete();
          } else {
            observer.error(error);
          }
        }
      };
      // Like HttpLink: a request whose signal is aborted fails
      const signal: AbortSignal | undefined = operation.getContext().fetchOptions?.signal;
      signal?.addEventListener('abort', () => observer.error(new Error('aborted')));
      const wait = held[operation.operationName];
      if (wait) void wait.then(answer);
      else answer();
    })
);

const renewed = { data: { refreshToken: { accessToken: 'a2', refreshToken: 'r2' } } };
const refused = (message: string) => ({ data: null, errors: [{ message }] });
/** `me` is refused until the login was renewed. */
const meOnceRenewed = () => (localStorage.getItem('token') === 'a2' ? user : null);

/** What the browser sends to this tab after another tab changed the login. */
const storageEvent = (oldValue: string | null, newValue: string | null) =>
  window.dispatchEvent(
    new StorageEvent('storage', { key: 'refreshToken', oldValue, newValue, storageArea: localStorage })
  );

// Login changes, here or in another tab. Each one is only an event for the page.
const endHere = () => {
  clearTokens();
  window.dispatchEvent(new CustomEvent(LOGIN_ENDED_EVENT));
};
const signOutElsewhere = () => {
  clearTokens();
  storageEvent('r1', null);
};
const signInElsewhere = () => {
  storeTokens(OTHER_TOKEN, 'r9');
  storageEvent(null, 'r9');
};
const otherPersonElsewhere = () => {
  storeTokens(OTHER_TOKEN, 'r9');
  storageEvent('r1', 'r9');
};
const renewalHere = () => {
  storeTokens(FRESH_TOKEN, 'r2');
  window.dispatchEvent(new CustomEvent(LOGIN_RENEWED_EVENT));
};
const renewalElsewhere = () => {
  storeTokens(FRESH_TOKEN, 'r2');
  storageEvent('r1', 'r2');
};
const unreadableRenewalElsewhere = () => {
  storeTokens('a2', 'r2');
  storageEvent('r1', 'r2');
};
/** The same person again; the browser tells this tab late. */
const samePersonAgainElsewhere = () => {
  storeTokens(FRESH_TOKEN, 'r9');
  storageEvent('r1', null);
  storageEvent(null, 'r9');
};
/** Somebody else; the browser tells this tab late. */
const signOutAndInElsewhere = () => {
  storeTokens(OTHER_TOKEN, 'r9');
  storageEvent('r1', null);
  storageEvent(null, 'r9');
};
/** Two ends at the same time. */
const endTwice = () => {
  signOutElsewhere();
  endHere();
};
const named = (changes: Array<() => void>) =>
  changes.map((change): [string, () => void] => [change.name, change]);
const ENDS = [endHere, signOutElsewhere, endTwice];
const RENEWALS = [renewalHere, renewalElsewhere, unreadableRenewalElsewhere];
const OTHER_PERSON = [otherPersonElsewhere, signOutAndInElsewhere];
const ALL = [...ENDS, ...RENEWALS, ...OTHER_PERSON, signInElsewhere];

const tokens = () => [localStorage.getItem('token'), localStorage.getItem('refreshToken')];
/** The e-mail that the person can see, or 'hidden'. */
const shown = () => {
  const element = screen.queryByTestId('user');
  return !element || element.closest('[hidden]') ? 'hidden' : element.textContent;
};
const isWaiting = () => screen.queryByText(/did not confirm your login/) !== null;
/** The page loads that the page asked for. */
const pageLoads = () => [
  ...jest.mocked(reloadPage).mock.calls.map(() => 'reload'),
  ...jest.mocked(openPage).mock.calls.map(([url]) => url),
];
const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

async function after(change: () => void) {
  act(change);
  await advance(0);
}

let auth: ReturnType<typeof useAuth>;

function Page() {
  auth = useAuth();
  return (
    <>
      <p data-testid="user">{auth.user?.email ?? 'nobody'}</p>
      <p data-testid="device">{auth.isDeviceAuth ? 'device' : 'not-device'}</p>
    </>
  );
}

async function renderApp() {
  const view = render(
    <MockedProvider link={serverLink}>
      <AuthProvider>
        <Page />
      </AuthProvider>
    </MockedProvider>
  );
  await advance(0);
  return view;
}

/** A page that shows nobody, and no login is stored. */
async function renderWithNobody() {
  clearTokens();
  const view = await renderApp();
  expect(shown()).toBe('nobody');
  return view;
}

/** A page that shows the device. */
async function renderWithDevice() {
  clearTokens();
  deviceStatus.mockReturnValue(approvedDevice);
  const view = await renderApp();
  expect(shown()).toBe('device@example.com');
  return view;
}

/** A page that waits for the server, because the user could not be loaded. */
async function renderWaiting() {
  me.mockImplementation(offline);
  refreshFetch.mockImplementation(offline);
  const view = await renderApp();
  expect(isWaiting()).toBe(true);
  return view;
}

describe('AuthContext login renewal', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    localStorage.clear();
    held = {};
    resetAuthRenewalForTests();
    for (const name of ['lacylights_auth_enabled', 'lacylights_device_auth', 'lacylights_token']) {
      document.cookie = `${name}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
    }
    window.history.pushState({}, '', '/looks/?a=1');
    jest.mocked(reloadPage).mockReset();
    jest.mocked(openPage).mockReset();
    authEnabled.mockReset().mockReturnValue(true);
    me.mockReset().mockReturnValue(user);
    deviceStatus.mockReset().mockReturnValue(unknownDevice);
    logout.mockReset().mockReturnValue(true);
    refreshFetch.mockReset().mockReturnValue(renewed);
    global.fetch = jest.fn(async (url: string) =>
      url === '/api/config' ? { ok: false } : { ok: true, json: async () => refreshFetch() }
    ) as unknown as typeof fetch;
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
      expect(shown()).toBe('hidden');
      expect(pageLoads()).toEqual([]);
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
      expect(pageLoads()).toEqual([]);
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
      expect(shown()).toBe('hidden');
      expect(pageLoads()).toEqual([LOGIN_URL]);
    });

    it('shows the login page when another renewal ended the session on page load', async () => {
      me.mockImplementationOnce(() => {
        endHere();
        return null;
      });
      await renderApp();

      expect(refreshFetch).not.toHaveBeenCalled();
      expect(shown()).toBe('hidden');
      expect(pageLoads()).toEqual([LOGIN_URL]);
    });

    it('does not show the login page when someone logged out during page load', async () => {
      me.mockImplementationOnce(() => {
        clearTokens(); // without an event
        return null;
      });
      await renderApp();

      expect(shown()).toBe('nobody');
      expect(pageLoads()).toEqual([]);
    });

    it.each(['GetAuthEnabled', 'GetMe'])('hears an end while it waits for %s', async (name) => {
      const release = hold(name);
      await renderApp();
      await after(endHere);
      expect(pageLoads()).toEqual([LOGIN_URL]); // at once

      authEnabled.mockImplementation(offline);
      release(); // `me` still answers with the old user
      await advance(60 * MINUTE);
      expect(shown()).toBe('hidden');
      expect(pageLoads()).toEqual([LOGIN_URL]);
    });

    it('does nothing once the page was left', async () => {
      const release = hold('GetMe');
      const { unmount } = await renderApp();
      unmount();
      await after(endHere);
      release();
      await advance(60 * MINUTE);

      expect(pageLoads()).toEqual([]);
    });

    it.each(named(RENEWALS))('goes on as usual at %s', async (_name, renewal) => {
      const release = hold('GetMe');
      await renderApp();
      await after(renewal);
      release();
      await advance(MINUTE);

      expect(shown()).toBe('user@example.com');
      expect(pageLoads()).toEqual([]);
    });

    it('loads the page again when the login changed hands without an event', async () => {
      const release = hold('GetMe');
      await renderApp();
      storeTokens(OTHER_TOKEN, 'r9');
      release(); // `me` still answers with the old user
      await advance(0);

      expect(shown()).toBe('hidden');
      expect(pageLoads()).toEqual(['reload']);
    });

    it('does not use the device while a login is stored', async () => {
      me.mockReturnValue(null);
      refreshFetch.mockImplementation(offline);
      deviceStatus.mockReturnValue(approvedDevice);
      await renderApp();

      expect(deviceStatus).not.toHaveBeenCalled();
      expect(isWaiting()).toBe(true);
    });

    it('loads a user who signed in while the device was checked', async () => {
      clearTokens();
      window.history.pushState({}, '', '/login');
      me.mockReturnValue(otherUser);
      const release = hold('CheckDeviceAuthorization');
      await renderApp();
      await after(signInElsewhere);
      document.cookie = 'lacylights_token=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      release();
      await advance(0);

      expect(shown()).toBe('other@example.com');
      expect(document.cookie).toContain('lacylights_token=1');
      expect(pageLoads()).toEqual([]);
    });
  });

  describe('after page load', () => {
    it('renews in the background', async () => {
      await renderApp();
      await advance(9 * MINUTE);
      expect(refreshFetch).toHaveBeenCalledTimes(0);

      await advance(2 * MINUTE);
      expect(refreshFetch).toHaveBeenCalledTimes(1);
      expect(tokens()).toEqual(['a2', 'r2']);
      expect(shown()).toBe('user@example.com');
      expect(pageLoads()).toEqual([]);
    });

    it('does nothing when auth is off', async () => {
      authEnabled.mockReturnValue(false);
      await renderApp();
      await advance(60 * MINUTE);

      expect(refreshFetch).toHaveBeenCalledTimes(0);
      expect(tokens()).toEqual([FRESH_TOKEN, 'r1']);
      expect(authEnabled).toHaveBeenCalledTimes(1);
      expect(shown()).toBe('nobody');
      expect(pageLoads()).toEqual([]);
    });

    it.each(named(RENEWALS))('loads nothing at %s', async (_name, renewal) => {
      const resetStore = jest.spyOn(ApolloClient.prototype, 'resetStore');
      await renderApp();
      await after(renewal);

      expect(me).toHaveBeenCalledTimes(1);
      expect(deviceStatus).not.toHaveBeenCalled();
      expect(resetStore).not.toHaveBeenCalled();
    });

    it('does nothing for a sign-out elsewhere when auth is off', async () => {
      authEnabled.mockReturnValue(false);
      await renderApp();
      await after(signOutElsewhere);

      expect(deviceStatus).not.toHaveBeenCalled();
      expect(shown()).toBe('nobody');
      expect(pageLoads()).toEqual([]);
    });

    it.each<[string, () => unknown]>([
      ['the network is down', () => Promise.reject(new Error('offline'))],
      ['the server answers with HTTP 500', () => ({ ok: false, status: 500 })],
      ['the server does not answer', () => new Promise(() => {})],
      ['the error text is unknown', () => ({ ok: true, json: async () => refused('odd') })],
    ])('keeps the login and the page when %s', async (_name, answer) => {
      await renderApp();
      const trouble = jest.fn(async () => answer());
      global.fetch = trouble as unknown as typeof fetch;
      await advance(60 * MINUTE);

      expect(trouble.mock.calls.length).toBeGreaterThan(10);
      expect(tokens()).toEqual([FRESH_TOKEN, 'r1']);
      expect(shown()).toBe('user@example.com');
      expect(pageLoads()).toEqual([]);
    });
  });

  describe('while the page waits for the server', () => {
    it('hides its content and offers to sign in again', async () => {
      await renderWaiting();

      expect(screen.getByTestId('user')).not.toBeVisible();
      expect(screen.getByRole('link', { name: 'Sign in again' })).toHaveAttribute('href', LOGIN_URL);
    });

    it('loads the user when a late renewal works', async () => {
      await renderWaiting();
      me.mockImplementation(meOnceRenewed);
      await advance(2 * RENEWAL_CHECK_MS);
      expect(shown()).toBe('hidden');
      expect(pageLoads()).toEqual([]);

      refreshFetch.mockReturnValue(renewed);
      await advance(2 * RENEWAL_CHECK_MS);
      expect(shown()).toBe('hidden');
      expect(pageLoads()).toEqual(['reload']);
    });

    it('recovers when the network was down for the whole page load', async () => {
      authEnabled.mockImplementation(offline);
      me.mockImplementation(offline);
      refreshFetch.mockImplementation(offline);
      jest.setSystemTime(NOW + 20 * MINUTE); // the login is due, only the timer can renew it
      await renderApp();
      await advance(MINUTE);
      expect(isWaiting()).toBe(true);
      expect(screen.queryByTestId('user')).not.toBeInTheDocument(); // not even hidden
      expect(pageLoads()).toEqual([]);

      authEnabled.mockReturnValue(true);
      me.mockImplementation(meOnceRenewed);
      refreshFetch.mockReturnValue(renewed);
      await advance(RENEWAL_CHECK_MS + WAITING_CHECK_MS);
      expect(pageLoads()).toEqual(['reload']);
    });

    it('recovers when only the first check failed', async () => {
      authEnabled.mockImplementationOnce(offline);
      await renderApp();
      expect(isWaiting()).toBe(true);
      expect(screen.queryByTestId('user')).not.toBeInTheDocument();

      await advance(WAITING_CHECK_MS);
      expect(pageLoads()).toEqual(['reload']);
    });

    it('does not ask again while a question is open', async () => {
      await renderWaiting();
      authEnabled.mockClear();
      me.mockReset().mockReturnValue(user);
      const release = hold('GetMe');
      await advance(WAITING_TIMEOUT_MS);
      expect(authEnabled).toHaveBeenCalledTimes(1);

      release();
      await advance(0);
      expect(pageLoads()).toEqual(['reload']);
    });

    it.each(['GetAuthEnabled', 'GetMe'])('asks again when %s gets no answer', async (name) => {
      await renderWaiting();
      me.mockReset().mockReturnValue(user);
      hold(name);
      await advance(WAITING_CHECK_MS);
      delete held[name]; // only later requests are answered
      await advance(WAITING_TIMEOUT_MS - WAITING_CHECK_MS);
      expect(pageLoads()).toEqual([]);

      await advance(2 * WAITING_CHECK_MS);
      expect(pageLoads()).toEqual(['reload']);
    });

    it('ignores an answer that arrives after the page was left', async () => {
      const { unmount } = await renderWaiting();
      me.mockReset().mockReturnValue(user);
      const release = hold('GetMe');
      await advance(WAITING_CHECK_MS);
      unmount();
      release();
      await advance(MINUTE);

      expect(me).toHaveBeenCalledTimes(1);
      expect(pageLoads()).toEqual([]);
    });
  });

  // The rows of the design's state table
  const onLoginPage = (open: () => Promise<unknown>) => async () => {
    window.history.pushState({}, '', '/login?redirect=%2Flooks%2F');
    await open();
  };
  const open = {
    loading: async () => {
      clearTokens();
      hold('GetAuthEnabled');
      await renderApp();
    },
    failing: async () => {
      me.mockImplementation(offline);
      refreshFetch.mockImplementation(offline);
      await renderApp();
    },
  };
  describe.each<[string, () => Promise<unknown>, string, Array<() => void>, Array<() => void>, Array<() => void>]>([
    // page, how to open it, what it shows, login page at, reload at, nothing at
    ['a page with a user', renderApp, 'user@example.com', ENDS, OTHER_PERSON, [...RENEWALS, samePersonAgainElsewhere]],
    ['a page with nobody', renderWithNobody, 'nobody', ENDS, [signInElsewhere], []],
    ['a page with a device', renderWithDevice, 'device@example.com', [], [signInElsewhere], [...ENDS, ...RENEWALS]],
    ['a page that loads', open.loading, 'hidden', ENDS, [signInElsewhere], RENEWALS],
    ['a page that waits', renderWaiting, 'hidden', ENDS, [signInElsewhere, signOutAndInElsewhere], RENEWALS],
    ['the login page with nobody', onLoginPage(renderWithNobody), 'nobody', [], [], ALL],
    ['the login page with a user', onLoginPage(renderApp), 'user@example.com', [], [], ALL],
    ['the login page with a device', onLoginPage(renderWithDevice), 'device@example.com', [], [], ALL],
    ['the login page that loads', onLoginPage(open.loading), 'hidden', [], [], ALL],
    ['the login page with a failing server', onLoginPage(open.failing), 'nobody', [], [], ALL],
  ])('%s', (_page, openIt, shows, loginAt, reloadAt, nothingAt) => {
    const expectAfter = async (change: () => void, expected: string[]) => {
      await openIt();
      expect(shown()).toBe(shows);
      act(change);
      expect(shown()).toBe(expected.length ? 'hidden' : shows); // at once

      await advance(10 * MINUTE);
      expect(shown()).toBe(expected.length ? 'hidden' : shows);
      expect(pageLoads()).toEqual(expected);
    };

    if (loginAt.length) {
      it.each(named(loginAt))('opens the login page once at %s', (_name, change) => expectAfter(change, [LOGIN_URL]));
    }
    if (reloadAt.length) {
      it.each(named(reloadAt))('loads again once at %s', (_name, change) => expectAfter(change, ['reload']));
    }
    if (nothingAt.length) {
      it.each(named(nothingAt))('does nothing at %s', (_name, change) => expectAfter(change, []));
    }
  });

  describe('changes on this page', () => {
    it.each([
      ['sign-in', () => auth.login('other@example.com', 'x')],
      ['registration', () => auth.register({ email: 'other@example.com', password: 'x' })],
    ])('a %s shows the new user without a page load', async (_name, signIn) => {
      window.history.pushState({}, '', '/login');
      const resetStore = jest.spyOn(ApolloClient.prototype, 'resetStore');
      await renderWithNobody();
      me.mockReturnValue(otherUser);
      await act(async () => { await signIn(); });
      await advance(MINUTE);

      expect(shown()).toBe('other@example.com');
      expect(tokens()).toEqual([OTHER_TOKEN, 'r9']);
      expect(resetStore).toHaveBeenCalledTimes(1);
      expect(pageLoads()).toEqual([]);
    });

    it('a sign-in replaces the device without a page load', async () => {
      window.history.pushState({}, '', '/login');
      await renderWithDevice();
      me.mockReturnValue(otherUser);
      await act(async () => { await auth.login('other@example.com', 'x'); });
      await advance(MINUTE);

      expect(shown()).toBe('other@example.com');
      expect(screen.getByTestId('device')).toHaveTextContent('not-device');
      expect(document.cookie).not.toContain('lacylights_device_auth');
      expect(pageLoads()).toEqual([]);
    });

    const SIGN_OUTS: Array<[string, () => Promise<void>]> = [
      ['sign-out', () => auth.logout()],
      ['sign-out everywhere', () => auth.logoutAll()],
    ];

    it.each(SIGN_OUTS)('a %s shows nobody without a page load', async (_name, signOut) => {
      const resetStore = jest.spyOn(ApolloClient.prototype, 'resetStore');
      await renderApp();
      await act(async () => { await signOut(); });
      await advance(MINUTE);

      expect(shown()).toBe('nobody');
      expect(tokens()).toEqual([null, null]);
      expect(resetStore).toHaveBeenCalledTimes(1);
      expect(pageLoads()).toEqual([]);
    });

    it.each(SIGN_OUTS)('a %s shows an approved device without a page load', async (_name, signOut) => {
      deviceStatus.mockReturnValue(approvedDevice);
      await renderApp();
      await act(async () => { await signOut(); });
      await advance(MINUTE);

      expect(shown()).toBe('device@example.com');
      expect(document.cookie).toContain('lacylights_device_auth=1');
      expect(pageLoads()).toEqual([]);
    });

    it.each(SIGN_OUTS)('a %s leaves once if its request ends the login', async (_name, signOut) => {
      await renderApp();
      logout.mockImplementation(() => {
        endHere();
        return offline();
      });
      await act(async () => { await signOut(); });
      await advance(MINUTE);

      expect(shown()).toBe('hidden');
      expect(pageLoads()).toEqual([LOGIN_URL]);
    });

    it.each(SIGN_OUTS)('a sign-in elsewhere wins over a %s on this page', async (_name, signOut) => {
      deviceStatus.mockReturnValue(approvedDevice);
      await renderApp();
      const release = hold('CheckDeviceAuthorization');
      let done: Promise<void> | undefined;
      act(() => { done = signOut(); });
      await advance(0);
      await after(signInElsewhere);
      release();
      await act(async () => { await done; });
      await advance(MINUTE);

      expect(shown()).toBe('hidden');
      expect(pageLoads()).toEqual(['reload']);
    });

    it.each(SIGN_OUTS)('a %s shows an approved device when loading the data again fails', async (_name, signOut) => {
      deviceStatus.mockReturnValue(approvedDevice);
      jest.spyOn(ApolloClient.prototype, 'resetStore').mockRejectedValue(new Error('one request failed'));
      await renderApp();
      await act(async () => { await signOut(); });
      await advance(MINUTE);

      expect(shown()).toBe('device@example.com');
      expect(pageLoads()).toEqual([]);
    });

    const SIGN_INS: Array<[string, () => Promise<void>]> = [
      ['sign-in', () => auth.login('other@example.com', 'x')],
      ['registration', () => auth.register({ email: 'other@example.com', password: 'x' })],
    ];

    it.each(SIGN_INS)('a %s shows the new user only after the data was loaded again', async (_name, signIn) => {
      window.history.pushState({}, '', '/login');
      const resetStore = jest.spyOn(ApolloClient.prototype, 'resetStore');
      await renderWithNobody();
      me.mockReturnValue(otherUser);
      const release = hold('GetAuthEnabled'); // resetStore() waits for this request
      let done: Promise<void> | undefined;
      act(() => { done = signIn(); });
      await advance(0);
      expect(resetStore).toHaveBeenCalledTimes(1);
      expect(shown()).toBe('nobody');

      release();
      await act(async () => { await done; });
      expect(shown()).toBe('other@example.com');
    });

    it.each(SIGN_INS)('a %s from a device hides the device user while the data loads', async (_name, signIn) => {
      window.history.pushState({}, '', '/login');
      await renderWithDevice();
      me.mockReturnValue(otherUser);
      const release = hold('GetAuthEnabled');
      let done: Promise<void> | undefined;
      act(() => { done = signIn(); });
      await advance(0);
      expect(shown()).toBe('nobody');

      release();
      await act(async () => { await done; });
      expect(shown()).toBe('other@example.com');
      expect(screen.getByTestId('device')).toHaveTextContent('not-device');
      expect(document.cookie).not.toContain('lacylights_device_auth');
    });

    it.each(SIGN_INS)('a %s shows the new user when loading the data again fails', async (_name, signIn) => {
      window.history.pushState({}, '', '/login');
      jest.spyOn(ApolloClient.prototype, 'resetStore').mockRejectedValue(new Error('one request failed'));
      await renderWithNobody();
      me.mockReturnValue(otherUser);
      await act(async () => { await signIn(); });
      await advance(MINUTE);

      expect(shown()).toBe('other@example.com');
      expect(pageLoads()).toEqual([]);
    });

    const FAILURES: Array<[string, () => never]> = [
      ['the network is down', offline],
      ['the server answers with an error', refusedByServer],
    ];

    describe.each(FAILURES)('when the user cannot be loaded because %s', (_failure, failure) => {
      it.each(SIGN_INS)('a %s from a device shows nobody', async (_name, signIn) => {
        window.history.pushState({}, '', '/login');
        await renderWithDevice();
        me.mockImplementation(failure);
        await act(async () => { await signIn(); });
        await advance(MINUTE);

        expect(shown()).toBe('nobody');
        expect(screen.getByTestId('device')).toHaveTextContent('not-device');
        expect(tokens()).toEqual([OTHER_TOKEN, 'r9']);
        expect(pageLoads()).toEqual([]);
      });

      it.each(SIGN_INS)('a %s over a shown user shows nobody', async (_name, signIn) => {
        window.history.pushState({}, '', '/login');
        await renderApp();
        me.mockImplementation(failure);
        await act(async () => { await signIn(); });
        await advance(MINUTE);

        expect(shown()).toBe('nobody');
        expect(pageLoads()).toEqual([]);
      });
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
      expect(pageLoads()).toEqual([]);
    });

    it('refresh() needs a refresh token', async () => {
      await renderApp();
      localStorage.removeItem('refreshToken');

      await expect(auth.refresh()).rejects.toThrow('No refresh token available');
    });

    it.each<[string, () => never]>([
      ['the network is down', offline],
      ['the server answers with an error', refusedByServer],
    ])('refresh() keeps the user and says so when the user cannot be loaded because %s', async (_name, failure) => {
      await renderApp();
      me.mockImplementation(failure);
      await act(async () => {
        await expect(auth.refresh()).rejects.toThrow('Could not load the user');
      });
      expect(tokens()).toEqual(['a2', 'r2']);
      expect(shown()).toBe('user@example.com');
    });
  });
});
