import React from 'react';
import { act, render } from '@testing-library/react';
import { ApolloClient } from '@apollo/client';
import { MockedProvider, MockedResponse } from '@apollo/client/testing';
import { CHECK_DEVICE_AUTHORIZATION } from '@/graphql/auth';
import { LOGIN_ENDED_EVENT, resetAuthRenewalForTests } from '@/lib/auth-renewal';
import StandaloneLoginRenewal from '../StandaloneLoginRenewal';

jest.mock('@/lib/device', () => ({
  ...jest.requireActual('@/lib/device'),
  getOrCreateDeviceId: () => 'test-device-fingerprint',
}));

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

const HOUR = 60 * 60 * 1000;
const LOGIN_URL = '/login?redirect=%2Fplayer%2Fx%2F%3Fa%3D1';

/** Answers renewal requests. */
const refreshFetch = jest.fn();

const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

function storeDueLogin() {
  // No receive time, so a renewal is due.
  localStorage.setItem('token', 'a1');
  localStorage.setItem('refreshToken', 'r1');
}

function deviceMock(isAuthorized: boolean): MockedResponse {
  return {
    request: {
      query: CHECK_DEVICE_AUTHORIZATION,
      variables: { fingerprint: 'test-device-fingerprint' },
    },
    result: {
      data: {
        checkDeviceAuthorization: {
          __typename: 'DeviceAuthStatus',
          isAuthorized,
          isPending: false,
          device: null,
          defaultUser: null,
        },
      },
    },
  };
}

async function renderPage(mocks: MockedResponse[] = []) {
  const view = render(
    <MockedProvider mocks={mocks}>
      <StandaloneLoginRenewal />
    </MockedProvider>
  );
  await advance(0);
  return view;
}

/** What the browser sends to this tab after another tab changed the login. */
const storageEvent = (oldValue: string | null, newValue: string | null) =>
  window.dispatchEvent(
    new StorageEvent('storage', { key: 'refreshToken', oldValue, newValue, storageArea: localStorage })
  );

async function endLogin() {
  act(() => { window.dispatchEvent(new CustomEvent(LOGIN_ENDED_EVENT)); });
  await advance(0);
}

describe('StandaloneLoginRenewal', () => {
  const originalFetch = global.fetch;
  let resetStore: jest.SpyInstance;
  let clearStore: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    document.cookie = 'lacylights_device_auth=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    resetStore = jest.spyOn(ApolloClient.prototype, 'resetStore');
    clearStore = jest.spyOn(ApolloClient.prototype, 'clearStore');
    resetAuthRenewalForTests();
    mockPush.mockReset();
    refreshFetch.mockReset();
    refreshFetch.mockReturnValue({
      data: { refreshToken: { accessToken: 'a2', refreshToken: 'r2' } },
    });
    global.fetch = jest.fn(async (url: string) =>
      url === '/api/config' ? { ok: false } : { ok: true, json: async () => refreshFetch() }
    ) as unknown as typeof fetch;
    window.history.pushState({}, '', '/player/x/?a=1');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    global.fetch = originalFetch;
    window.history.pushState({}, '', '/');
  });

  it('renews in the background', async () => {
    storeDueLogin();
    await renderPage();

    expect(refreshFetch).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('token')).toBe('a2');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('does nothing without a login', async () => {
    await renderPage();
    await advance(HOUR);

    expect(refreshFetch).toHaveBeenCalledTimes(0);
  });

  it('shows the login page when the session ended', async () => {
    storeDueLogin();
    refreshFetch.mockReturnValue({ data: null, errors: [{ message: 'session has expired' }] });
    await renderPage([deviceMock(false)]);
    await advance(0);

    expect(localStorage.getItem('token')).toBeNull();
    expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
  });

  it('shows the login page when the device check fails', async () => {
    await renderPage([{ ...deviceMock(true), result: undefined, error: new Error('offline') }]);
    await endLogin();

    expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
  });

  it('does not push the login page onto itself', async () => {
    window.history.pushState({}, '', '/login');
    await renderPage([deviceMock(false)]);
    await endLogin();

    expect(mockPush).not.toHaveBeenCalled();
  });

  it('stays for an approved device', async () => {
    await renderPage([deviceMock(true)]);
    await endLogin();

    expect(mockPush).not.toHaveBeenCalled();
  });

  describe('when the session ended', () => {
    it('reloads the data for an approved device and remembers the device', async () => {
      await renderPage([deviceMock(true)]);
      await endLogin();

      expect(resetStore).toHaveBeenCalledTimes(1);
      expect(clearStore).not.toHaveBeenCalled();
      expect(document.cookie).toContain('lacylights_device_auth=1');
    });

    it('removes the old data before the login page is shown', async () => {
      clearStore.mockRejectedValue(new Error('broken')); // ignored
      await renderPage([deviceMock(false)]);
      await endLogin();

      expect(clearStore).toHaveBeenCalledTimes(1);
      expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
      expect(clearStore.mock.invocationCallOrder[0]).toBeLessThan(
        mockPush.mock.invocationCallOrder[0]
      );
      expect(resetStore).not.toHaveBeenCalled();
      expect(document.cookie).not.toContain('lacylights_device_auth');
    });

    it('opens the login page once for two ends at the same time', async () => {
      await renderPage([deviceMock(false), deviceMock(false)]);
      act(() => { storageEvent('r1', null); });
      await endLogin();

      expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
    });

    it('does nothing after the page is gone', async () => {
      const { unmount } = await renderPage([{ ...deviceMock(false), delay: 1000 }]);
      await endLogin();
      unmount();
      await advance(1000);

      expect(mockPush).not.toHaveBeenCalled();
    });
  });

  describe('when another tab changes the login', () => {
    it('shows the login page after a sign-out elsewhere', async () => {
      await renderPage([deviceMock(false)]);
      act(() => { storageEvent('r1', null); });
      await advance(0);

      expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
    });

    it('stays for an approved device after a sign-out elsewhere', async () => {
      await renderPage([deviceMock(true)]);
      act(() => { storageEvent('r1', null); });
      await advance(0);

      expect(mockPush).not.toHaveBeenCalled();
      expect(resetStore).toHaveBeenCalledTimes(1);
      expect(document.cookie).toContain('lacylights_device_auth=1');
    });

    it('changes nothing for a normal renewal elsewhere', async () => {
      await renderPage();
      localStorage.setItem('refreshToken', 'r2');
      localStorage.setItem('token', 'a2');
      localStorage.setItem('tokenReceivedAt', String(Date.now()));
      act(() => { storageEvent('r1', 'r2'); });
      await advance(0);

      expect(resetStore).not.toHaveBeenCalled();
      expect(clearStore).not.toHaveBeenCalled();
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('stays with the new login after a sign-out and sign-in elsewhere', async () => {
      await renderPage([{ ...deviceMock(false), delay: 1000 }]);
      act(() => { storageEvent('r1', null); });
      await advance(0);
      localStorage.setItem('token', 'a9');
      localStorage.setItem('refreshToken', 'r9');
      localStorage.setItem('tokenReceivedAt', String(Date.now()));
      act(() => { storageEvent(null, 'r9'); });
      await advance(2000);

      expect(mockPush).not.toHaveBeenCalled();
      expect(resetStore).toHaveBeenCalledTimes(1); // the old user's data is gone
      expect(clearStore).not.toHaveBeenCalled();

      // Later renewals are normal again
      localStorage.setItem('refreshToken', 'r10');
      act(() => { storageEvent('r9', 'r10'); });
      await advance(0);
      expect(resetStore).toHaveBeenCalledTimes(1);
    });
  });

  describe('when another tab signs in and this page has no login', () => {
    const signInElsewhere = async (token: string) => {
      localStorage.setItem('token', 'a9');
      localStorage.setItem('refreshToken', token);
      localStorage.setItem('tokenReceivedAt', String(Date.now()));
      act(() => { storageEvent(null, token); });
      await advance(0);
    };

    it('reloads the data once after a device took over', async () => {
      await renderPage([deviceMock(true)]);
      await endLogin();
      expect(resetStore).toHaveBeenCalledTimes(1);

      await signInElsewhere('r9');
      expect(resetStore).toHaveBeenCalledTimes(2);
      expect(mockPush).not.toHaveBeenCalled();

      // Later renewals are normal
      localStorage.setItem('refreshToken', 'r10');
      act(() => { storageEvent('r9', 'r10'); });
      await advance(0);
      expect(resetStore).toHaveBeenCalledTimes(2);
    });

    it('reloads the data once when the page never had a login', async () => {
      await renderPage();
      await signInElsewhere('r9');

      expect(resetStore).toHaveBeenCalledTimes(1);
      expect(mockPush).not.toHaveBeenCalled();
    });
  });

  describe('while the old data is being removed', () => {
    let finish: () => void;
    beforeEach(() => {
      clearStore.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    });

    it('stays when someone signs in elsewhere', async () => {
      await renderPage([deviceMock(false)]);
      await endLogin();
      localStorage.setItem('refreshToken', 'r9');
      act(() => { storageEvent(null, 'r9'); });
      finish();
      await advance(0);

      expect(resetStore).toHaveBeenCalledTimes(1);
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('opens no login page once the page was left', async () => {
      const { unmount } = await renderPage([deviceMock(false)]);
      await endLogin();
      expect(clearStore).toHaveBeenCalledTimes(1);
      unmount();
      finish();
      await advance(0);

      expect(mockPush).not.toHaveBeenCalled();
    });
  });

  it('removes the old data when the page is left before the device check is answered', async () => {
    const { unmount } = await renderPage([{ ...deviceMock(false), delay: 1000 }]);
    await endLogin();
    expect(clearStore).not.toHaveBeenCalled();
    unmount();

    expect(clearStore).toHaveBeenCalledTimes(1);
    await advance(1000);
    expect(clearStore).toHaveBeenCalledTimes(1);
  });

  it('removes nothing when the page is left and no login ended', async () => {
    const { unmount } = await renderPage();
    unmount();

    expect(clearStore).not.toHaveBeenCalled();
  });

  it('asks once when auth is off', async () => {
    storeDueLogin();
    refreshFetch.mockReturnValue({
      data: null,
      errors: [{ message: 'authentication is not enabled' }],
    });
    await renderPage();
    await advance(HOUR);

    expect(refreshFetch).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('token')).toBe('a1');
    expect(localStorage.getItem('refreshToken')).toBe('r1');
  });
});
