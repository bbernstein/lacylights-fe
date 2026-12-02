import { render, screen, fireEvent } from '@testing-library/react';
import { MockedProvider } from '@apollo/client/testing';
import FixturesPage from '../page';
import { GET_PROJECT_FIXTURES } from '@/graphql/fixtures';
import { FixtureType } from '@/types';

// Mocked hook results keep their identity between renders: the page has
// effects that depend on them.
const mockProjectContext = { currentProject: { id: 'project-1', name: 'Show' }, loading: false };
const mockStreamDock = { publishFixturesBrowserState: jest.fn(), registerBrowseHandlers: jest.fn() };
const mockRecentItems = { addItem: jest.fn() };
const mockRouter = { push: jest.fn() };
const mockEditFixtureModal = jest.fn();

jest.mock('@/contexts/ProjectContext', () => ({ useProject: () => mockProjectContext }));
jest.mock('@/contexts/StreamDockContext', () => ({ useStreamDock: () => mockStreamDock }));
jest.mock('@/hooks/useRecentItems', () => ({ useRecentItems: () => mockRecentItems }));
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));

jest.mock('@/components/AddFixtureModal', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/ImportOFLFixtureModal', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/ExportMenuButton', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/EditFixtureModal', () => ({
  __esModule: true,
  default: (props: unknown) => {
    mockEditFixtureModal(props);
    return null;
  },
}));

const fixture = {
  __typename: 'FixtureInstance',
  id: 'fx-1',
  name: 'Par 1',
  description: null,
  universe: 1,
  startChannel: 1,
  tags: [],
  projectOrder: 1,
  createdAt: '2026-01-01T00:00:00Z',
  definitionId: 'def-1',
  manufacturer: 'Acme',
  model: 'Multi Mode Par',
  type: FixtureType.LED_PAR,
  modeName: '8-channel',
  channelCount: 8,
  channels: [],
};

const mocks = [
  {
    request: { query: GET_PROJECT_FIXTURES, variables: { projectId: 'project-1' } },
    result: { data: { project: { __typename: 'Project', id: 'project-1', fixtures: [fixture] } } },
  },
];

describe('FixturesPage', () => {
  it('passes the project id to the edit modal', async () => {
    render(
      <MockedProvider mocks={mocks}>
        <FixturesPage />
      </MockedProvider>,
    );

    // The mobile and desktop views both render an edit button.
    const editButtons = await screen.findAllByTitle('Edit fixture');
    fireEvent.click(editButtons[0]);

    expect(mockEditFixtureModal).toHaveBeenLastCalledWith(
      expect.objectContaining({
        isOpen: true,
        projectId: 'project-1',
        fixture: expect.objectContaining({ id: 'fx-1' }),
      }),
    );
  });
});
