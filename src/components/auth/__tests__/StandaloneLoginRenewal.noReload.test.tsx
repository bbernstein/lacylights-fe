import React from 'react';
import { act, render } from '@testing-library/react';
import { ApolloClient, ApolloError } from '@apollo/client';
import { MockedProvider, MockedResponse } from '@apollo/client/testing';
import { CHECK_DEVICE_AUTHORIZATION } from '@/graphql/auth';
import {
  LOGIN_ENDED_EVENT,
  LOGIN_RENEWED_EVENT,
  RENEWAL_CHECK_MS,
  resetAuthRenewalForTests,
} from '@/lib/auth-renewal';
import { openPage, reloadPage } from '@/lib/page-load';
import StandaloneLoginRenewal from '../StandaloneLoginRenewal';

// The browser page must never load again here: a running player would stop.
// Each test also checks what the page does instead.

jest.mock('@/lib/page-load', () => ({ reloadPage: jest.fn(), openPage: jest.fn() }));
jest.mock('@/lib/device', () => ({
  ...jest.requireActual('@/lib/device'),
  getOrCreateDeviceId: () => 'test-device-fingerprint',
}));

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

const LOGIN_URL = '/login?redirect=%2Fplayer%2Fx%2F';

const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

async function renderPage(isApproved: boolean) {
  const deviceMock: MockedResponse = {
    request: {
      query: CHECK_DEVICE_AUTHORIZATION,
      variables: { fingerprint: 'test-device-fingerprint' },
    },
    result: {
      data: {
        checkDeviceAuthorization: {
          __typename: 'DeviceAuthStatus',
          isAuthorized: isApproved,
          isPending: false,
          device: null,
          defaultUser: null,
        },
      },
    },
    delay: 10,
  };
  const view = render(
    <MockedProvider mocks={[deviceMock]}>
      <StandaloneLoginRenewal />
    </MockedProvider>
  );
  await advance(0);
  return view;
}

function storeLogin(refreshToken: string) {
  localStorage.setItem('token', 'a');
  localStorage.setItem('refreshToken', refreshToken);
  localStorage.setItem('tokenReceivedAt', String(Date.now()));
}

const endLogin = () => {
  localStorage.clear();
  act(() => { window.dispatchEvent(new CustomEvent(LOGIN_ENDED_EVENT)); });
};

/** What the browser sends to this tab after another tab changed the login. */
const changeElsewhere = (oldValue: string | null, newValue: string | null) => {
  if (newValue) storeLogin(newValue);
  else localStorage.clear();
  act(() => {
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'refreshToken', oldValue, newValue, storageArea: localStorage })
    );
  });
};

describe('StandaloneLoginRenewal never loads the browser page again', () => {
  let resetStore: jest.SpyInstance;
  let clearStore: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    storeLogin('r1');
    resetAuthRenewalForTests();
    jest.mocked(reloadPage).mockReset();
    jest.mocked(openPage).mockReset();
    mockPush.mockReset();
    resetStore = jest.spyOn(ApolloClient.prototype, 'resetStore').mockResolvedValue([]);
    clearStore = jest.spyOn(ApolloClient.prototype, 'clearStore').mockResolvedValue([]);
    window.history.pushState({}, '', '/player/x/');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    localStorage.clear();
    window.history.pushState({}, '', '/');
  });

  /** Waits until everything has been done. Then checks for page loads. */
  async function expectNoPageLoad() {
    await advance(RENEWAL_CHECK_MS * 3);
    expect(reloadPage).not.toHaveBeenCalled();
    expect(openPage).not.toHaveBeenCalled();
  }

  it('at a renewal on this page', async () => {
    await renderPage(false);
    act(() => { window.dispatchEvent(new CustomEvent(LOGIN_RENEWED_EVENT)); });

    await expectNoPageLoad();
    expect(resetStore).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('at a renewal elsewhere', async () => {
    await renderPage(false);
    changeElsewhere('r1', 'r2');

    await expectNoPageLoad();
    expect(resetStore).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('at a sign-in elsewhere', async () => {
    localStorage.clear();
    await renderPage(false);
    changeElsewhere(null, 'r2');

    await expectNoPageLoad();
    expect(resetStore).toHaveBeenCalledTimes(1);
  });

  it('at a sign-out elsewhere', async () => {
    await renderPage(false);
    changeElsewhere('r1', null);

    await expectNoPageLoad();
    expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
  });

  it('when the login ends', async () => {
    await renderPage(false);
    endLogin();

    await expectNoPageLoad();
    expect(mockPush.mock.calls).toEqual([[LOGIN_URL]]);
  });

  it('when the login ends and a device takes over', async () => {
    await renderPage(true);
    endLogin();

    await expectNoPageLoad();
    expect(resetStore).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('when someone signs in elsewhere while the device is checked', async () => {
    await renderPage(true);
    endLogin();
    changeElsewhere(null, 'r2');

    await expectNoPageLoad();
    expect(resetStore).toHaveBeenCalledTimes(1);
  });

  it('when the data cannot be loaded because of network trouble', async () => {
    resetStore.mockRejectedValueOnce(new ApolloError({ networkError: new Error('offline') }));
    await renderPage(true);
    endLogin();

    await expectNoPageLoad();
    expect(resetStore).toHaveBeenCalledTimes(2); // tried again
  });

  it('when the server refuses the data', async () => {
    resetStore.mockRejectedValue(new ApolloError({ errorMessage: 'access denied' }));
    await renderPage(true);
    endLogin();

    await expectNoPageLoad();
    expect(resetStore).toHaveBeenCalledTimes(1);
  });

  it('when the page is left before the device check is answered', async () => {
    const { unmount } = await renderPage(false);
    endLogin();
    unmount();

    await expectNoPageLoad();
    expect(clearStore).toHaveBeenCalledTimes(1);
  });
});
