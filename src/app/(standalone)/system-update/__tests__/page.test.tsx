import { render, screen, fireEvent, act } from '@testing-library/react';
import { MockedProvider, MockedResponse } from '@apollo/client/testing';
import SystemUpdatePage from '../page';
import {
  GET_SYSTEM_VERSIONS,
  GET_BUILD_INFO,
  UPDATE_REPOSITORY,
  UPDATE_ALL_REPOSITORIES,
} from '@/graphql/versionManagement';
import { reloadPage } from '@/lib/page-load';

jest.mock('@/lib/page-load', () => ({ reloadPage: jest.fn(), openPage: jest.fn() }));

// The server is healthy again as soon as the page starts polling, unless a test
// keeps it down.
let mockServerUp = true;
jest.mock('@/hooks/useHealthCheck', () => {
  const checkHealth = async () => ({ isHealthy: mockServerUp });
  return { useHealthCheck: () => ({ checkHealth, lastResult: null }) };
});

const NOTICE =
  'Platform updated to v0.2.23. nginx config was edited by hand and was not updated; see docs/TROUBLESHOOTING.md';

const result = (repository: string, message: string | null, success = true) => ({
  __typename: 'UpdateResult',
  success,
  repository,
  previousVersion: 'v0.2.22',
  newVersion: 'v0.2.23',
  message,
  error: success ? null : 'download failed',
});

const versions: MockedResponse = {
  request: { query: GET_SYSTEM_VERSIONS },
  maxUsageCount: Number.POSITIVE_INFINITY,
  result: {
    data: {
      systemVersions: {
        __typename: 'SystemVersionInfo',
        versionManagementSupported: true,
        lastChecked: '2026-01-01T00:00:00Z',
        repositories: ['lacylights-rpi', 'lacylights-fe'].map((repository) => ({
          __typename: 'RepositoryVersion',
          repository,
          installed: 'v0.2.22',
          latest: 'v0.2.23',
          updateAvailable: true,
        })),
      },
    },
  },
};

const buildInfo: MockedResponse = {
  request: { query: GET_BUILD_INFO },
  maxUsageCount: Number.POSITIVE_INFINITY,
  result: {
    data: {
      buildInfo: {
        __typename: 'BuildInfo',
        version: 'v0.2.23',
        gitCommit: 'abcdef0',
        buildTime: '2026-01-01T00:00:00Z',
      },
    },
  },
};

const updateOne = (repository: string, message: string | null, success = true): MockedResponse => ({
  request: { query: UPDATE_REPOSITORY, variables: { repository, version: undefined } },
  result: { data: { updateRepository: result(repository, message, success) } },
});

const updateAll = (...results: ReturnType<typeof result>[]): MockedResponse => ({
  request: { query: UPDATE_ALL_REPOSITORIES },
  result: { data: { updateAllRepositories: results } },
});

/** Advances fake time one second at a time, so that each countdown step renders. */
async function tick(seconds: number) {
  for (let i = 0; i < seconds; i++) {
    await act(() => jest.advanceTimersByTimeAsync(1000));
  }
}

async function renderPage(mutation: MockedResponse) {
  render(
    <MockedProvider mocks={[versions, buildInfo, mutation]}>
      <SystemUpdatePage />
    </MockedProvider>
  );
  await tick(1);
}

/** Clicks the "Update" button of the repository row (rpi first, then fe). */
async function update(row: number) {
  fireEvent.click(screen.getAllByRole('button', { name: 'Update' })[row]);
  await tick(1);
}

const RPI = 0;
const FE = 1;

describe('SystemUpdatePage update messages', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockServerUp = true;
    jest.mocked(reloadPage).mockClear();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows a platform message and waits for the user before reloading', async () => {
    await renderPage(updateOne('lacylights-rpi', NOTICE));
    await update(RPI);
    await tick(10);

    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.queryByText(/Refreshing page/)).not.toBeInTheDocument();
    expect(reloadPage).not.toHaveBeenCalled();

    const button = screen.getByRole('button', { name: 'Refresh the page now' });
    expect(button).toHaveTextContent('Refresh Now');
    fireEvent.click(button);
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it('announces the message in a live region that exists before the update completes', async () => {
    await renderPage(updateOne('lacylights-rpi', NOTICE));
    fireEvent.click(screen.getAllByRole('button', { name: 'Update' })[RPI]);
    const region = screen.getByTestId('update-announcement');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toBeEmptyDOMElement();

    await tick(1);

    expect(region).toHaveTextContent(NOTICE);
  });

  it.each([
    ['a platform update without a message', 'lacylights-rpi', null, RPI],
    ['a platform update with an empty message', 'lacylights-rpi', '', RPI],
    ['a frontend update with a message', 'lacylights-fe', 'Frontend updated', FE],
  ])('counts down and reloads after %s', async (_name, repository, message, row) => {
    await renderPage(updateOne(repository, message));
    await update(row);

    expect(screen.getByText(/Refreshing page in \d seconds?/)).toBeInTheDocument();
    await tick(2);
    expect(reloadPage).not.toHaveBeenCalled();
    await tick(4);
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it('keeps the platform message on screen after Update All and a backend restart', async () => {
    await renderPage(
      updateAll(result('lacylights-rpi', NOTICE), result('lacylights-go', 'Backend updated'))
    );
    fireEvent.click(screen.getByRole('button', { name: 'Update All' }));
    await tick(15);

    expect(screen.getByText('Update completed successfully!')).toBeInTheDocument();
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.queryByText('Backend updated')).not.toBeInTheDocument();
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it('shows only a successful platform message in Last Update Results', async () => {
    mockServerUp = false;
    await renderPage(
      updateAll(
        result('lacylights-rpi', NOTICE),
        result('lacylights-go', 'Update scheduled - service will restart automatically')
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Update All' }));
    await tick(95);
    expect(screen.getByText(/Timeout waiting for server to restart/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByText('Last Update Results')).toBeInTheDocument();
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.queryByText(/Update scheduled/)).not.toBeInTheDocument();
  });

  it('does not show the message of a failed platform result', async () => {
    await renderPage(updateAll(result('lacylights-rpi', 'ignored for a failure', false)));
    fireEvent.click(screen.getByRole('button', { name: 'Update All' }));
    await tick(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByText('Last Update Results')).toBeInTheDocument();
    expect(screen.queryByText('ignored for a failure')).not.toBeInTheDocument();
  });
});
