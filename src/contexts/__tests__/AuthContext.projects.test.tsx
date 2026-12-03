import React from 'react';
import { act, render, screen } from '@testing-library/react';
import {
  ApolloClient,
  ApolloLink,
  ApolloProvider,
  FetchResult,
  InMemoryCache,
  Observable,
} from '@apollo/client';
import { resetAuthRenewalForTests } from '@/lib/auth-renewal';
import { clearTokens, storeTokens } from '@/lib/auth-storage';
import { UserRole } from '@/types';
import { AuthProvider, useAuth } from '../AuthContext';
import { GroupProvider } from '../GroupContext';
import { ProjectProvider, useProject } from '../ProjectContext';

// The real auth, group and project providers, and a server that answers after a
// while. The project list must never be the list of somebody else, because
// ProjectProvider creates a project when the list has none of the user's group.

jest.mock('@/lib/device', () => ({
  ...jest.requireActual('@/lib/device'),
  getOrCreateDeviceId: () => 'test-device-fingerprint',
}));

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));

const TIME = '2026-01-01T00:00:00Z';
const ANSWER_MS = 100;

/** Who sends a request: the owner of the stored token, or else the device. */
const sender = () => localStorage.getItem('token') ?? 'device';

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

const deviceStatus = (isAuthorized: boolean) => ({
  __typename: 'DeviceAuthStatus',
  isAuthorized,
  isPending: false,
  device: isAuthorized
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
  defaultUser: isAuthorized
    ? {
        __typename: 'User',
        id: 'user-device',
        email: 'device@example.com',
        name: 'Device User',
        role: UserRole.USER,
        createdAt: TIME,
      }
    : null,
});

const createProject = jest.fn();

const serverLink = new ApolloLink(
  ({ operationName }) =>
    new Observable<FetchResult>((observer) => {
      const name = sender();
      const answers: Record<string, () => Record<string, unknown>> = {
        GetAuthEnabled: () => ({ authEnabled: true }),
        GetMe: () => ({ me: name === 'device' ? null : userOf(name) }),
        GetMyGroups: () => ({ myGroups: [groupOf(name)] }),
        GetProjects: () => ({ projects: [projectOf(name)] }),
        CheckDeviceAuthorization: () => ({ checkDeviceAuthorization: deviceStatus(true) }),
        CreateProject: () => {
          createProject(name);
          return { createProject: projectOf(name) };
        },
      };
      setTimeout(() => {
        observer.next({ data: answers[operationName]() });
        observer.complete();
      }, ANSWER_MS);
    })
);

const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
/** In steps, because React renders at the end of each one. */
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await advance(ANSWER_MS);
};

/** What the browser sends to this tab after another tab changed the login. */
const storageEvent = (oldValue: string | null, newValue: string | null) =>
  act(() => {
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'refreshToken', oldValue, newValue, storageArea: localStorage })
    );
  });
const signOutElsewhere = () => {
  clearTokens();
  storageEvent('r1', null);
};
const signInElsewhere = (name: string) => {
  storeTokens(name, 'r9');
  storageEvent(null, 'r9');
};

function Page() {
  return (
    <>
      <p data-testid="user">{useAuth().user?.email ?? 'nobody'}</p>
      <p data-testid="project">{useProject().currentProject?.name ?? 'none'}</p>
    </>
  );
}

async function renderApp() {
  const client = new ApolloClient({
    link: serverLink,
    cache: new InMemoryCache(),
    defaultOptions: { watchQuery: { fetchPolicy: 'cache-and-network' } },
  });
  render(
    <ApolloProvider client={client}>
      <AuthProvider>
        <GroupProvider>
          <ProjectProvider>
            <Page />
          </ProjectProvider>
        </GroupProvider>
      </AuthProvider>
    </ApolloProvider>
  );
  await settle();
}

function expectShown(name: string) {
  expect(screen.getByTestId('user')).toHaveTextContent(`${name}@example.com`);
  expect(screen.getByTestId('project')).toHaveTextContent(`Show ${name}`);
  expect(createProject).not.toHaveBeenCalled();
}

describe('the project list when the login changes', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    resetAuthRenewalForTests();
    createProject.mockReset();
    global.fetch = jest.fn(async () => ({ ok: false })) as unknown as typeof fetch;
  });

  afterEach(() => {
    jest.useRealTimers();
    global.fetch = originalFetch;
  });

  it('is the list of the device when a device takes over', async () => {
    storeTokens('old', 'r1');
    await renderApp();
    expectShown('old');

    signOutElsewhere();
    await settle();
    expectShown('device');
  });

  it('is the list of the new user after a sign-out and sign-in elsewhere', async () => {
    storeTokens('old', 'r1');
    await renderApp();
    expectShown('old');

    signOutElsewhere();
    signInElsewhere('new');
    await settle();
    expectShown('new');
  });

  it('is the list of the new user when a sign-in elsewhere replaces the device', async () => {
    await renderApp();
    expectShown('device');

    signInElsewhere('new');
    await settle();
    expectShown('new');
  });
});
