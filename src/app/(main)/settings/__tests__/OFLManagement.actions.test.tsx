import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MockedProvider, MockedResponse } from '@apollo/client/testing';
import { GraphQLError } from 'graphql';
import OFLManagement from '../OFLManagement';
import {
  GET_OFL_IMPORT_STATUS,
  CHECK_OFL_UPDATES,
  TRIGGER_OFL_IMPORT,
  CANCEL_OFL_IMPORT,
} from '@/graphql/ofl';
import { OFLImportPhase } from '@/types';
import { FIXTURE_LIBRARY_ADMIN_NOTE } from '@/lib/fixtureLibraryAccess';

// Mutable auth state read by the mocked useAuth. Change it with
// Object.assign (never reassign: the jest.mock factory closes over it).
const mockAuth = { isAuthEnabled: false, isAdmin: false, isDeviceAuth: false };
jest.mock('@/contexts/AuthContext', () => ({ useAuth: () => mockAuth }));

// Keep the real Apollo hooks (they read from MockedProvider) but stub the
// progress subscription so no subscription mock is needed.
jest.mock('@apollo/client', () => {
  const actual = jest.requireActual('@apollo/client');
  return {
    ...actual,
    useSubscription: () => ({ data: undefined }),
  };
});

jest.mock('@/components/ExportMenuButton', () => ({
  __esModule: true,
  default: () => null,
}));

const TRIGGER_VARIABLES = {
  options: { forceReimport: false, updateInUseFixtures: false, preferBundled: false },
};

// Every object reached through a GraphQL fragment needs an explicit
// __typename: with addTypename={false} Apollo otherwise drops the fragment
// fields from the cache and the status reads back as {}.
function statusMock(phase: OFLImportPhase, isImporting: boolean): MockedResponse {
  return {
    request: { query: GET_OFL_IMPORT_STATUS },
    result: {
      data: {
        oflImportStatus: {
          __typename: 'OFLImportStatus',
          isImporting,
          phase,
          currentManufacturer: null,
          currentFixture: null,
          totalFixtures: 0,
          importedCount: 0,
          failedCount: 0,
          skippedCount: 0,
          percentComplete: 0,
          startedAt: null,
          completedAt: null,
          estimatedSecondsRemaining: null,
          errorMessage: null,
          oflVersion: null,
          usingBundledData: false,
        },
      },
    },
  };
}

function updatesMock(): MockedResponse {
  return {
    request: { query: CHECK_OFL_UPDATES },
    result: {
      data: {
        checkOFLUpdates: {
          __typename: 'OFLUpdateCheckResult',
          currentFixtureCount: 0,
          oflFixtureCount: 0,
          newFixtureCount: 0,
          changedFixtureCount: 0,
          changedInUseCount: 0,
          fixtureUpdates: [],
          oflVersion: null,
          checkedAt: null,
        },
      },
    },
  };
}

function triggerMock(opts: {
  result?: MockedResponse['result'];
  error?: Error;
}): MockedResponse {
  return {
    request: { query: TRIGGER_OFL_IMPORT, variables: TRIGGER_VARIABLES },
    ...(opts.error ? { error: opts.error } : { result: opts.result }),
  };
}

function cancelMock(opts: {
  result?: MockedResponse['result'];
  error?: Error;
}): MockedResponse {
  return {
    request: { query: CANCEL_OFL_IMPORT },
    ...(opts.error ? { error: opts.error } : { result: opts.result }),
  };
}

function triggerResult(
  success: boolean,
  errorMessage: string | null,
  successfulImports = 0,
): MockedResponse['result'] {
  return {
    data: {
      triggerOFLImport: {
        __typename: 'OFLImportResult',
        success,
        stats: {
          __typename: 'OFLImportStats',
          totalProcessed: 0,
          successfulImports,
          failedImports: 0,
          skippedDuplicates: 0,
          updatedFixtures: 0,
          durationSeconds: 0,
        },
        errorMessage,
        oflVersion: 'x',
      },
    },
  };
}

function renderOFL(mocks: MockedResponse[]) {
  return render(
    <MockedProvider mocks={mocks} addTypename={false}>
      <OFLManagement />
    </MockedProvider>,
  );
}

beforeEach(() => {
  Object.assign(mockAuth, { isAuthEnabled: false, isAdmin: false, isDeviceAuth: false });
});

describe('OFLManagement actions', () => {
  it('shows a GraphQL rejection from triggerOFLImport', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
      triggerMock({ result: { errors: [new GraphQLError('not authorized')] } }),
    ]);

    await user.click(await screen.findByRole('button', { name: 'Import/Update' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to start fixture library import: not authorized',
    );
  });

  it('shows a network error and re-enables Import/Update', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
      triggerMock({ error: new Error('Network down') }),
    ]);

    await user.click(await screen.findByRole('button', { name: 'Import/Update' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to start fixture library import: Network down',
    );
    expect(screen.getByRole('button', { name: 'Import/Update' })).toBeEnabled();
  });

  it('shows a GraphQL rejection from cancelOFLImport', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.DOWNLOADING, true),
      updatesMock(),
      cancelMock({ result: { errors: [new GraphQLError('not authorized')] } }),
    ]);

    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to cancel fixture library import: not authorized',
    );
  });

  it('clears the previous error when the next import succeeds', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
      triggerMock({ result: { errors: [new GraphQLError('not authorized')] } }),
      triggerMock({ result: triggerResult(true, null, 3) }),
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
    ]);

    await user.click(await screen.findByRole('button', { name: 'Import/Update' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to start fixture library import: not authorized',
    );

    await user.click(screen.getByRole('button', { name: 'Import/Update' }));
    await screen.findByText('Import Completed');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('clears the previous error when the next cancel succeeds', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.DOWNLOADING, true),
      updatesMock(),
      cancelMock({ result: { errors: [new GraphQLError('boom')] } }),
      cancelMock({ result: { data: { cancelOFLImport: true } } }),
      statusMock(OFLImportPhase.DOWNLOADING, true),
    ]);

    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to cancel fixture library import: boom',
    );

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('keeps the Import Failed result block for a success:false envelope', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
      triggerMock({ result: triggerResult(false, 'download failed') }),
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
    ]);

    await user.click(await screen.findByRole('button', { name: 'Import/Update' }));

    await screen.findByText('Import Failed');
    expect(screen.getByText('download failed')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('admin gating', () => {
  it('auth disabled: controls enabled and no admin note', async () => {
    Object.assign(mockAuth, { isAuthEnabled: false, isAdmin: false, isDeviceAuth: false });
    renderOFL([statusMock(OFLImportPhase.IDLE, false), updatesMock()]);

    expect(await screen.findByRole('button', { name: 'Import/Update' })).toBeEnabled();
    expect(screen.queryByText(FIXTURE_LIBRARY_ADMIN_NOTE)).not.toBeInTheDocument();
  });

  it('JWT admin: controls enabled and no admin note', async () => {
    Object.assign(mockAuth, { isAuthEnabled: true, isAdmin: true, isDeviceAuth: false });
    renderOFL([statusMock(OFLImportPhase.IDLE, false), updatesMock()]);

    expect(await screen.findByRole('button', { name: 'Import/Update' })).toBeEnabled();
    expect(screen.queryByText(FIXTURE_LIBRARY_ADMIN_NOTE)).not.toBeInTheDocument();
  });

  it('JWT non-admin: Import/Update disabled and admin note shown', async () => {
    Object.assign(mockAuth, { isAuthEnabled: true, isAdmin: false, isDeviceAuth: false });
    // IDLE status: while importing, isImporting alone would disable the button.
    renderOFL([statusMock(OFLImportPhase.IDLE, false), updatesMock()]);

    expect(await screen.findByRole('button', { name: 'Import/Update' })).toBeDisabled();
    expect(screen.getByText(FIXTURE_LIBRARY_ADMIN_NOTE)).toBeInTheDocument();
  });

  it('JWT non-admin: progress-bar Cancel disabled', async () => {
    Object.assign(mockAuth, { isAuthEnabled: true, isAdmin: false, isDeviceAuth: false });
    renderOFL([statusMock(OFLImportPhase.DOWNLOADING, true), updatesMock()]);

    expect(await screen.findByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('JWT non-admin: Check Updates stays enabled', async () => {
    Object.assign(mockAuth, { isAuthEnabled: true, isAdmin: false, isDeviceAuth: false });
    renderOFL([statusMock(OFLImportPhase.IDLE, false), updatesMock()]);

    expect(await screen.findByRole('button', { name: 'Check Updates' })).toBeEnabled();
  });

  it('device-only auth is not gated and shows the server rejection', async () => {
    Object.assign(mockAuth, { isAuthEnabled: true, isAdmin: false, isDeviceAuth: true });
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
      triggerMock({ result: { errors: [new GraphQLError('not authorized')] } }),
    ]);

    const button = await screen.findByRole('button', { name: 'Import/Update' });
    expect(button).toBeEnabled();
    expect(screen.queryByText(FIXTURE_LIBRARY_ADMIN_NOTE)).not.toBeInTheDocument();

    await user.click(button);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to start fixture library import: not authorized',
    );
  });
});
