import React from 'react';
import { act, render, screen } from '@testing-library/react';
import {
  ApolloClient,
  ApolloError,
  ApolloLink,
  ApolloProvider,
  FetchResult,
  InMemoryCache,
  Observable,
} from '@apollo/client';
import { GraphQLError } from 'graphql';
import CueListPlayer from '@/components/CueListPlayer';
import { LOGIN_ENDED_EVENT, RENEWAL_CHECK_MS, resetAuthRenewalForTests } from '@/lib/auth-renewal';
import StandaloneLoginRenewal from '../StandaloneLoginRenewal';

// The real player and the real Apollo client, with a server that can go down.

jest.mock('@/hooks/useCueListPlayback', () => ({
  useCueListPlayback: () => ({ playbackStatus: null, isLoading: false }),
}));
jest.mock('@/hooks/useMediaQuery', () => ({ useIsMobile: () => false }));
jest.mock('@/contexts/WebSocketContext', () => ({
  useWebSocket: () => ({
    connectionState: 'connected',
    isStale: false,
    reconnect: jest.fn(),
    ensureConnection: jest.fn(),
  }),
}));
jest.mock('@/contexts/StreamDockContext', () => {
  const streamDock = { registerCuePlayerHandlers: () => {}, publishCueListState: () => {} };
  return { useStreamDock: () => streamDock };
});
jest.mock('@/contexts/UserModeContext', () => ({
  useUserMode: () => ({ canPlayback: true, canEditContent: true }),
}));

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/player/list-1',
}));

const cueListWith = (cueName: string) => ({
  __typename: 'CueList',
  id: 'list-1',
  name: 'Act One',
  description: '',
  loop: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  project: { __typename: 'Project', id: 'project-1', name: 'Show' },
  cues: [
    {
      __typename: 'Cue',
      id: 'cue-1',
      name: cueName,
      cueNumber: 1,
      look: { __typename: 'Look', id: 'look-1', name: 'Look 1', description: '' },
      fadeInTime: 1,
      fadeOutTime: 1,
      followTime: null,
      notes: '',
      easingType: null,
      skip: false,
      effects: [],
    },
  ],
});
const answerWith = (cueName: string) => () => ({ data: { cueList: cueListWith(cueName) } });

const getCueList = jest.fn<FetchResult, []>();

const serverLink = new ApolloLink((operation) =>
  operation.operationName === 'CheckDeviceAuthorization'
    ? Observable.of({
        data: {
          checkDeviceAuthorization: {
            __typename: 'DeviceAuthStatus',
            isAuthorized: true,
            isPending: false,
            device: null,
            defaultUser: null,
          },
        },
      })
    : new Observable<FetchResult>((observer) => {
        if (operation.operationName !== 'GetCueList') return; // other requests never answer
        try {
          observer.next(getCueList());
          observer.complete();
        } catch (error) {
          observer.error(error);
        }
      })
);

const refused: FetchResult = { data: null, errors: [new GraphQLError('access denied')] };
const offline = () => { throw new Error('offline'); };
const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

async function renderPlayer() {
  const client = new ApolloClient({ link: serverLink, cache: new InMemoryCache() });
  const view = render(
    <ApolloProvider client={client}>
      <StandaloneLoginRenewal />
      <CueListPlayer cueListId="list-1" />
    </ApolloProvider>
  );
  await advance(0);
  return { client, ...view };
}

async function endLogin() {
  act(() => { window.dispatchEvent(new CustomEvent(LOGIN_ENDED_EVENT)); });
  await advance(0);
}

describe('the player when a device takes over', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    resetAuthRenewalForTests();
    mockPush.mockReset();
    getCueList.mockReset().mockImplementation(answerWith('Opening'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows the reloaded cue list', async () => {
    await renderPlayer();
    expect(screen.getByText('Opening')).toBeInTheDocument();

    getCueList.mockImplementation(answerWith('Finale'));
    await endLogin();

    expect(screen.getByText('Finale')).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('does not break when reloading fails, and recovers when the network returns', async () => {
    const { client } = await renderPlayer();
    getCueList.mockImplementation(offline);
    await endLogin();
    await advance(RENEWAL_CHECK_MS * 3);

    // No crash, no endless loading. The page keeps what it shows, but the
    // cached data is gone.
    expect(screen.getByText('Opening')).toBeInTheDocument();
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
    expect(JSON.stringify(client.cache.extract())).not.toContain('Opening');
    expect(mockPush).not.toHaveBeenCalled();

    getCueList.mockReset().mockImplementation(answerWith('Finale'));
    await advance(RENEWAL_CHECK_MS);
    expect(screen.getByText('Finale')).toBeInTheDocument();

    // Then it stops
    expect(getCueList).toHaveBeenCalledTimes(1);
    await advance(RENEWAL_CHECK_MS * 3);
    expect(getCueList).toHaveBeenCalledTimes(1);
  });

  it('does not keep trying when the server refuses the device', async () => {
    const { client } = await renderPlayer();
    getCueList.mockReset().mockReturnValue(refused);
    await endLogin();
    await advance(RENEWAL_CHECK_MS * 3);

    expect(getCueList).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
    expect(JSON.stringify(client.cache.extract())).not.toContain('Opening');
  });

  it('stops trying when the page is gone', async () => {
    const { client, unmount } = await renderPlayer();
    const resetStore = jest.spyOn(client, 'resetStore');
    getCueList.mockImplementation(offline);
    await endLogin();
    expect(resetStore).toHaveBeenCalledTimes(1);

    unmount();
    await advance(RENEWAL_CHECK_MS * 3);
    expect(resetStore).toHaveBeenCalledTimes(1);
  });

  it('stops trying when the page is gone before reloading fails', async () => {
    const { client, unmount } = await renderPlayer();
    const resetStore = jest
      .spyOn(client, 'resetStore')
      .mockImplementation(
        () =>
          new Promise((_, reject) => {
            setTimeout(() => reject(new ApolloError({ networkError: new Error('offline') })), 1000);
          })
      );
    await endLogin();
    unmount();
    await advance(RENEWAL_CHECK_MS * 3);

    expect(resetStore).toHaveBeenCalledTimes(1);
  });

  it('stops trying when someone signs in elsewhere', async () => {
    const { client } = await renderPlayer();
    const resetStore = jest.spyOn(client, 'resetStore');
    getCueList.mockImplementation(offline);
    await endLogin();
    localStorage.setItem('token', 'a9');
    localStorage.setItem('refreshToken', 'r9');
    localStorage.setItem('tokenReceivedAt', String(Date.now()));
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'refreshToken', oldValue: null, newValue: 'r9', storageArea: localStorage,
        })
      );
    });
    await advance(0);
    expect(resetStore).toHaveBeenCalledTimes(2);

    // Only the second one is tried again
    await advance(RENEWAL_CHECK_MS);
    expect(resetStore).toHaveBeenCalledTimes(3);
  });

  it('stops trying when the login ends again', async () => {
    const { client } = await renderPlayer();
    const resetStore = jest.spyOn(client, 'resetStore');
    getCueList.mockImplementation(offline);
    await endLogin();
    await endLogin();
    expect(resetStore).toHaveBeenCalledTimes(2);

    // Only the second one is tried again
    await advance(RENEWAL_CHECK_MS);
    expect(resetStore).toHaveBeenCalledTimes(3);
  });
});
