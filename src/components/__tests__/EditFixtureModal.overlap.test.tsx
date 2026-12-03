import { render, screen, fireEvent } from '@testing-library/react';
import EditFixtureModal from '../EditFixtureModal';
import { GET_PROJECT_FIXTURES } from '@/graphql/fixtures';
import { FixtureModelOption } from '@/hooks/useFixtureModels';
import { FixtureInstance, FixtureType } from '@/types';

// Everything the mocked hooks return keeps its identity between renders, as
// the real hooks do; the modal's effects depend on it.
const mockMutate = jest.fn();
const mockMutationResult = [mockMutate, { loading: false }];
const mockSkippedQueryResult = { data: undefined, loading: false };
const mockLazyQueryResult = [jest.fn(), { loading: false }];
const mockLoadModels = jest.fn();
const mockSourcePrecedence = { precedence: [], loading: false };
const mockQueryCalls = jest.fn();
let mockProjectQueryResult: { data: unknown; loading: boolean };
let mockModels: FixtureModelOption[] = [];

jest.mock('@apollo/client', () => ({
  ...jest.requireActual('@apollo/client'),
  useQuery: (query: unknown, options: { skip?: boolean }) => {
    mockQueryCalls(query, options);
    return options.skip === false ? mockProjectQueryResult : mockSkippedQueryResult;
  },
  useLazyQuery: () => mockLazyQueryResult,
  useMutation: () => mockMutationResult,
}));

jest.mock('@/hooks/useMediaQuery', () => ({ useIsMobile: () => false }));

jest.mock('@/hooks/useFixtureModels', () => ({
  useFixtureModels: () => ({ loadModels: mockLoadModels, models: mockModels, loading: false }),
}));

jest.mock('@/hooks/useFixtureSourcePrecedence', () => ({
  useFixtureSourcePrecedence: () => mockSourcePrecedence,
}));

const makeModels = (): FixtureModelOption[] => [
  {
    id: 'def-1',
    model: 'Multi Mode Par',
    modes: [
      { id: 'mode-8', name: '8-channel', channelCount: 8 },
      { id: 'mode-20', name: '20-channel', channelCount: 20 },
    ],
  },
  {
    id: 'def-2',
    model: 'Other Par',
    modes: [{ id: 'other-4', name: '4-channel', channelCount: 4 }],
  },
];

// Like the fixtures on the Fixtures page, it has no `project`.
const makeFixture = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 'fx-1',
    name: 'Par 1',
    description: '',
    universe: 1,
    startChannel: 1,
    tags: [],
    definitionId: 'def-1',
    manufacturer: 'Acme',
    model: 'Multi Mode Par',
    type: FixtureType.LED_PAR,
    modeName: '8-channel',
    channelCount: 8,
    channels: [],
    ...overrides,
  }) as unknown as FixtureInstance;

const makeNeighbour = (overrides: Record<string, unknown> = {}) => ({
  id: 'fx-2',
  name: 'Next Par',
  universe: 1,
  startChannel: 21,
  channelCount: 8,
  ...overrides,
});

const renderModal = ({
  fixture = makeFixture(),
  neighbours = [makeNeighbour()],
  projectId = 'project-1',
}: {
  fixture?: FixtureInstance;
  neighbours?: ReturnType<typeof makeNeighbour>[];
  projectId?: string | null;
} = {}) => {
  // The project's list includes the fixture being edited.
  mockProjectQueryResult = {
    data: { project: { fixtures: [fixture, ...neighbours] } },
    loading: false,
  };
  const onClose = jest.fn();
  const onFixtureUpdated = jest.fn();
  const modal = () => (
    <EditFixtureModal
      isOpen
      onClose={onClose}
      fixture={fixture}
      onFixtureUpdated={onFixtureUpdated}
      projectId={projectId ?? undefined}
    />
  );
  const { rerender } = render(modal());
  return {
    // The model list empties while the fixture is being edited.
    emptyModels: () => {
      mockModels = [];
      rerender(modal());
    },
    // The model list reloads while the fixture is being edited.
    reloadModels: (models: FixtureModelOption[]) => {
      mockModels = models;
      rerender(modal());
    },
  };
};

const setField = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

const setStart = (channel: number) => setField('Start Channel', String(channel));

const pickMode = (modeId: string) => setField('Mode', modeId);

const pickOtherPar = () => {
  setField('Model', 'Other');
  fireEvent.click(screen.getByRole('button', { name: 'Other Par' }));
};

const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Update Fixture' }));

const expectSaved = () => {
  submit();
  expect(screen.queryByText('Error updating fixture')).not.toBeInTheDocument();
  expect(mockMutate).toHaveBeenCalledTimes(1);
  return mockMutate.mock.calls[0][0].variables.input;
};

const expectBlocked = (message: string) => {
  submit();
  expect(screen.getByText(message)).toBeInTheDocument();
  expect(mockMutate).not.toHaveBeenCalled();
};

const overlapMessage = (used: string, other = 'U1:21-28') =>
  `Channel overlap detected with fixture "Next Par" (${other}). Your fixture would use channels ${used}.`;

const expectProjectFixturesLoaded = () => {
  expect(mockQueryCalls).toHaveBeenLastCalledWith(
    GET_PROJECT_FIXTURES,
    expect.objectContaining({ variables: { projectId: 'project-1' }, skip: false }),
  );
};

describe('EditFixtureModal channel checks', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockModels = makeModels();
  });

  describe('loading the project fixtures', () => {
    it('loads project fixtures by the projectId prop', () => {
      renderModal();
      expectProjectFixturesLoaded();
    });

    it('falls back to fixture.project when no projectId is given', () => {
      renderModal({ fixture: makeFixture({ project: { id: 'project-1' } }), projectId: null });
      expectProjectFixturesLoaded();
    });
  });

  describe('moving the fixture', () => {
    it("moving the fixture checks the current mode's footprint", () => {
      renderModal();
      setStart(14);
      expectBlocked(overlapMessage('14-21'));
    });

    it('a move that just fits is saved without modeId', () => {
      renderModal();
      setStart(13);
      const input = expectSaved();
      expect(input.startChannel).toBe(13);
      expect(input).not.toHaveProperty('modeId');
    });

    it("the other fixture's real footprint is used: its last channel is taken", () => {
      renderModal();
      setStart(28);
      expectBlocked(overlapMessage('28-35'));
    });

    it("the other fixture's real footprint is used: the channel after it is free", () => {
      renderModal();
      setStart(29);
      expect(expectSaved().startChannel).toBe(29);
    });

    it('the edited fixture does not overlap itself', () => {
      renderModal();
      setStart(2);
      expect(expectSaved().startChannel).toBe(2);
    });

    it('changing only the universe runs the check', () => {
      renderModal({ neighbours: [makeNeighbour({ universe: 2, startChannel: 1 })] });
      setField('Universe', '2');
      expectBlocked(overlapMessage('1-8', 'U2:1-8'));
    });

    it("an unmatched mode uses the fixture's own channel count", () => {
      renderModal({ fixture: makeFixture({ modeName: 'Gone' }) });
      setStart(14);
      expectBlocked(overlapMessage('14-21'));
    });
  });

  describe('changing the mode or model', () => {
    it('switching to a longer mode checks the new footprint', () => {
      renderModal({ fixture: makeFixture({ startChannel: 10 }) });
      pickMode('mode-20');
      expectBlocked(overlapMessage('10-29'));
    });

    it('clearing the mode checks the largest mode footprint', () => {
      renderModal({ fixture: makeFixture({ startChannel: 10 }) });
      pickMode('');
      expectBlocked(overlapMessage('10-29'));
    });

    it('changing only the model runs the check', () => {
      renderModal({ neighbours: [makeNeighbour({ startChannel: 4 })] });
      pickOtherPar();
      expectBlocked(overlapMessage('1-4', 'U1:4-11'));
    });
  });

  describe('when the model list reloads after a pick', () => {
    it("the picked mode's new size is checked, not the size when it was picked", () => {
      const { reloadModels } = renderModal({ fixture: makeFixture({ startChannel: 10 }) });
      pickMode('mode-20');
      const models = makeModels();
      models[0].modes[1].channelCount = 11;
      reloadModels(models);
      expect(expectSaved().modeId).toBe('mode-20');
    });
  });

  describe('when the model list empties after a pick', () => {
    it("a picked mode falls back to the fixture's own channel count", () => {
      const { emptyModels } = renderModal({ fixture: makeFixture({ startChannel: 14 }) });
      pickMode('mode-20');
      emptyModels();
      expectBlocked(overlapMessage('14-21'));
    });

    it('a picked model falls back to one channel', () => {
      const { emptyModels } = renderModal({ fixture: makeFixture({ startChannel: 21 }) });
      pickOtherPar();
      emptyModels();
      expectBlocked(overlapMessage('21-21'));
    });

    // In the tests below, the fallback size fits but the picked size does not.
    it("a picked mode's own size is checked against the 512 limit", () => {
      const { emptyModels } = renderModal({ fixture: makeFixture({ startChannel: 500 }) });
      pickMode('mode-20');
      emptyModels();
      expectBlocked('Channels exceed DMX limit of 512. Your fixture would use channels 500-519.');
    });

    it("a picked mode's own size is checked for overlaps", () => {
      const { emptyModels } = renderModal({ fixture: makeFixture({ startChannel: 10 }) });
      pickMode('mode-20');
      emptyModels();
      expectBlocked(overlapMessage('10-29'));
    });

    it("a picked model's own size is checked for overlaps", () => {
      const { emptyModels } = renderModal({ fixture: makeFixture({ startChannel: 18 }) });
      pickOtherPar();
      emptyModels();
      expectBlocked(overlapMessage('18-21'));
    });

    it("a picked model's mode is checked at that mode's size", () => {
      const { emptyModels } = renderModal({
        fixture: makeFixture({ definitionId: 'def-2', modeName: '4-channel', channelCount: 4, startChannel: 10 }),
      });
      setField('Model', 'Multi');
      fireEvent.click(screen.getByRole('button', { name: 'Multi Mode Par' }));
      pickMode('mode-20');
      emptyModels();
      expectBlocked(overlapMessage('10-29'));
    });

    it('clearing the mode checks the longest mode seen', () => {
      const { emptyModels } = renderModal({ fixture: makeFixture({ startChannel: 10 }) });
      pickMode('');
      emptyModels();
      expectBlocked(overlapMessage('10-29'));
    });

    it('a pick whose own size fits is still saved', () => {
      const { emptyModels } = renderModal();
      pickMode('mode-20');
      emptyModels();
      expect(expectSaved().modeId).toBe('mode-20');
    });

    it('Auto finds room for the picked size', () => {
      const { emptyModels } = renderModal({
        neighbours: [makeNeighbour({ startChannel: 11 })],
      });
      pickMode('mode-20');
      emptyModels();
      fireEvent.click(screen.getByRole('button', { name: 'Auto' }));
      expect(screen.getByLabelText('Start Channel')).toHaveValue('19');
    });

    // In the tests below, the picked mode is smaller than the current one.
    const renderLongFixture = (overrides: Parameters<typeof renderModal>[0] = {}) =>
      renderModal({ fixture: makeFixture({ modeName: '20-channel', channelCount: 20, startChannel: 10 }), ...overrides });

    it('a smaller mode that fits before the next fixture is saved', () => {
      const { emptyModels } = renderLongFixture();
      pickMode('mode-8');
      emptyModels();
      expect(expectSaved().modeId).toBe('mode-8');
    });

    it('a smaller mode that fits under channel 512 is saved', () => {
      const { emptyModels } = renderLongFixture({
        fixture: makeFixture({ modeName: '20-channel', channelCount: 20, startChannel: 505 }),
      });
      pickMode('mode-8');
      emptyModels();
      expect(expectSaved().modeId).toBe('mode-8');
    });

    it('a smaller mode that still overlaps is blocked at its own size', () => {
      const { emptyModels } = renderLongFixture();
      setStart(14);
      pickMode('mode-8');
      emptyModels();
      expectBlocked(overlapMessage('14-21'));
    });

    it('Auto finds room for a smaller picked mode', () => {
      const { emptyModels } = renderLongFixture({ neighbours: [makeNeighbour({ startChannel: 11 })] });
      pickMode('mode-8');
      emptyModels();
      fireEvent.click(screen.getByRole('button', { name: 'Auto' }));
      expect(screen.getByLabelText('Start Channel')).toHaveValue('1');
    });
  });

  describe('rename-only saves', () => {
    it('a rename-only save works on a rig that already overlaps', () => {
      renderModal({ fixture: makeFixture({ startChannel: 16 }) });
      setField('Fixture Name', 'Par 1 renamed');
      expect(expectSaved().name).toBe('Par 1 renamed');
    });

    it('a rename-only save works for a fixture already past 512', () => {
      renderModal({ fixture: makeFixture({ startChannel: 510 }) });
      setField('Fixture Name', 'Par 1 renamed');
      expect(expectSaved().name).toBe('Par 1 renamed');
    });
  });

  describe('the 512 limit', () => {
    it('the 512 check uses the mode footprint: one channel too far is blocked', () => {
      renderModal();
      setStart(506);
      expectBlocked('Channels exceed DMX limit of 512. Your fixture would use channels 506-513.');
    });

    it('the 512 check uses the mode footprint: ending on 512 is saved', () => {
      renderModal();
      setStart(505);
      expect(expectSaved().startChannel).toBe(505);
    });
  });

  describe('Auto', () => {
    it('Auto is enabled for the current mode and picks a real gap', () => {
      renderModal({
        fixture: makeFixture({ startChannel: 30 }),
        neighbours: [
          makeNeighbour({ id: 'fx-3', startChannel: 1 }),
          makeNeighbour({ id: 'fx-4', startChannel: 13 }),
        ],
      });
      const auto = screen.getByRole('button', { name: 'Auto' });
      expect(auto).toBeEnabled();
      fireEvent.click(auto);
      expect(screen.getByLabelText('Start Channel')).toHaveValue('21');
    });

    it('Auto reports when no gap is long enough and keeps the start channel', () => {
      renderModal({ neighbours: [makeNeighbour({ startChannel: 5, channelCount: 504 })] });
      fireEvent.click(screen.getByRole('button', { name: 'Auto' }));
      expect(
        screen.getByText('No space available in universe 1 for fixture with 8 channels'),
      ).toBeInTheDocument();
      expect(screen.getByLabelText('Start Channel')).toHaveValue('1');
    });
  });
});
