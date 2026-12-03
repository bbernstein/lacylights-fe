import React from 'react';
import { act, render } from '@testing-library/react';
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
  render(
    <MockedProvider mocks={mocks}>
      <StandaloneLoginRenewal />
    </MockedProvider>
  );
  await advance(0);
}

async function endLogin() {
  act(() => { window.dispatchEvent(new CustomEvent(LOGIN_ENDED_EVENT)); });
  await advance(0);
}

describe('StandaloneLoginRenewal', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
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
