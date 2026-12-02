import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MockedProvider, MockedResponse } from '@apollo/client/testing';
import { loadDevMessages, loadErrorMessages } from '@apollo/client/dev';
import UsersAccessSection from '../UsersAccessSection';
import {
  GET_AUTH_SETTINGS,
  GET_DEVICES,
  GET_DEVICE_SUMMARIES,
  GET_USERS,
} from '@/graphql/auth';

// Without these, Apollo logs only a link to its error page, so the
// message checks below could never fail.
loadDevMessages();
loadErrorMessages();

jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    isAuthEnabled: true,
    isAuthenticated: true,
    user: { id: 'user-1', email: 'admin@example.com', role: 'ADMIN' },
  }),
}));

jest.mock('@/contexts/UserModeContext', () => ({
  useUserMode: () => ({ canManageUsers: true, mode: 'admin' }),
}));

jest.mock('@/contexts/GroupContext', () => ({
  useGroup: () => ({ groups: [] }),
}));

jest.mock('@/hooks/useMediaQuery', () => ({
  useIsMobile: () => false,
}));

const deviceSummaries = [
  {
    __typename: 'Device',
    id: 'device-1',
    name: 'Front of House iPad',
    isAuthorized: true,
    defaultRole: 'OPERATOR',
  },
  {
    __typename: 'Device',
    id: 'device-2',
    name: 'Backstage Tablet',
    isAuthorized: false,
    defaultRole: 'PLAYER',
  },
];

const fullDevices = deviceSummaries.map((device, index) => ({
  ...device,
  fingerprint: ['abc123def456ghi789jkl012', 'xyz789abc123def456ghi'][index],
  lastSeenAt: null,
  lastIPAddress: null,
  createdAt: '2023-01-01T10:00:00Z',
  updatedAt: '2023-01-01T10:00:00Z',
  defaultUser: null,
  groups: [],
}));

const baseMocks: MockedResponse[] = [
  {
    request: { query: GET_AUTH_SETTINGS },
    result: {
      data: {
        authSettings: {
          __typename: 'AuthSettings',
          authEnabled: true,
          allowedMethods: ['password'],
          deviceAuthEnabled: true,
          sessionDurationHours: 24,
          passwordMinLength: 8,
          requireEmailVerification: false,
        },
      },
    },
  },
  {
    request: { query: GET_USERS },
    result: { data: { users: [] } },
    maxUsageCount: 2,
  },
  {
    request: { query: GET_DEVICE_SUMMARIES },
    result: { data: { devices: deviceSummaries } },
  },
];

const renderSection = (mocks: MockedResponse[]) =>
  render(
    <MockedProvider mocks={mocks}>
      <UsersAccessSection />
    </MockedProvider>
  );

const messagesContaining = (spy: jest.SpyInstance, text: string) =>
  spy.mock.calls.map((args) => args.map(String).join(' ')).filter((m) => m.includes(text));

describe('UsersAccessSection devices card', () => {
  let consoleErrorSpy: jest.SpyInstance;
  let consoleWarnSpy: jest.SpyInstance;

  beforeEach(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    consoleWarnSpy.mockRestore();
  });

  it('shows the device count and statuses from the summary query', async () => {
    renderSection(baseMocks);

    expect(await screen.findByText('2 devices registered')).toBeInTheDocument();
    expect(screen.getByText('Front of House iPad')).toBeInTheDocument();
    expect(screen.getByText('Backstage Tablet')).toBeInTheDocument();
    expect(screen.getByText('Authorized')).toBeInTheDocument();
    expect(screen.getByText('Pending')).toBeInTheDocument();
  });

  it('loads full device details when Manage Devices opens', async () => {
    renderSection([
      ...baseMocks,
      { request: { query: GET_DEVICES }, result: { data: { devices: fullDevices } } },
    ]);

    expect(await screen.findByText('2 devices registered')).toBeInTheDocument();
    expect(screen.queryByText('abc123...l012')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Manage Devices' }));

    expect(await screen.findByText('abc123...l012')).toBeInTheDocument();
    expect(screen.getByText('2 devices registered')).toBeInTheDocument();
    expect(messagesContaining(consoleErrorSpy, 'Missing field')).toEqual([]);
    // Apollo's mock link reports an unexpected request with console.warn.
    expect(messagesContaining(consoleWarnSpy, 'No more mocked responses')).toEqual([]);
  });
});
