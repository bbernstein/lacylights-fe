import { render, screen } from '@testing-library/react';
import { MockedProvider } from '@apollo/client/testing';
import { loadDevMessages, loadErrorMessages } from '@apollo/client/dev';
import GroupDetailPageClient from '../GroupDetailPageClient';
import { GET_GROUP_INVITATIONS, GET_USER_GROUP } from '@/graphql/auth';

// Without these, Apollo logs only a link to its error page, so the
// `Missing field` check below could never fail.
loadDevMessages();
loadErrorMessages();

jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    isAdmin: true,
    isAuthEnabled: true,
    isAuthenticated: true,
    user: { id: 'user-1' },
  }),
}));

const mocks = [
  {
    request: { query: GET_USER_GROUP, variables: { id: 'group-1' } },
    result: {
      data: {
        userGroup: {
          __typename: 'UserGroup',
          id: 'group-1',
          name: 'Lighting Crew',
          description: null,
          permissions: [],
          memberCount: 0,
          isPersonal: false,
          createdAt: '2023-01-01T10:00:00Z',
          updatedAt: '2023-01-01T10:00:00Z',
          members: [],
          devices: [
            {
              __typename: 'Device',
              id: 'device-1',
              name: 'Booth iPad',
              isAuthorized: true,
              lastSeenAt: null,
            },
          ],
        },
      },
    },
  },
  {
    request: { query: GET_GROUP_INVITATIONS, variables: { groupId: 'group-1' } },
    result: { data: { groupInvitations: [] } },
  },
];

describe('GroupDetailPageClient', () => {
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('lists group devices with name and status', async () => {
    render(
      <MockedProvider mocks={mocks}>
        <GroupDetailPageClient groupId="group-1" />
      </MockedProvider>
    );

    expect(await screen.findByText('Booth iPad')).toBeInTheDocument();
    expect(screen.getByText('Authorized')).toBeInTheDocument();

    const missingFieldMessages = consoleErrorSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .filter((text) => text.includes('Missing field'));
    expect(missingFieldMessages).toEqual([]);
  });
});
