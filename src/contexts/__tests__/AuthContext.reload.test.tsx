import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import {
  ApolloClient,
  ApolloLink,
  ApolloProvider,
  FetchResult,
  InMemoryCache,
  Observable,
} from '@apollo/client';
import LoginPage from '@/app/(auth)/login/page';
import { resetAuthRenewalForTests } from '@/lib/auth-renewal';
import { authRenewalLink, resetAuthRenewalLink } from '@/lib/auth-renewal-link';
import { clearTokens, getAccessToken, getRefreshToken, storeTokens } from '@/lib/auth-storage';
import { openPage, reloadPage } from '@/lib/page-load';
import { UserRole } from '@/types';
import { AuthProvider, useAuth } from '../AuthContext';
import { GroupProvider } from '../GroupContext';
import { ProjectProvider, useProject } from '../ProjectContext';

// What happens across page loads: a small browser without middleware (like a
// static build), the real providers, and a server that answers after a while.
// The project list must never be the list of somebody else, because
// ProjectProvider creates a project when the list has none of the user's group.

jest.mock('@/lib/device', () => ({
  ...jest.requireActual('@/lib/device'),
  getOrCreateDeviceId: () => 'test-device-fingerprint',
}));
jest.mock('@/lib/page-load', () => ({ reloadPage: jest.fn(), openPage: jest.fn() }));

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const TIME = '2026-01-01T00:00:00Z';
const ANSWER_MS = 100;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const PAGE = '/looks/?a=1';
const LOGIN_PAGE = '/login?redirect=%2Flooks%2F%3Fa%3D1';
const USER = 'a@example.com';
const OTHER_USER = 'b@example.com';
const DEVICE = 'device@example.com';

// --- The server ---

/** A token of a person. It lives 15 minutes. Renewed tokens have another number. */
const tokenOf = (name: string, number = 1) => {
  const payload = { uid: `user-${name}`, number, iat: 1, exp: 901 };
  return `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;
};
const ownerOf = (token: string): string =>
  JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).uid.slice('user-'.length);

const server = {
  authOn: true,
  deviceApproved: false,
  projectListEmpty: false,
  /** Requests that fail, by name. */
  down: new Set<string>(),
  /** Requests that fail the next time, by name. */
  downOnce: new Set<string>(),
  /** Access tokens that the server does not accept. */
  refusedTokens: new Set<string>(),
  /** The answer to a renewal, or null if renewals fail. */
  renewal: null as unknown,
  /** The requests so far. */
  asked: [] as string[],
};
const SERVER_AT_START = { ...server };
const ALL_REQUESTS = ['GetAuthEnabled', 'GetMe', 'GetMyGroups', 'GetProjects', 'CheckDeviceAuthorization'];
const renewedAs = (name: string) => ({
  data: { refreshToken: { accessToken: tokenOf(name, 2), refreshToken: tokenOf(name, 2) } },
});
const refused = (message: string) => ({ data: null, errors: [{ message }] });
const createProject = jest.fn();

const userOf = (name: string) => ({
  __typename: 'AuthUser',
  id: `user-${name}`,
  email: `${name}@example.com`,
  name,
  phone: null,
  role: UserRole.USER,
  emailVerified: true,
  phoneVerified: false,
  isActive: true,
  lastLoginAt: null,
  createdAt: TIME,
  updatedAt: TIME,
  groups: [],
  permissions: [],
});
const groupOf = (name: string) => ({
  __typename: 'UserGroup',
  id: `group-${name}`,
  name: `Group ${name}`,
  description: null,
  isPersonal: false,
  permissions: [],
  memberCount: 0,
  createdAt: TIME,
  updatedAt: TIME,
  members: [],
});
const projectOf = (name: string) => ({
  __typename: 'Project',
  id: `project-${name}`,
  name: `Show ${name}`,
  description: null,
  createdAt: TIME,
  updatedAt: TIME,
  layoutCanvasWidth: 100,
  layoutCanvasHeight: 100,
  groupId: `group-${name}`,
  group: { __typename: 'UserGroup', id: `group-${name}`, name, isPersonal: false },
});
const deviceStatus = () => ({
  __typename: 'DeviceAuthStatus',
  isAuthorized: server.deviceApproved,
  isPending: false,
  device: server.deviceApproved
    ? {
        __typename: 'Device',
        id: 'device-1',
        name: 'Booth Tablet',
        fingerprint: 'test-device-fingerprint',
        isAuthorized: true,
        defaultRole: 'OPERATOR',
        lastSeenAt: null,
        lastIPAddress: null,
        createdAt: TIME,
        updatedAt: TIME,
        defaultUser: null,
        groups: [{ __typename: 'UserGroup', id: 'group-device', name: 'Device', isPersonal: false }],
      }
    : null,
  defaultUser: server.deviceApproved ? { ...userOf('device'), __typename: 'User' } : null,
});

/** The answer, for the person whose token was sent, or else for the device. */
function answerTo(operationName: string, token: string | null): FetchResult {
  const isRefused = token !== null && server.refusedTokens.has(token);
  const name = token && !isRefused ? ownerOf(token) : 'device';
  if (operationName === 'GetMe' && !server.authOn) {
    return refused('authentication is not enabled') as FetchResult;
  }
  if (isRefused && ['GetProjects', 'GetMyGroups'].includes(operationName)) {
    return refused('not authenticated') as FetchResult;
  }
  const answers: Record<string, () => Record<string, unknown>> = {
    GetAuthEnabled: () => ({ authEnabled: server.authOn }),
    GetMe: () => ({ me: name === 'device' ? null : userOf(name) }),
    GetMyGroups: () => ({ myGroups: [groupOf(name)] }),
    GetProjects: () => ({ projects: server.projectListEmpty ? [] : [projectOf(name)] }),
    CheckDeviceAuthorization: () => ({ checkDeviceAuthorization: deviceStatus() }),
    Login: () => ({
      login: {
        __typename: 'AuthPayload',
        user: { ...userOf('b'), __typename: 'User' },
        accessToken: tokenOf('b'),
        refreshToken: tokenOf('b'),
        expiresAt: TIME,
      },
    }),
    CreateProject: () => {
      createProject(name);
      return { createProject: projectOf(name) };
    },
  };
  return { data: answers[operationName]() };
}

const serverLink = new ApolloLink(
  (operation) =>
    new Observable<FetchResult>((observer) => {
      const { operationName } = operation;
      server.asked.push(operationName);
      const fails = server.down.has(operationName) || server.downOnce.delete(operationName);
      const answer = fails ? null : answerTo(operationName, getAccessToken());
      setTimeout(() => {
        if (!answer) {
          observer.error(new Error('offline'));
          return;
        }
        observer.next(answer);
        observer.complete();
      }, ANSWER_MS);
    })
);

const tokenLink = new ApolloLink((operation, forward) => {
  const token = getAccessToken();
  operation.setContext({ headers: token ? { authorization: `Bearer ${token}` } : {} });
  return forward(operation);
});

// --- The browser ---

let view: ReturnType<typeof render> | undefined;
let pageLoads = 0;
/** Without ProjectProvider, which cannot run when storage is blocked. */
let isPlainPage = false;

const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const address = () => window.location.pathname + window.location.search;

function Page() {
  return (
    <>
      <p data-testid="user">{useAuth().user?.email ?? 'nobody'}</p>
      <p data-testid="project">{useProject().currentProject?.name ?? 'none'}</p>
    </>
  );
}

/** Loads a page. Nothing of the page before it is left. */
function load(url: string) {
  view?.unmount();
  resetAuthRenewalForTests();
  resetAuthRenewalLink();
  for (const ask of [reloadPage, openPage, mockRouter.push, mockRouter.replace]) {
    (ask as jest.Mock).mockClear();
  }
  window.history.replaceState({}, '', url);
  pageLoads += 1;

  const client = new ApolloClient({
    link: ApolloLink.from([authRenewalLink, tokenLink, serverLink]),
    cache: new InMemoryCache(),
    defaultOptions: { watchQuery: { fetchPolicy: 'cache-and-network' } },
  });
  const page = isPlainPage ? <p data-testid="user">plain</p> : (
    <GroupProvider>
      <ProjectProvider>{url.startsWith('/login') ? <LoginPage /> : <Page />}</ProjectProvider>
    </GroupProvider>
  );
  view = render(
    <ApolloProvider client={client}>
      <AuthProvider>{page}</AuthProvider>
    </ApolloProvider>
  );
}

/** Does what the page asked for, if it did. A page may ask for one page load. */
function followPage() {
  const reloads = jest.mocked(reloadPage).mock.calls.length;
  const opened = jest.mocked(openPage).mock.calls.map(([url]) => url);
  expect(reloads + opened.length).toBeLessThanOrEqual(1);

  // After a sign-in, LoginPage and LoginForm both go to the same address, as on main
  const [routed] = [...mockRouter.replace.mock.calls, ...mockRouter.push.mock.calls]
    .flat()
    .filter((url) => url !== address());
  const next = reloads ? address() : opened[0] ?? routed;
  if (next) load(next);
  return Boolean(next);
}

/** Lets time pass, in small steps while a page is new. */
async function run(ms: number) {
  let age = 0;
  for (let time = 0; time < ms; ) {
    const step = age < 2 * SECOND ? 100 : Math.min(5 * SECOND, ms - time);
    time += step;
    age += step;
    await advance(step);
    if (followPage()) age = 0;
  }
}

/** Opens a page with a stored login. */
async function open(name: string | null, url = PAGE) {
  if (name) storeTokens(tokenOf(name), tokenOf(name));
  load(url);
  await advance(0);
}

/** Opens a page and waits until it shows the user and their project. */
async function openAs(name: string) {
  await open(name);
  await run(2 * SECOND);
  expect([shown(), project()]).toEqual([`${name}@example.com`, `Show ${name}`]);
}

/** What the person can see. */
function shown() {
  const user = screen.queryByTestId('user');
  if (user && !user.closest('[hidden]')) return user.textContent;
  if (screen.queryByText(/did not confirm your login/)) return 'waiting';
  return screen.queryByLabelText(/email/i) ? 'login form' : 'nothing';
}
const project = () => screen.getByTestId('project').textContent;

/** What the browser sends to this tab after another tab changed the login. */
const storageEvent = (oldValue: string | null, newValue: string | null) =>
  act(() => {
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'refreshToken', oldValue, newValue, storageArea: localStorage })
    );
  });
const signOutElsewhere = () => {
  const oldToken = getRefreshToken();
  clearTokens();
  storageEvent(oldToken, null);
};
const storeElsewhere = (name: string, number?: number) => {
  const oldToken = getRefreshToken();
  storeTokens(tokenOf(name, number), tokenOf(name, number));
  storageEvent(oldToken, tokenOf(name, number));
};

describe('page loads when the person changes', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    Object.assign(server, SERVER_AT_START, {
      down: new Set(), downOnce: new Set(), refusedTokens: new Set(), asked: [],
    });
    view = undefined;
    pageLoads = 0;
    isPlainPage = false;
    createProject.mockReset();
    global.fetch = jest.fn(async (url: string) =>
      url !== '/api/config' && server.renewal
        ? { ok: true, json: async () => server.renewal }
        : { ok: false }
    ) as unknown as typeof fetch;
  });

  afterEach(() => {
    view?.unmount();
    jest.restoreAllMocks();
    jest.useRealTimers();
    global.fetch = originalFetch;
    expect(createProject).not.toHaveBeenCalled();
  });

  describe('a sign-out elsewhere', () => {
    it('ends on the login page, and a sign-in leads back', async () => {
      await openAs('a');
      signOutElsewhere();
      await run(MINUTE);
      expect([shown(), address(), pageLoads]).toEqual(['login form', LOGIN_PAGE, 2]);

      fireEvent.change(screen.getByLabelText(/email/i), { target: { value: OTHER_USER } });
      fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'x' } });
      fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
      await run(MINUTE);
      expect([shown(), project(), address(), pageLoads]).toEqual([OTHER_USER, 'Show b', PAGE, 3]);
    });

    it('ends on the same page with an approved device', async () => {
      server.deviceApproved = true;
      await openAs('a');
      signOutElsewhere();
      await run(MINUTE);
      expect([shown(), project(), address(), pageLoads]).toEqual([DEVICE, 'Show device', PAGE, 3]);
    });
  });

  describe('somebody else signs in elsewhere', () => {
    it('without a sign-out', async () => {
      await openAs('a');
      storeElsewhere('b');
      await run(MINUTE);
      expect([shown(), project(), address(), pageLoads]).toEqual([OTHER_USER, 'Show b', PAGE, 2]);
    });

    it('right after a sign-out', async () => {
      await openAs('a');
      signOutElsewhere();
      storeElsewhere('b');
      await run(MINUTE);
      expect([shown(), project(), address()]).toEqual([OTHER_USER, 'Show b', PAGE]);
    });

    it('while a device is shown', async () => {
      server.deviceApproved = true;
      await open(null);
      await run(2 * SECOND);
      expect([shown(), project()]).toEqual([DEVICE, 'Show device']);
      storeElsewhere('b');
      await run(MINUTE);
      expect([shown(), project(), address(), pageLoads]).toEqual([OTHER_USER, 'Show b', PAGE, 2]);
    });

    it.each([0, 20, 90, 120, 150, 180, 199, 205, 230, 290, 350])('%d ms after the login page started to load', async (ms) => {
      await openAs('a');
      signOutElsewhere();
      await run(100);
      expect(address()).toBe(LOGIN_PAGE);
      await advance(ms);
      storeElsewhere('b');
      await run(MINUTE);
      expect([shown(), project(), address()]).toEqual([OTHER_USER, 'Show b', PAGE]);
    });

    it('when the events arrive late', async () => {
      await openAs('a');
      clearTokens();
      storeTokens(tokenOf('b'), tokenOf('b'));
      storageEvent(tokenOf('a'), null);
      storageEvent(null, tokenOf('b'));
      await run(MINUTE);
      expect([shown(), project(), address(), pageLoads]).toEqual([OTHER_USER, 'Show b', PAGE, 2]);
    });

    it('while the page waits for the server', async () => {
      server.down = new Set(['GetMe']);
      await open('a');
      await run(5 * SECOND);
      signOutElsewhere();
      storeElsewhere('b');
      server.down.clear();
      await run(MINUTE);
      expect([shown(), project(), address()]).toEqual([OTHER_USER, 'Show b', PAGE]);
    });
  });

  describe('the login page', () => {
    const openLoginPage = async () => {
      await openAs('a');
      signOutElsewhere();
      await run(MINUTE);
      expect([shown(), address(), pageLoads]).toEqual(['login form', LOGIN_PAGE, 2]);
    };

    it('goes on once after a sign-in elsewhere', async () => {
      await openLoginPage();
      storeElsewhere('b');
      await run(10 * MINUTE);
      expect([shown(), project(), address(), pageLoads]).toEqual([OTHER_USER, 'Show b', PAGE, 3]);
    });

    it('goes on with the last person when the events arrive late', async () => {
      await openLoginPage();
      storeTokens(tokenOf('a'), tokenOf('a'));
      clearTokens();
      storeTokens(tokenOf('b'), tokenOf('b'));
      storageEvent(null, tokenOf('a'));
      await run(MINUTE);
      expect([shown(), project(), address(), pageLoads]).toEqual([OTHER_USER, 'Show b', PAGE, 3]);
    });

    it('goes on after a sign-in elsewhere while it offers to replace a device', async () => {
      server.deviceApproved = true;
      await open(null, '/login');
      await run(MINUTE);
      expect([shown(), pageLoads]).toEqual(['login form', 1]);
      storeElsewhere('b');
      await run(MINUTE);
      expect([shown(), project(), address(), pageLoads]).toEqual([OTHER_USER, 'Show b', '/', 2]);
    });

    const signInHere = () => {
      fireEvent.change(screen.getByLabelText(/email/i), { target: { value: OTHER_USER } });
      fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'x' } });
      fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    };

    it.each([
      ['', false],
      [' when one request fails while the data reloads', true],
    ])('a sign-in here while a device is in use adds no project%s', async (_name, resetEndsEarly) => {
      if (resetEndsEarly) {
        const original = ApolloClient.prototype.resetStore;
        jest.spyOn(ApolloClient.prototype, 'resetStore').mockImplementation(function (this: ApolloClient<unknown>) {
          original.call(this).catch(() => {}); // the reload goes on
          return Promise.reject(new Error('one request failed'));
        });
      }
      server.deviceApproved = true;
      await open(null, '/login');
      await run(MINUTE);
      expect([shown(), pageLoads]).toEqual(['login form', 1]);

      signInHere();
      for (let i = 0; i < 100; i += 1) await advance(10); // the next page takes a second to open
      await run(MINUTE);
      expect([shown(), project(), address()]).toEqual([OTHER_USER, 'Show b', '/']);
    });

    it.each([
      ['e-mail', /email/i],
      ['password', /password/i],
    ])('keeps a typed %s whatever happens elsewhere', async (_name, label) => {
      await openLoginPage();
      fireEvent.change(screen.getByLabelText(label), { target: { value: 'typed' } });
      for (const change of [
        () => storeElsewhere('b'),
        () => storeElsewhere('b', 2),
        signOutElsewhere,
        () => storeElsewhere('a'),
      ]) {
        change();
        await run(10 * MINUTE);
        expect([shown(), address(), pageLoads]).toEqual(['login form', LOGIN_PAGE, 2]);
        expect(screen.getByLabelText<HTMLInputElement>(label).value).toBe('typed');
      }
    });
  });

  describe('a normal renewal changes nothing', () => {
    it('in this tab', async () => {
      await openAs('a');
      server.renewal = renewedAs('a');
      await run(20 * MINUTE);
      expect(getAccessToken()).toBe(tokenOf('a', 2));
      expect([shown(), project(), pageLoads]).toEqual([USER, 'Show a', 1]);
    });

    it.each([50, 150, 250, 2000])('in another tab, %d ms after the page started to load', async (ms) => {
      await open('a');
      await advance(ms);
      storeElsewhere('a', 2);
      await run(5 * MINUTE);
      expect([shown(), project(), pageLoads]).toEqual([USER, 'Show a', 1]);
    });
  });

  describe('a page that cannot show the user of a stored login', () => {
    const expectRecovery = async () => {
      await run(MINUTE);
      expect([shown(), project(), address(), pageLoads]).toEqual([USER, 'Show a', PAGE, 2]);
    };

    it.each([
      ['everything', ALL_REQUESTS],
      ['the auth check', ['GetAuthEnabled']],
      ['the auth check, and the project list is empty', ['GetAuthEnabled']],
      ['the user', ['GetMe']],
    ])('waits and recovers after trouble with %s', async (name, requests) => {
      server.down = new Set(requests);
      server.projectListEmpty = name.endsWith('empty');
      await open('a');
      await run(2 * MINUTE);
      expect([shown(), pageLoads]).toEqual(['waiting', 1]);

      server.down.clear();
      server.projectListEmpty = false;
      await expectRecovery();
    });

    it('recovers when the login expired and cannot be renewed at first', async () => {
      server.refusedTokens.add(tokenOf('a'));
      server.deviceApproved = true;
      await open('a');
      await run(MINUTE);
      expect([shown(), pageLoads]).toEqual(['waiting', 1]);

      server.renewal = renewedAs('a');
      await expectRecovery();
    });

    it('recovers when only a refresh token is stored', async () => {
      localStorage.setItem('refreshToken', tokenOf('a'));
      server.renewal = renewedAs('a');
      await open(null);
      await expectRecovery();
    });

    it('never shows its content', async () => {
      server.down = new Set(['GetMe']);
      await open('a');
      for (let time = 0; time < 2 * SECOND; time += 20) {
        await advance(20);
        expect(['nothing', 'waiting']).toContain(shown());
      }
    });
  });

  describe('page loads do not repeat', () => {
    it.each(['nobody signed in', 'a device', 'blocked storage'])('with %s', async (kind) => {
      server.deviceApproved = kind === 'a device';
      if (kind === 'blocked storage') {
        isPlainPage = true;
        jest.spyOn(console, 'error').mockImplementation(() => {}); // page load reports it
        for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
          jest.spyOn(Storage.prototype, method).mockImplementation(() => {
            throw new Error('blocked');
          });
        }
      }
      await open(null);
      await run(10 * MINUTE);
      expect(['nobody', DEVICE, 'plain']).toContain(shown());
      expect(pageLoads).toBe(1);
    });

    it.each(['GetMe', 'GetAuthEnabled'])('when %s keeps failing', async (name) => {
      server.down = new Set([name]);
      server.deviceApproved = true;
      await open('a');
      await run(10 * MINUTE);
      expect([shown(), pageLoads]).toEqual(['waiting', 1]);
    });

    it('when the server refuses the login and renewals fail', async () => {
      server.refusedTokens.add(tokenOf('a'));
      await open('a');
      await run(10 * MINUTE);
      expect([shown(), pageLoads]).toEqual(['waiting', 1]);
      expect(getRefreshToken()).toBe(tokenOf('a'));
    });

    it('when the server refuses the login and answers renewals with an unknown text', async () => {
      server.refusedTokens.add(tokenOf('a'));
      server.renewal = refused('odd');
      await open('a');
      await run(10 * MINUTE);
      expect([shown(), pageLoads]).toEqual(['waiting', 1]);
      expect(getRefreshToken()).toBe(tokenOf('a'));
    });

    it('when the login has ended', async () => {
      server.refusedTokens.add(tokenOf('a'));
      server.renewal = refused('session has expired');
      await open('a');
      await run(10 * MINUTE);
      expect([shown(), address(), pageLoads]).toEqual(['login form', LOGIN_PAGE, 2]);
    });

    it('when auth is off and old tokens are stored', async () => {
      server.authOn = false;
      await open('a');
      await run(2 * SECOND);
      server.asked = [];
      await run(10 * MINUTE);
      expect([shown(), pageLoads, server.asked]).toEqual(['nobody', 1, []]);
    });

    it('when auth is off and the check fails once', async () => {
      server.authOn = false;
      server.downOnce = new Set(['GetAuthEnabled']);
      await open('a');
      await run(SECOND);
      expect(shown()).toBe('waiting');
      await run(10 * MINUTE);
      expect([shown(), pageLoads]).toEqual(['nobody', 2]);
    });

    it('when the two tokens belong to two people', async () => {
      storeTokens(tokenOf('b'), tokenOf('a'));
      load(PAGE);
      await run(9 * MINUTE);
      expect([shown(), pageLoads]).toEqual([OTHER_USER, 1]);

      server.renewal = renewedAs('a');
      await run(20 * MINUTE);
      expect([shown(), project(), pageLoads]).toEqual([USER, 'Show a', 2]);
    });

    it('when the user fails on the login page', async () => {
      server.down = new Set(['GetMe']);
      await open('a', LOGIN_PAGE);
      await run(10 * MINUTE);
      expect([shown(), pageLoads]).toEqual(['login form', 1]);
    });

    it.each([150, 2000])('when the login is gone without an event after %d ms', async (ms) => {
      await open('a');
      await advance(ms);
      clearTokens();
      await run(10 * MINUTE);
      expect([shown(), pageLoads]).toEqual([USER, 1]);
    });
  });
});
