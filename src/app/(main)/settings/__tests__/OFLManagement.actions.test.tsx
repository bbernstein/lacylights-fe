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
// progress subscription so no subscription mock is needed. A test can push a
// progress status by setting mockSubscription.data and re-rendering.
const mockSubscription: { data: unknown } = { data: undefined };
// When enabled, the status query's refetch promise is wrapped to count
// rejections the component leaves unhandled (jest's sandboxed `process` never
// sees real unhandledRejection events, so they can't be observed directly).
const mockStatusRefetch = { track: false, unhandledRejections: 0 };
jest.mock('@apollo/client', () => {
  const actual = jest.requireActual('@apollo/client');
  return {
    ...actual,
    useSubscription: () => ({ data: mockSubscription.data }),
    useQuery: (...args: Parameters<typeof actual.useQuery>) => {
      const result = actual.useQuery(...args);
      const query = args[0] as { definitions?: { name?: { value?: string } }[] };
      const isStatusQuery = query.definitions?.some(
        (d) => d.name?.value === 'GetOFLImportStatus',
      );
      if (!mockStatusRefetch.track || !isStatusQuery) return result;
      return {
        ...result,
        refetch: (...refetchArgs: unknown[]) => {
          const promise: Promise<unknown> = result.refetch(...refetchArgs);
          let handled = false;
          promise.then(undefined, () => {
            if (!handled) mockStatusRefetch.unhandledRejections += 1;
          });
          return {
            then: (onFulfilled?: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) => {
              if (onRejected) handled = true;
              return promise.then(onFulfilled, onRejected);
            },
            catch: (onRejected: (e: unknown) => unknown) => {
              handled = true;
              return promise.catch(onRejected);
            },
          };
        },
      };
    },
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
function statusData(phase: OFLImportPhase, isImporting: boolean) {
  return {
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
  };
}

function statusMock(phase: OFLImportPhase, isImporting: boolean): MockedResponse {
  return {
    request: { query: GET_OFL_IMPORT_STATUS },
    result: { data: { oflImportStatus: statusData(phase, isImporting) } },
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
  mockSubscription.data = undefined;
  Object.assign(mockStatusRefetch, { track: false, unhandledRejections: 0 });
});

describe('OFLManagement actions', () => {
  it('shows a GraphQL rejection from triggerOFLImport', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
      triggerMock({ result: { errors: [new GraphQLError('not authorized')] } }),
      statusMock(OFLImportPhase.IDLE, false), // refetched by the trigger onError
    ]);

    await user.click(await screen.findByRole('button', { name: 'Import/Update' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Fixture library import failed: not authorized',
    );
  });

  it('shows a network error and re-enables Import/Update', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
      triggerMock({ error: new Error('Network down') }),
      statusMock(OFLImportPhase.IDLE, false), // refetched by the trigger onError
    ]);

    await user.click(await screen.findByRole('button', { name: 'Import/Update' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Fixture library import failed: Network down',
    );
    expect(screen.getByRole('button', { name: 'Import/Update' })).toBeEnabled();
  });

  it('refetches the status when the trigger request fails mid-import', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
      // e.g. a 504 from a 120s proxy timeout while the import keeps running.
      triggerMock({ error: new Error('Received status code 504') }),
      statusMock(OFLImportPhase.PARSING, true),
    ]);

    await user.click(await screen.findByRole('button', { name: 'Import/Update' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Fixture library import failed: Received status code 504',
    );
    // The refetched status shows the import is still running.
    expect(await screen.findByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('shows a GraphQL rejection from cancelOFLImport', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.DOWNLOADING, true),
      updatesMock(),
      cancelMock({ result: { errors: [new GraphQLError('not authorized')] } }),
      statusMock(OFLImportPhase.DOWNLOADING, true), // refetched by the cancel onError
    ]);

    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to cancel fixture library import: not authorized',
    );
  });

  it('refetches the status when the cancel request fails', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.DOWNLOADING, true),
      updatesMock(),
      // e.g. the request timed out after the server had already cancelled.
      cancelMock({ error: new Error('Received status code 504') }),
      statusMock(OFLImportPhase.CANCELLED, false),
      updatesMock(), // refetched by the terminal-phase effect
    ]);

    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to cancel fixture library import: Received status code 504',
    );
    // The refetched status shows the import is no longer running.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument(),
    );
    expect(await screen.findByRole('button', { name: 'Import/Update' })).toBeEnabled();
  });

  it('clears the previous error when the next import succeeds', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
      triggerMock({ result: { errors: [new GraphQLError('not authorized')] } }),
      statusMock(OFLImportPhase.IDLE, false), // refetched by the trigger onError
      triggerMock({ result: triggerResult(true, null, 3) }),
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
    ]);

    await user.click(await screen.findByRole('button', { name: 'Import/Update' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Fixture library import failed: not authorized',
    );

    await user.click(screen.getByRole('button', { name: 'Import/Update' }));
    await screen.findByText('Import Completed');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('clears the previous error as soon as the next import is attempted', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
      triggerMock({ result: { errors: [new GraphQLError('not authorized')] } }),
      statusMock(OFLImportPhase.IDLE, false), // refetched by the trigger onError
      // Kept in flight so the check below runs before onCompleted could clear it.
      { ...triggerMock({ result: triggerResult(true, null, 3) }), delay: 1000 },
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
    ]);

    await user.click(await screen.findByRole('button', { name: 'Import/Update' }));
    await screen.findByRole('alert');

    await user.click(screen.getByRole('button', { name: 'Import/Update' }));
    expect(screen.getByRole('button', { name: 'Starting...' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await screen.findByText('Import Completed', {}, { timeout: 3000 });
  });

  it('clears the previous error when the next cancel succeeds', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.DOWNLOADING, true),
      updatesMock(),
      cancelMock({ result: { errors: [new GraphQLError('boom')] } }),
      statusMock(OFLImportPhase.DOWNLOADING, true), // refetched by the cancel onError
      cancelMock({ result: { data: { cancelOFLImport: true } } }),
      // The successful cancel's onCompleted refetch is the only one that sees
      // the import gone, so the progress bar going away proves the second
      // cancel ran and succeeded.
      statusMock(OFLImportPhase.IDLE, false),
    ]);

    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to cancel fixture library import: boom',
    );

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    // Wait for the cancel mutation and its status refetch to settle, then
    // check that no error came back.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument(),
    );
    expect(await screen.findByRole('button', { name: 'Import/Update' })).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('dismisses the error alert with its close button', async () => {
    const user = userEvent.setup();
    renderOFL([
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
      triggerMock({ result: { errors: [new GraphQLError('not authorized')] } }),
      statusMock(OFLImportPhase.IDLE, false), // refetched by the trigger onError
    ]);

    await user.click(await screen.findByRole('button', { name: 'Import/Update' }));
    await screen.findByRole('alert');

    await user.click(screen.getByRole('button', { name: 'Dismiss error' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('clears a stale cancel error when the running import completes', async () => {
    const user = userEvent.setup();
    const progress = (phase: OFLImportPhase, isImporting: boolean) => ({
      oflImportProgress: statusData(phase, isImporting),
    });
    const { rerender } = renderOFL([
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
      // The trigger mutation stays pending for the whole import (go runs it
      // synchronously); the delay keeps it in flight while Cancel fails.
      { ...triggerMock({ result: triggerResult(true, null, 3) }), delay: 1500 },
      cancelMock({ result: { errors: [new GraphQLError('cancel failed')] } }),
      statusMock(OFLImportPhase.DOWNLOADING, true), // refetched by the cancel onError
      statusMock(OFLImportPhase.COMPLETE, false),
      updatesMock(),
      updatesMock(),
    ]);
    // MockedProvider builds its client once, so this re-render keeps the
    // original client and mocks; it only makes the stubbed subscription re-read.
    const rerenderOFL = () =>
      rerender(
        <MockedProvider mocks={[]} addTypename={false}>
          <OFLManagement />
        </MockedProvider>,
      );

    await user.click(await screen.findByRole('button', { name: 'Import/Update' }));

    // The import starts: progress arrives over the subscription.
    mockSubscription.data = progress(OFLImportPhase.DOWNLOADING, true);
    rerenderOFL();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to cancel fixture library import: cancel failed',
    );

    // The import finishes anyway and the pending trigger resolves.
    mockSubscription.data = progress(OFLImportPhase.COMPLETE, false);
    rerenderOFL();
    expect(await screen.findByText('Import Completed', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('clears a trigger transport error when the import later completes', async () => {
    const user = userEvent.setup();
    const { rerender } = renderOFL([
      statusMock(OFLImportPhase.IDLE, false),
      updatesMock(),
      // e.g. a 504 from a 120s proxy timeout while the import keeps running.
      triggerMock({ error: new Error('Received status code 504') }),
      statusMock(OFLImportPhase.PARSING, true), // refetched by the trigger onError
      updatesMock(), // refetched by the terminal-phase effect
    ]);

    await user.click(await screen.findByRole('button', { name: 'Import/Update' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Fixture library import failed: Received status code 504',
    );
    expect(await screen.findByRole('button', { name: 'Cancel' })).toBeInTheDocument();

    // The import finishes anyway; there is no pending trigger to clear the alert.
    mockSubscription.data = { oflImportProgress: statusData(OFLImportPhase.COMPLETE, false) };
    rerender(
      <MockedProvider mocks={[]} addTypename={false}>
        <OFLManagement />
      </MockedProvider>,
    );
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it.each([
    ['the status error', 'OFL download failed: disk full', 'Fixture library import failed: OFL download failed: disk full'],
    ['a fallback when the status has no error', null, 'Fixture library import failed (the server reported no details).'],
  ] as const)(
    'replaces a trigger transport error with %s when the import later fails',
    async (_label, statusError, alertText) => {
      const user = userEvent.setup();
      const { rerender } = renderOFL([
        statusMock(OFLImportPhase.IDLE, false),
        updatesMock(),
        // e.g. a 504 from a 120s proxy timeout while the import keeps running.
        triggerMock({ error: new Error('Received status code 504') }),
        statusMock(OFLImportPhase.PARSING, true), // refetched by the trigger onError
        updatesMock(), // refetched by the terminal-phase effect
      ]);

      await user.click(await screen.findByRole('button', { name: 'Import/Update' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Fixture library import failed: Received status code 504',
      );
      expect(await screen.findByRole('button', { name: 'Cancel' })).toBeInTheDocument();

      // The import then fails on the server. Nothing else on the page shows it:
      // there is no result block and the progress bar unmounts.
      mockSubscription.data = {
        oflImportProgress: {
          ...statusData(OFLImportPhase.FAILED, false),
          errorMessage: statusError,
        },
      };
      rerender(
        <MockedProvider mocks={[]} addTypename={false}>
          <OFLManagement />
        </MockedProvider>,
      );
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument(),
      );
      expect(await screen.findByRole('alert')).toHaveTextContent(alertText);
      expect(screen.getByRole('alert')).not.toHaveTextContent('504');
    },
  );

  it('does not raise an alert for a FAILED status when no action error is showing', async () => {
    renderOFL([
      // An earlier import failed; this tab made no request.
      {
        request: { query: GET_OFL_IMPORT_STATUS },
        result: {
          data: {
            oflImportStatus: {
              ...statusData(OFLImportPhase.FAILED, false),
              errorMessage: 'old failure',
            },
          },
        },
      },
      updatesMock(), // initial updates check
      updatesMock(), // refetched by the terminal-phase effect on mount
    ]);

    expect(await screen.findByRole('button', { name: 'Import/Update' })).toBeEnabled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Check Updates' })).toBeEnabled(),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('clears a cancel error when an import started elsewhere completes', async () => {
    const user = userEvent.setup();
    // The import is already running (another tab, another user, or before a
    // reload), so this tab has no pending trigger.
    const { rerender } = renderOFL([
      statusMock(OFLImportPhase.DOWNLOADING, true),
      updatesMock(),
      cancelMock({ result: { errors: [new GraphQLError('cancel failed')] } }),
      statusMock(OFLImportPhase.DOWNLOADING, true), // refetched by the cancel onError
      updatesMock(), // refetched by the terminal-phase effect
    ]);

    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to cancel fixture library import: cancel failed',
    );

    mockSubscription.data = { oflImportProgress: statusData(OFLImportPhase.COMPLETE, false) };
    rerender(
      <MockedProvider mocks={[]} addTypename={false}>
        <OFLManagement />
      </MockedProvider>,
    );
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it.each([
    ['trigger', 'Import/Update', OFLImportPhase.IDLE, false, 'Fixture library import failed: Network down'],
    ['cancel', 'Cancel', OFLImportPhase.DOWNLOADING, true, 'Failed to cancel fixture library import: Network down'],
  ] as const)(
    'handles a failed status refetch after a failed %s (no unhandled rejection)',
    async (action, buttonName, phase, isImporting, alertText) => {
      mockStatusRefetch.track = true;
      const user = userEvent.setup();
      renderOFL([
        statusMock(phase, isImporting),
        updatesMock(),
        action === 'trigger'
          ? triggerMock({ error: new Error('Network down') })
          : cancelMock({ error: new Error('Network down') }),
        // The outage also fails the status refetch from onError.
        { request: { query: GET_OFL_IMPORT_STATUS }, error: new Error('Network down') },
      ]);

      await user.click(await screen.findByRole('button', { name: buttonName }));
      expect(await screen.findByRole('alert')).toHaveTextContent(alertText);
      // Let the failed refetch settle.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(mockStatusRefetch.unhandledRejections).toBe(0);
      expect(screen.getByRole('alert')).toHaveTextContent(alertText);
    },
  );

  it('keeps a trigger rejection when an earlier import left the status COMPLETE', async () => {
    const user = userEvent.setup();
    renderOFL([
      // The previous import finished: the server status stays COMPLETE.
      statusMock(OFLImportPhase.COMPLETE, false),
      updatesMock(), // initial updates check
      updatesMock(), // refetched by the terminal-phase effect on mount
      triggerMock({ result: { errors: [new GraphQLError('not authorized')] } }),
      statusMock(OFLImportPhase.COMPLETE, false), // refetched by the trigger onError
    ]);

    await user.click(await screen.findByRole('button', { name: 'Import/Update' }));

    // The phase did not change, so the terminal-phase clear must not hide the
    // rejection of this new attempt.
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Fixture library import failed: not authorized',
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Fixture library import failed: not authorized',
    );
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

  it('JWT non-admin: disabled controls carry the admin note as their description', async () => {
    Object.assign(mockAuth, { isAuthEnabled: true, isAdmin: false, isDeviceAuth: false });
    renderOFL([statusMock(OFLImportPhase.DOWNLOADING, true), updatesMock()]);

    expect(await screen.findByRole('button', { name: 'Cancel' })).toHaveAccessibleDescription(
      FIXTURE_LIBRARY_ADMIN_NOTE,
    );
    expect(screen.getByRole('button', { name: 'Import/Update' })).toHaveAccessibleDescription(
      FIXTURE_LIBRARY_ADMIN_NOTE,
    );
  });

  it('JWT non-admin: disabled Cancel points at the visible note and keeps a hover title', async () => {
    Object.assign(mockAuth, { isAuthEnabled: true, isAdmin: false, isDeviceAuth: false });
    renderOFL([statusMock(OFLImportPhase.DOWNLOADING, true), updatesMock()]);

    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    const note = screen.getByText(FIXTURE_LIBRARY_ADMIN_NOTE);
    // Same mechanism as Import/Update (the visible note), plus a mouse tooltip.
    expect(note.id).not.toBe('');
    expect(cancel).toHaveAttribute('aria-describedby', note.id);
    expect(screen.getByRole('button', { name: 'Import/Update' })).toHaveAttribute(
      'aria-describedby',
      note.id,
    );
    expect(cancel).toHaveAttribute('title', FIXTURE_LIBRARY_ADMIN_NOTE);
  });

  it('JWT admin: controls have no admin-note description', async () => {
    Object.assign(mockAuth, { isAuthEnabled: true, isAdmin: true, isDeviceAuth: false });
    renderOFL([statusMock(OFLImportPhase.DOWNLOADING, true), updatesMock()]);

    expect(await screen.findByRole('button', { name: 'Cancel' })).toHaveAccessibleDescription('');
    expect(screen.getByRole('button', { name: 'Import/Update' })).toHaveAccessibleDescription('');
  });

  it('JWT non-admin: import options are disabled and described by the admin note', async () => {
    Object.assign(mockAuth, { isAuthEnabled: true, isAdmin: false, isDeviceAuth: false });
    const user = userEvent.setup();
    renderOFL([statusMock(OFLImportPhase.IDLE, false), updatesMock()]);

    await user.click(await screen.findByRole('button', { name: 'Import Options' }));

    const options = screen.getAllByRole('checkbox');
    expect(options).toHaveLength(3);
    for (const option of options) {
      expect(option).toBeDisabled();
      expect(option).toHaveAccessibleDescription(FIXTURE_LIBRARY_ADMIN_NOTE);
    }
  });

  it('JWT admin: import options are enabled with no admin-note description', async () => {
    Object.assign(mockAuth, { isAuthEnabled: true, isAdmin: true, isDeviceAuth: false });
    const user = userEvent.setup();
    renderOFL([statusMock(OFLImportPhase.IDLE, false), updatesMock()]);

    await user.click(await screen.findByRole('button', { name: 'Import Options' }));

    const options = screen.getAllByRole('checkbox');
    expect(options).toHaveLength(3);
    for (const option of options) {
      expect(option).toBeEnabled();
      expect(option).toHaveAccessibleDescription('');
    }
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
      statusMock(OFLImportPhase.IDLE, false), // refetched by the trigger onError
    ]);

    const button = await screen.findByRole('button', { name: 'Import/Update' });
    expect(button).toBeEnabled();
    expect(screen.queryByText(FIXTURE_LIBRARY_ADMIN_NOTE)).not.toBeInTheDocument();

    await user.click(button);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Fixture library import failed: not authorized',
    );
  });
});
