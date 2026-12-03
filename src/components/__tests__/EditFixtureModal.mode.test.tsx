import { render, screen, fireEvent } from '@testing-library/react';
import EditFixtureModal from '../EditFixtureModal';
import { FixtureModelOption } from '@/hooks/useFixtureModels';
import { FixtureInstance, FixtureType } from '@/types';

// Everything the mocked hooks return keeps its identity between renders, as
// the real hooks do; the modal's effects depend on it.
const mockMutate = jest.fn();
const mockMutationResult = [mockMutate, { loading: false }];
const mockQueryResult = { data: { project: { fixtures: [] } }, loading: false };
const mockLazyQueryResult = [jest.fn(), { loading: false }];
const mockLoadModels = jest.fn();
const mockSourcePrecedence = { precedence: [], loading: false };
let mockModels: FixtureModelOption[] = [];

jest.mock('@apollo/client', () => ({
  ...jest.requireActual('@apollo/client'),
  useQuery: () => mockQueryResult,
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

const makeFixture = (overrides: Partial<FixtureInstance> = {}) =>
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
    project: { id: 'project-1' },
    channels: [],
    ...overrides,
  }) as unknown as FixtureInstance;

const onClose = jest.fn();
const onFixtureUpdated = jest.fn();

const modal = (fixture: FixtureInstance | null) => (
  <EditFixtureModal isOpen onClose={onClose} fixture={fixture} onFixtureUpdated={onFixtureUpdated} />
);

const renderModal = (fixture = makeFixture()) => {
  const { rerender } = render(modal(fixture));
  return {
    rerenderWith: (next: FixtureInstance | null) => rerender(modal(next)),
    // The model list reloads while the same fixture is being edited.
    reloadModels: (models: FixtureModelOption[]) => {
      mockModels = models;
      rerender(modal(fixture));
    },
  };
};

const modeSelect = () => screen.getByLabelText('Mode') as HTMLSelectElement;

const pickMode = (modeId: string) => fireEvent.change(modeSelect(), { target: { value: modeId } });

// Autocomplete only lists options containing the typed text, and typing alone
// selects nothing.
const pickModel = (search: string, option: string) => {
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: search } });
  fireEvent.click(screen.getByRole('button', { name: option }));
};

const rename = () =>
  fireEvent.change(screen.getByLabelText('Fixture Name'), { target: { value: 'Par 1 renamed' } });

const save = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Update Fixture' }));
  expect(mockMutate).toHaveBeenCalledTimes(1);
  return mockMutate.mock.calls[0][0].variables.input;
};

describe('EditFixtureModal mode', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockModels = makeModels();
  });

  describe('keeping the current mode', () => {
    it("shows the fixture's current mode in the select", () => {
      renderModal();
      expect(modeSelect()).toHaveValue('mode-8');
    });

    it('a rename-only save does not send modeId', () => {
      renderModal();
      rename();
      const input = save();
      expect(input).not.toHaveProperty('modeId');
      expect(input).toStrictEqual({
        name: 'Par 1 renamed',
        description: null,
        universe: 1,
        startChannel: 1,
      });
    });

    it('saving before the models load does not send modeId', () => {
      mockModels = [];
      renderModal();
      rename();
      expect(save()).not.toHaveProperty('modeId');
    });

    it('a mode missing from the library is kept on rename', () => {
      renderModal(makeFixture({ modeName: 'Gone' }));
      expect(modeSelect()).toHaveValue('');
      rename();
      expect(save()).not.toHaveProperty('modeId');
    });

    it('a fixture with no mode ("default") is kept on rename', () => {
      renderModal(makeFixture({ modeName: 'default', channelCount: 20 }));
      expect(modeSelect()).toHaveValue('');
      rename();
      expect(save()).not.toHaveProperty('modeId');
    });
  });

  // If the model was changed elsewhere, this page may not know yet. Sending the
  // old model would switch it back.
  describe('keeping the current model', () => {
    it('moving the fixture does not send the model or the mode', () => {
      renderModal();
      fireEvent.change(screen.getByLabelText('Start Channel'), { target: { value: '40' } });
      const input = save();
      expect(input.startChannel).toBe(40);
      expect(input).not.toHaveProperty('definitionId');
      expect(input).not.toHaveProperty('modeId');
    });

    it('saving before the models load does not send the model', () => {
      mockModels = [];
      renderModal();
      rename();
      expect(save()).not.toHaveProperty('definitionId');
    });

    it('picking another mode sends the model that mode belongs to', () => {
      renderModal();
      pickMode('mode-20');
      const input = save();
      expect(input.definitionId).toBe('def-1');
      expect(input.modeId).toBe('mode-20');
    });

    it('clearing the mode sends the model too', () => {
      renderModal();
      pickMode('');
      const input = save();
      expect(input.definitionId).toBe('def-1');
      expect(input.modeId).toBeNull();
    });
  });

  describe('changing the mode', () => {
    it('sends modeId when the user picks another mode', () => {
      renderModal();
      pickMode('mode-20');
      expect(save().modeId).toBe('mode-20');
    });

    it('picking another mode and then the original again does not send modeId', () => {
      renderModal();
      pickMode('mode-20');
      pickMode('mode-8');
      expect(save()).not.toHaveProperty('modeId');
    });

    it('picking "Select mode..." clears the mode explicitly', () => {
      renderModal();
      pickMode('');
      expect(modeSelect()).toHaveValue('');
      expect(save().modeId).toBeNull();
    });
  });

  describe('changing the model', () => {
    it('changing the model without a mode sends modeId null', () => {
      renderModal();
      pickModel('Other', 'Other Par');
      expect(modeSelect()).toHaveValue('');
      const input = save();
      expect(input.definitionId).toBe('def-2');
      expect(input.modeId).toBeNull();
    });

    it('changing the model and mode sends the new mode', () => {
      renderModal();
      pickModel('Other', 'Other Par');
      pickMode('other-4');
      const input = save();
      expect(input.definitionId).toBe('def-2');
      expect(input.modeId).toBe('other-4');
    });

    it('going back to the original model restores the current mode', () => {
      renderModal();
      pickModel('Other', 'Other Par');
      pickModel('Multi', 'Multi Mode Par');
      expect(modeSelect()).toHaveValue('mode-8');
      const input = save();
      expect(input).not.toHaveProperty('definitionId');
      expect(input).not.toHaveProperty('modeId');
    });

    it('changing the model drops an earlier mode pick', () => {
      renderModal();
      pickMode('mode-20');
      pickModel('Other', 'Other Par');
      expect(save().modeId).toBeNull();
    });
  });

  describe('model list reloads', () => {
    it("a model list refetch keeps the user's mode pick", () => {
      const { reloadModels } = renderModal();
      pickMode('mode-20');
      reloadModels(makeModels());
      expect(modeSelect()).toHaveValue('mode-20');
    });

    it("a model list refetch keeps the user's model pick and its modes", () => {
      const { reloadModels } = renderModal();
      pickModel('Other', 'Other Par');
      reloadModels(makeModels());
      expect(screen.getByRole('option', { name: '4-channel (4 channels)' })).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: '8-channel (8 channels)' })).not.toBeInTheDocument();
    });

    it('a model list that empties after re-picking the original mode sends nothing', () => {
      const { reloadModels } = renderModal();
      pickMode('mode-20');
      pickMode('mode-8');
      reloadModels([]);
      expect(save()).not.toHaveProperty('modeId');
    });

    it('a model list that empties after a real pick keeps the pick', () => {
      const { reloadModels } = renderModal();
      pickMode('mode-20');
      reloadModels([]);
      expect(save().modeId).toBe('mode-20');
    });
  });

  describe('switching fixtures', () => {
    it('switching straight to another fixture drops the pick', () => {
      const { rerenderWith } = renderModal();
      pickMode('mode-20');
      rerenderWith(makeFixture({ id: 'fx-9', name: 'Par 9' }));
      expect(modeSelect()).toHaveValue('mode-8');
      expect(save()).not.toHaveProperty('modeId');
    });

    it('reopening after Cancel shows the saved mode again', () => {
      const fixture = makeFixture();
      const { rerenderWith } = renderModal(fixture);
      pickMode('mode-20');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(onClose).toHaveBeenCalledTimes(1);
      rerenderWith(null);
      rerenderWith(fixture);
      expect(modeSelect()).toHaveValue('mode-8');
    });
  });
});
