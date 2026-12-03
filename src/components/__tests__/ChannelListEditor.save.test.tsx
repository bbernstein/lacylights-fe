import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApolloProvider } from '@apollo/client';
import ChannelListEditor from '../ChannelListEditor';
import LookEditorLayout, { SharedEditorState } from '../LookEditorLayout';
import { GET_LOOK } from '@/graphql/looks';
import {
  createFakeLookServer,
  FakeLookServer,
  GO_FOREIGN_KEY_ERROR,
} from '@/test-utils/fakeLookServer';

const STALE_ERROR =
  'Some fixtures in this look were deleted elsewhere; they were removed — save again';
const STALE_NOTICE = 'Some fixtures in this look were deleted elsewhere; they were removed.';

const MESSAGE = 'channel-list-save-message';

jest.mock('@/hooks/useCurrentActiveLook', () => ({
  useCurrentActiveLook: () => ({ currentActiveLook: null }),
}));

jest.mock('../LayoutCanvas', () => {
  return function MockLayoutCanvas() {
    return <div data-testid="layout-canvas" />;
  };
});

jest.mock('@/hooks/useMediaQuery', () => ({
  useIsMobile: jest.fn(() => false),
}));

jest.mock('@/contexts/StreamDockContext', () => {
  const streamDock = {
    connectionState: 'disconnected',
    registerCuePlayerHandlers: jest.fn(),
    registerLookEditorHandlers: jest.fn(),
    registerColorPickerHandlers: jest.fn(),
    publishCueListState: jest.fn(),
    publishLookEditorState: jest.fn(),
    publishColorPickerState: jest.fn(),
  };
  return { useStreamDock: () => streamDock };
});

type SentValues = Array<{ fixtureId: string; channels: Array<{ offset: number; value: number }> }>;

describe('ChannelListEditor save', () => {
  let server: FakeLookServer;
  let user: ReturnType<typeof userEvent.setup>;
  let consoleError: jest.SpyInstance;
  const onClose = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    server = createFakeLookServer();
    user = userEvent.setup();
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    server.client.stop();
    jest.restoreAllMocks();
  });

  const nameInput = () => screen.getByLabelText('Look Name *');
  const descriptionInput = () => screen.getByLabelText('Description');
  const saveButton = () => screen.getByRole('button', { name: 'Save Changes' });
  const parentSaveButton = () => screen.getByTestId('look-editor-bottom-actions-save-button');

  const renderLayout = async () => {
    const tree = (mode: 'channels' | 'layout') => (
      <ApolloProvider client={server.client}>
        <LookEditorLayout
          lookId="look-1"
          mode={mode}
          onClose={onClose}
          onToggleMode={jest.fn()}
        />
      </ApolloProvider>
    );
    const view = render(tree('channels'));
    await waitFor(() => expect(nameInput()).toHaveValue('Test Look'));
    await settle();
    return {
      /** As the browser's Back and Forward do, which ask nothing. */
      setMode: async (mode: 'channels' | 'layout') => {
        view.rerender(tree(mode));
        await settle();
      },
    };
  };

  const renderAlone = async (
    props: Partial<React.ComponentProps<typeof ChannelListEditor>> = {}
  ) => {
    const tree = (lookId: string) => (
      <ApolloProvider client={server.client}>
        <ChannelListEditor lookId={lookId} {...props} />
      </ApolloProvider>
    );
    const view = render(tree('look-1'));
    await waitFor(() => expect(nameInput()).toHaveValue('Test Look'));
    await settle();
    return { openLook: (lookId: string) => view.rerender(tree(lookId)) };
  };

  /** Let pending replies and Apollo's delayed cache updates arrive. */
  const settle = async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
  };

  const type = async (input: HTMLElement, text: string) => {
    await user.clear(input);
    await user.type(input, text);
  };
  const rename = () => type(nameInput(), 'New name');

  /** The fixtures in the list, from top to bottom. */
  const rows = () =>
    screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => /^Fixture (f\d)/.exec(heading.textContent ?? '')?.[1])
      .filter((id) => id !== undefined);

  /** f1 is always the first row, and the only one these tests expand. */
  const expandF1 = () => user.click(screen.getAllByTitle('Expand channel sliders')[0]);
  const f1Input = (channel: number) => screen.getAllByRole('spinbutton')[channel];
  const f1Toggle = (channel: number) => screen.getAllByRole('checkbox')[channel];
  const setF1 = (channel: number, value: number) =>
    fireEvent.change(f1Input(channel), { target: { value: String(value) } });

  const openAddFixtures = () => user.click(screen.getByRole('button', { name: 'Add Fixtures' }));
  const addF3 = async () => {
    await openAddFixtures();
    await user.click(screen.getByRole('checkbox', { name: /Fixture f3/ }));
    await user.click(screen.getByRole('button', { name: 'Add (1)' }));
    expect(rows()).toEqual(['f1', 'f2', 'f3']);
  };

  const save = async () => {
    const before = server.updateCalls.length;
    await user.click(saveButton());
    await waitFor(() => expect(server.updateCalls).toHaveLength(before + 1));
    await settle();
  };
  const saveInParent = async () => {
    const before = server.updateCalls.length;
    await user.click(parentSaveButton());
    await waitFor(() => expect(server.updateCalls).toHaveLength(before + 1));
    await settle();
  };

  const sentIds = (call: number) =>
    (server.updateCalls[call].input.fixtureValues as SentValues).map((value) => value.fixtureId);
  const sentChannels = (call: number, fixtureId: string) =>
    (server.updateCalls[call].input.fixtureValues as SentValues).find(
      (value) => value.fixtureId === fixtureId
    )?.channels;

  const expectMessage = (text: string, role: 'alert' | 'status' = 'alert') => {
    expect(screen.getByTestId(MESSAGE).textContent).toBe(text);
    expect(screen.getByTestId(MESSAGE)).toHaveAttribute('role', role);
  };
  const expectNoMessage = () => expect(screen.queryByTestId(MESSAGE)).not.toBeInTheDocument();

  const expectClean = () => expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();

  /** Back must not ask about unsaved changes. */
  const expectBackCloses = async () => {
    await user.click(screen.getByTitle('Back to Looks'));
    expect(screen.queryByTestId('unsaved-changes-modal')).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);
  };

  describe('pre-filter', () => {
    it('does not send a fixture that was deleted before the save, and says so (C1)', async () => {
      await renderLayout();
      server.deleteFixture('f2');
      await rename();

      await save();

      expect(server.updateCalls).toHaveLength(1);
      expect(server.updateCalls[0].input.name).toBe('New name');
      expect(sentIds(0)).toEqual(['f1']);
      expect(server.counts.fixtureIds).toBe(1);
      expectMessage(STALE_NOTICE, 'status');
      expect(rows()).toEqual(['f1']);
      await expectBackCloses();
    });

    it('asks for the fixture IDs once and shows nothing in a normal save', async () => {
      await renderLayout();
      await rename();

      await save();

      expect(sentIds(0)).toEqual(['f1', 'f2']);
      expect(server.counts.fixtureIds).toBe(1);
      expectNoMessage();
    });

    it('sends everything when the fixture IDs are not available (C9)', async () => {
      await renderLayout();
      server.failFixtureIdQuery = true;
      await rename();

      await save();

      expect(sentIds(0)).toEqual(['f1', 'f2']);
      expect(nameInput()).toHaveValue('New name');
      expectNoMessage();
    });

    it('keeps a pending add when a fixture was added elsewhere (C11)', async () => {
      await renderLayout();
      await addF3();
      server.addFixture('f4');

      await save();

      expect(sentIds(0)).toEqual(['f1', 'f2', 'f3']);
      expect(rows()).toEqual(['f1', 'f2', 'f3']);
      expectNoMessage();
    });
  });

  describe('recovery after the server rejects the save', () => {
    const failSaveBecauseF2WasDeleted = async () => {
      server.deleteFixturesOnNextUpdate(['f2']);
      await save();
      expectMessage(STALE_ERROR);
    };

    it('shows the error, refetches, does not retry, and can be saved again (C2)', async () => {
      await renderLayout();
      await rename();
      const getLookBefore = server.counts.getLook;

      await failSaveBecauseF2WasDeleted();

      expect(server.counts.getLook).toBeGreaterThan(getLookBefore);
      expect(server.updateCalls).toHaveLength(1);
      expect(sentIds(0)).toEqual(['f1', 'f2']);
      expect(rows()).toEqual(['f1']);
      // The old banner is for sort and reorder errors only
      expect(screen.queryByText('Error updating look')).not.toBeInTheDocument();

      await save();

      expect(server.updateCalls).toHaveLength(2);
      expect(sentIds(1)).toEqual(['f1']);
      expect(server.updateCalls[1].input.name).toBe('New name');
      expectNoMessage();
    });

    it('keeps the other unsaved edits (C3)', async () => {
      await renderLayout();
      await rename();
      await type(descriptionInput(), 'New description');
      await expandF1();
      setF1(0, 99);
      await user.click(f1Toggle(1));

      await failSaveBecauseF2WasDeleted();

      expect(nameInput()).toHaveValue('New name');
      expect(descriptionInput()).toHaveValue('New description');
      expect(f1Input(0)).toHaveValue(99);
      expect(f1Toggle(0)).toBeChecked();
      expect(f1Toggle(1)).not.toBeChecked();

      await save();

      expect(server.updateCalls[1].input).toEqual({
        name: 'New name',
        description: 'New description',
        fixtureValues: [{ fixtureId: 'f1', channels: [{ offset: 0, value: 99 }] }],
      });
    });

    it('drops a pending add whose fixture was deleted (C4)', async () => {
      await renderLayout();
      await addF3();
      server.deleteFixturesOnNextUpdate(['f3']);

      await save();

      expectMessage(STALE_ERROR);
      expect(sentIds(0)).toEqual(['f1', 'f2', 'f3']);
      expect(rows()).toEqual(['f1', 'f2']);
      await openAddFixtures();
      expect(screen.queryByText('Fixture f3')).not.toBeInTheDocument();
      expect(screen.queryByText('(1 selected)')).not.toBeInTheDocument();

      await save();

      expect(sentIds(1)).toEqual(['f1', 'f2']);
      expectNoMessage();
    });

    it('keeps a pending add when another fixture was deleted (C4)', async () => {
      await renderLayout();
      await addF3();

      await failSaveBecauseF2WasDeleted();

      expect(rows()).toEqual(['f1', 'f3']);
      await save();
      expect(sentIds(1)).toEqual(['f1', 'f3']);
    });

    it('is clean after the next save (C7)', async () => {
      await renderLayout();
      await expandF1();
      setF1(0, 99);
      await failSaveBecauseF2WasDeleted();
      // Slow enough that a reset without the new look would show
      server.getLookDelayMs = 20;

      await save();

      expect(f1Input(0)).toHaveValue(99);
      expect(f1Input(1)).toHaveValue(20);
      expectClean();
      await expectBackCloses();
    });

    it('can be saved with the save button of the parent (C10)', async () => {
      await renderLayout();
      server.failFixtureIdQuery = true;
      await failSaveBecauseF2WasDeleted();

      await saveInParent();

      expect(server.updateCalls).toHaveLength(2);
      expect(sentIds(1)).toEqual(['f1']);
      expectNoMessage();
      expect(parentSaveButton()).toHaveTextContent('Saved');
      expectClean();
      await expectBackCloses();
    });

    it('can follow a recovery in the parent (C13)', async () => {
      await renderLayout();
      await expandF1();
      setF1(0, 99);
      server.deleteFixturesOnNextUpdate(['f2']);
      await saveInParent();
      expectMessage(STALE_ERROR);
      server.getLookDelayMs = 20;

      await save();

      expect(sentIds(1)).toEqual(['f1']);
      expectNoMessage();
      expect(f1Input(0)).toHaveValue(99);
      expectClean();
      await expectBackCloses();
    });

    it('keeps everything when the look cannot be refetched, also in the next recovery (C12)', async () => {
      await renderLayout();
      await addF3();
      await rename();
      server.failFixtureIdQuery = true;
      server.failNextGetLook = true;
      server.deleteFixturesOnNextUpdate(['f2']);

      await save();

      expectMessage(GO_FOREIGN_KEY_ERROR);
      expect(rows()).toEqual(['f1', 'f2', 'f3']);
      expect(nameInput()).toHaveValue('New name');

      await save();

      expect(sentIds(1)).toEqual(['f1', 'f2', 'f3']);
      expectMessage(STALE_ERROR);
      expect(nameInput()).toHaveValue('New name');
      expect(rows()).toEqual(['f1', 'f3']);

      await save();

      expect(sentIds(2)).toEqual(['f1', 'f3']);
      expect(server.updateCalls[2].input.name).toBe('New name');
      expectNoMessage();
    });
  });

  describe.each([
    ['in the layout', () => renderLayout(), () => expectClean()],
    // Without shared state a saved value counts as unsaved until a reload
    ['without shared state', () => renderAlone(), () => {}],
  ])('review fixes (%s)', (_label, renderEditor, expectCleanInLayout) => {
    const failSave = async () => {
      await save();
      expectMessage(STALE_ERROR);
    };

    it('ignores a deleted fixture in an old look that arrives late (C14)', async () => {
      await renderEditor();
      const oldLook = server.client.readQuery({ query: GET_LOOK, variables: { id: 'look-1' } });
      server.deleteFixturesOnNextUpdate(['f2']);
      await failSave();
      server.client.writeQuery({ query: GET_LOOK, variables: { id: 'look-1' }, data: oldLook });
      await settle();
      expect(rows()).toEqual(['f1']);
      server.failFixtureIdQuery = true;

      await save();

      expect(sentIds(1)).toEqual(['f1']);
      expectNoMessage();
      expectClean();
    });

    it('shows a deleted fixture again after it came back and was saved (C14)', async () => {
      await renderEditor();
      server.deleteFixturesOnNextUpdate(['f2']);
      await failSave();
      server.addFixture('f2');
      await save();
      await openAddFixtures();
      await user.click(screen.getByRole('checkbox', { name: /Fixture f2/ }));
      await user.click(screen.getByRole('button', { name: 'Add (1)' }));

      await save();

      expect(sentIds(2)).toEqual(['f1', 'f2']);
      expect(rows()).toEqual(['f1', 'f2']);
    });

    it('does not take out a fixture whose deletion was undone (C20)', async () => {
      await renderEditor();
      server.deleteFixturesOnNextUpdate(['f2']);
      await failSave();
      server.restoreToLook('f2');
      await server.client.query({
        query: GET_LOOK,
        variables: { id: 'look-1' },
        fetchPolicy: 'network-only',
      });
      await settle();

      await save();

      expect(sentIds(1)).toEqual(['f1', 'f2']);
      expect(sentChannels(1, 'f2')).toEqual([{ offset: 0, value: 33 }]);
      expect(rows()).toEqual(['f1', 'f2']);
      expectNoMessage();
      expectCleanInLayout();
    });

    it.each([
      ['known', false],
      ['not available', true],
    ])(
      'keeps edits of a fixture that was only taken out of the look, IDs %s (C16)',
      async (_ids, failFixtureIdQuery) => {
        await renderEditor();
        await expandF1();
        setF1(0, 99);
        await user.click(f1Toggle(1));
        server.removeFromLook('f1');
        server.deleteFixturesOnNextUpdate(['f2']);
        server.failFixtureIdQuery = failFixtureIdQuery;

        await failSave();

        expect(rows()).toEqual(['f1']);
        expect(f1Input(0)).toHaveValue(99);
        expect(f1Toggle(1)).not.toBeChecked();

        await save();

        expect(server.updateCalls[1].input.fixtureValues).toEqual([
          { fixtureId: 'f1', channels: [{ offset: 0, value: 99 }] },
        ]);
        expectNoMessage();
        expect(f1Input(0)).toHaveValue(99);
        expectCleanInLayout();
      }
    );

    it('cannot bring back the deleted fixture with undo (C18)', async () => {
      await renderEditor();
      await user.click(screen.getAllByTitle('Expand channel sliders')[1]);
      fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '88' } });
      server.deleteFixturesOnNextUpdate(['f2']);
      await failSave();

      expect(screen.getByTitle('Undo (Cmd+Z)')).toBeDisabled();
      await save();
      expect(screen.getByTitle('Undo (Cmd+Z)')).toBeDisabled();
      expectClean();
    });

    it('sends edits made during the fixture ID query (C19)', async () => {
      await renderEditor();
      await expandF1();
      server.fixtureIdsDelayMs = 20;
      fireEvent.click(saveButton());
      setF1(0, 77);
      await waitFor(() => expect(server.updateCalls).toHaveLength(1));
      await settle();

      expect(sentChannels(0, 'f1')).toEqual([
        { offset: 0, value: 77 },
        { offset: 1, value: 20 },
      ]);
    });
  });

  /** The look as the server has it now, as after a change elsewhere. */
  const reloadLook = async () => {
    await act(async () => {
      await server.client.query({
        query: GET_LOOK,
        variables: { id: 'look-1' },
        fetchPolicy: 'network-only',
      });
    });
    await settle();
  };

  describe('a pending add that was deleted before the save (A)', () => {
    it('is left out, says so, and leaves the editor clean', async () => {
      await renderLayout();
      await addF3();
      server.deleteFixture('f3');

      await save();

      expect(sentIds(0)).toEqual(['f1', 'f2']);
      expectMessage(STALE_NOTICE, 'status');
      expectClean();
      await expectBackCloses();
    });

    it('is forgotten in the parent too when the save is rejected', async () => {
      await renderLayout();
      await addF3();
      server.deleteFixture('f3');
      server.deleteFixturesOnNextUpdate(['f2']);
      await save();
      expectMessage(STALE_ERROR);
      server.failFixtureIdQuery = true;

      await saveInParent();

      expect(sentIds(1)).toEqual(['f1']);
      expectNoMessage();
    });

    it('shows no notice when the fixture IDs are not available', async () => {
      await renderLayout();
      await addF3();
      server.failFixtureIdQuery = true;

      await save();

      expect(sentIds(0)).toEqual(['f1', 'f2', 'f3']);
      expectNoMessage();
    });
  });

  describe('edits that a recovery kept (B)', () => {
    /** f1 has edits and leaves the look, and a save fails because of f2. */
    const keepF1 = async (saveOnce = saveInParent) => {
      await expandF1();
      setF1(0, 99);
      server.removeFromLook('f1');
      server.deleteFixturesOnNextUpdate(['f2']);
      await saveOnce();
      expect(rows()).toEqual(['f1']);
      expect(f1Input(0)).toHaveValue(99);
    };
    const F1_VALUES = [
      { offset: 0, value: 99 },
      { offset: 1, value: 20 },
    ];
    const expectF1Saved = async () => {
      await save();
      expect(sentIds(1)).toEqual(['f1']);
      expect(sentChannels(1, 'f1')).toEqual(F1_VALUES);
      expectNoMessage();
      expect(rows()).toEqual(['f1']);
      expectClean();
    };

    it.each([
      ['known', false],
      ['not available', true],
    ])('are saved after a recovery in the parent, IDs %s', async (_ids, failFixtureIdQuery) => {
      await renderLayout();
      server.failFixtureIdQuery = failFixtureIdQuery;
      await keepF1();
      expectMessage(STALE_ERROR);

      await expectF1Saved();
    });

    it('are saved when the recovery ran while the layout was open', async () => {
      const { setMode } = await renderLayout();
      await expandF1();
      setF1(0, 99);
      await setMode('layout');
      server.removeFromLook('f1');
      server.deleteFixturesOnNextUpdate(['f2']);
      await saveInParent();
      await setMode('channels');
      expect(rows()).toEqual(['f1']);

      await expectF1Saved();
    });

    it('are saved after a recovery in the channel list that was closed and opened', async () => {
      const { setMode } = await renderLayout();
      await keepF1(save);
      await setMode('layout');
      await setMode('channels');
      expect(rows()).toEqual(['f1']);

      await expectF1Saved();
    });

    it('include a pending add that the channel list no longer knows', async () => {
      const { setMode } = await renderLayout();
      await addF3();
      await setMode('layout');
      server.deleteFixturesOnNextUpdate(['f2']);
      await saveInParent();
      await setMode('channels');

      await save();

      expect(sentIds(1)).toEqual(['f1', 'f3']);
      expectClean();
    });

    it('include a fixture that had left the look before the first save', async () => {
      await renderLayout();
      await expandF1();
      setF1(0, 99);
      server.removeFromLook('f1');
      await reloadLook();
      server.deleteFixturesOnNextUpdate(['f2']);
      await saveInParent();
      expect(rows()).toEqual(['f1']);

      await expectF1Saved();
    });

    it('are sent once when the fixture is still in the look', async () => {
      await renderLayout();
      await expandF1();
      setF1(0, 99);
      server.deleteFixturesOnNextUpdate(['f2']);
      await saveInParent();
      expect(rows()).toEqual(['f1']);
      await openAddFixtures();
      // Not a pending add
      expect(screen.queryByText('(1 selected)')).not.toBeInTheDocument();

      await expectF1Saved();
    });

    it('are sent once when the fixture comes back into the look', async () => {
      await renderLayout();
      await keepF1();
      server.restoreToLook('f1');
      await reloadLook();
      expect(rows()).toEqual(['f1']);

      await expectF1Saved();
    });

    it('are left out, with a notice, when the fixture is deleted before the next save', async () => {
      await renderLayout();
      await keepF1();
      server.deleteFixture('f1');

      await save();

      expect(sentIds(1)).toEqual([]);
      expectMessage(STALE_NOTICE, 'status');
      expectClean();
    });

    it('are not in the way of Cancel in the add panel', async () => {
      await renderLayout();
      await keepF1();
      await openAddFixtures();
      expect(screen.getByText('(1 selected)')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(rows()).toEqual(['f1']);

      await expectF1Saved();
    });

    const f1Checkbox = () => screen.getByRole('checkbox', { name: /Fixture f1/ });
    const uncheckF1 = async () => {
      await openAddFixtures();
      expect(f1Checkbox()).toBeChecked();
      await user.click(f1Checkbox());
    };

    describe.each([
      ['unchecked', uncheckF1],
      [
        'unchecked with Select All',
        async () => {
          await openAddFixtures();
          const selectAll = screen.getByRole('checkbox', { name: 'Select All' });
          await user.click(selectAll);
          await user.click(selectAll);
        },
      ],
      ['removed from the list', () => user.click(screen.getByTitle('Remove from look'))],
    ])('of a fixture that the user then %s', (_label, deselect) => {
      it.each([
        ['Save Changes', save],
        ['the save button of the parent', saveInParent],
      ])('stay out, also in a save with %s', async (_button, saveAgain) => {
        const { setMode } = await renderLayout();
        await keepF1();
        await deselect();
        expect(rows()).toEqual([]);

        await rename();
        expect(rows()).toEqual([]);
        await reloadLook();
        expect(rows()).toEqual([]);
        await setMode('layout');
        await setMode('channels');
        expect(rows()).toEqual([]);

        await saveAgain();
        expect(sentIds(1)).toEqual([]);
        await save();
        expect(sentIds(2)).toEqual([]);
        expect(rows()).toEqual([]);
      });

      it('stay out of a save that is rejected again', async () => {
        await renderLayout();
        await keepF1();
        await deselect();
        server.nextUpdateError = GO_FOREIGN_KEY_ERROR;
        await saveInParent();

        expect(sentIds(1)).toEqual([]);
        expect(rows()).toEqual([]);
        await save();
        expect(sentIds(2)).toEqual([]);
      });

      it('come back with undo, and go away again with redo', async () => {
        await renderLayout();
        await keepF1();
        await deselect();

        await user.click(screen.getByTitle('Undo (Cmd+Z)'));
        expect(rows()).toContain('f1');
        await user.click(screen.getByTitle('Redo (Cmd+Shift+Z)'));
        await settle();
        expect(rows()).not.toContain('f1');
        await user.click(screen.getByTitle('Undo (Cmd+Z)'));

        await save();

        expect(sentChannels(1, 'f1')).toEqual(F1_VALUES);
      });
    });

    it('do not bring back a pending add that the user had unchecked before', async () => {
      await renderLayout();
      await expandF1();
      setF1(0, 99);
      await addF3();
      await openAddFixtures();
      await user.click(screen.getByRole('checkbox', { name: /Fixture f3/ }));
      expect(rows()).toEqual(['f1', 'f2']);
      server.deleteFixturesOnNextUpdate(['f2']);

      await saveInParent();

      expect(sentIds(0)).toEqual(['f1', 'f2']);
      expect(rows()).toEqual(['f1']);
    });

    it('end with one click on Select All when all available fixtures are checked', async () => {
      await renderLayout();
      server.deleteFixture('f3');
      await keepF1();
      await openAddFixtures();
      const selectAll = screen.getByRole('checkbox', { name: 'Select All' });
      expect(selectAll).toBeChecked();

      await user.click(selectAll);

      expect(rows()).toEqual([]);
      await save();
      expect(sentIds(1)).toEqual([]);
    });

    it('do not bring back a fixture that was checked but never added, then unchecked', async () => {
      await renderLayout();
      await openAddFixtures();
      await user.click(screen.getByRole('checkbox', { name: /Fixture f3/ }));
      server.deleteFixturesOnNextUpdate(['f2']);
      await save();
      expect(sentIds(0)).toEqual(['f1', 'f2', 'f3']);
      expect(rows()).toEqual(['f1', 'f3']);

      await user.click(screen.getByRole('checkbox', { name: /Fixture f3/ }));

      expect(rows()).toEqual(['f1']);
      await save();
      expect(sentIds(1)).toEqual(['f1']);
    });

    it('stay in the parent when a range that includes an unchecked fixture is unchecked', async () => {
      await renderLayout();
      await user.click(screen.getAllByTitle('Expand channel sliders')[1]);
      fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '88' } });
      server.removeFromLook('f1');
      server.removeFromLook('f2');
      await reloadLook();
      await openAddFixtures();
      await user.click(screen.getByRole('checkbox', { name: /Fixture f3/ }));
      await user.click(screen.getByRole('checkbox', { name: /Fixture f1/ }));
      expect(screen.getByRole('checkbox', { name: /Fixture f2/ })).not.toBeChecked();

      await user.keyboard('{Shift>}');
      await user.click(screen.getByRole('checkbox', { name: /Fixture f3/ }));
      await user.keyboard('{/Shift}');
      expect(rows()).toEqual([]);

      await saveInParent();
      expect(sentIds(0)).toEqual(['f2']);
      expect(sentChannels(0, 'f2')?.[0]).toEqual({ offset: 0, value: 88 });
    });

    it('do not bring back a pending add that was undone', async () => {
      await renderLayout();
      await addF3();
      server.deleteFixturesOnNextUpdate(['f2']);
      await saveInParent();
      expect(rows()).toEqual(['f1', 'f3']);

      await user.click(screen.getByTitle('Undo (Cmd+Z)'));
      expect(rows()).toEqual(['f1']);
      await save();

      expect(sentIds(1)).toEqual(['f1']);
    });
  });

  describe('name and description typed during the fixture ID query (C)', () => {
    const typeDuringIdQuery = async (name: string, description: string) => {
      await renderLayout();
      await rename();
      server.fixtureIdsDelayMs = 20;
      fireEvent.click(saveButton());
      fireEvent.change(nameInput(), { target: { value: name } });
      fireEvent.change(descriptionInput(), { target: { value: description } });
      await waitFor(() => expect(server.updateCalls).toHaveLength(1));
      await settle();
    };

    it('are part of the save', async () => {
      await typeDuringIdQuery('Newer name', 'Newer description');

      expect(server.updateCalls[0].input.name).toBe('Newer name');
      expect(server.updateCalls[0].input.description).toBe('Newer description');
      expect(nameInput()).toHaveValue('Newer name');
      expect(descriptionInput()).toHaveValue('Newer description');
    });

    it('never send an empty name: the last valid one is used', async () => {
      await typeDuringIdQuery('  ', 'Newer description');

      expect(server.updateCalls[0].input.name).toBe('New name');
      expect(server.updateCalls[0].input.description).toBe('Newer description');
    });
  });

  describe('a fixture left out before the save that was then rejected (C15)', () => {
    it('is removed in the parent too', async () => {
      await renderLayout();
      await addF3();
      server.deleteFixture('f2');
      server.deleteFixturesOnNextUpdate(['f1']);
      await save();
      expectMessage(STALE_ERROR);
      expect(sentIds(0)).toEqual(['f1', 'f3']);
      server.failFixtureIdQuery = true;

      await saveInParent();

      expect(sentIds(1)).toEqual(['f3']);
      expectNoMessage();
    });

    it('is removed without shared state', async () => {
      await renderAlone();
      await user.click(screen.getAllByTitle('Expand channel sliders')[1]);
      fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '88' } });
      server.deleteFixture('f2');
      server.deleteFixturesOnNextUpdate(['f1']);

      await save();

      expectMessage(STALE_ERROR);
      expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    });
  });

  it('tells the parent which fixtures a save left out (C17)', async () => {
    const onRecoveredSave = jest.fn().mockResolvedValue(undefined);
    await renderAlone({
      sharedState: {
        channelValues: new Map(),
        activeChannels: new Map(),
        removedFixtureIds: new Set(),
        deletedFixtureIds: new Set(),
        saveMessage: null,
        onSaveMessageChange: jest.fn(),
        isRecoveryPending: () => false,
        onRecoveredSave,
      } as unknown as SharedEditorState,
    });
    server.deleteFixture('f2');

    await save();

    expect(onRecoveredSave).toHaveBeenCalledWith(['f2']);
  });

  describe('message', () => {
    it('shows any other error next to Save and changes nothing (C5)', async () => {
      await renderLayout();
      await rename();
      server.nextUpdateError = 'look not found: look-1';
      const getLookBefore = server.counts.getLook;

      await save();

      expectMessage('look not found: look-1');
      expect(screen.queryByText('Error updating look')).not.toBeInTheDocument();
      expect(server.counts.getLook).toBe(getLookBefore);
      expect(server.counts.fixtureIds).toBe(1);
      expect(rows()).toEqual(['f1', 'f2']);
      expect(nameInput()).toHaveValue('New name');
    });

    it('is cleared by the next save', async () => {
      await renderLayout();
      server.nextUpdateError = 'look not found: look-1';
      await save();
      expectMessage('look not found: look-1');

      await save();

      expectNoMessage();
    });

    it('can be dismissed', async () => {
      await renderLayout();
      server.nextUpdateError = 'look not found: look-1';
      await save();

      // The layout's hidden mobile bar has the same button
      await user.click(screen.getAllByRole('button', { name: 'Dismiss save message' })[0]);

      expectNoMessage();
    });

    it('is scrolled into view', async () => {
      const scrollIntoView = jest.fn();
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = scrollIntoView;
      try {
        await renderLayout();
        await save();
        expect(scrollIntoView).not.toHaveBeenCalled();

        server.nextUpdateError = 'look not found: look-1';
        await save();

        expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
        expect(scrollIntoView.mock.contexts[0]).toContainElement(screen.getByTestId(MESSAGE));
      } finally {
        Element.prototype.scrollIntoView = original;
      }
    });
  });

  describe('double save (C6)', () => {
    it('sends one save for two clicks, and is busy during the ID query', async () => {
      await renderLayout();
      const button = saveButton();

      fireEvent.click(button);
      fireEvent.click(button);

      expect(server.counts.fixtureIds).toBe(0);
      expect(button).toBeDisabled();
      expect(button).toHaveTextContent('Saving...');
      await settle();
      expect(server.updateCalls).toHaveLength(1);
      expect(button).toBeEnabled();
      expect(button).toHaveTextContent('Save Changes');
    });

    it('sends one save for two submits that skip the button', async () => {
      await renderLayout();
      const form = saveButton().closest('form')!;

      act(() => {
        form.requestSubmit();
        form.requestSubmit();
      });
      await settle();

      expect(server.updateCalls).toHaveLength(1);
    });

    it('can save again after a failed save', async () => {
      await renderLayout();
      server.nextUpdateError = 'look not found: look-1';
      await save();
      await save();

      expect(server.updateCalls).toHaveLength(2);
    });
  });

  describe('without shared state (C8)', () => {
    it('cannot undo an edit of a fixture that a save left out (C18)', async () => {
      await renderAlone();
      await user.click(screen.getAllByTitle('Expand channel sliders')[1]);
      fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '88' } });
      expect(screen.getByTitle('Undo (Cmd+Z)')).toBeEnabled();
      server.deleteFixture('f2');

      await save();

      expectMessage(STALE_NOTICE, 'status');
      expect(screen.getByTitle('Undo (Cmd+Z)')).toBeDisabled();
    });

    it('does not save values of another look that was opened meanwhile (C19)', async () => {
      const { openLook } = await renderAlone();
      await expandF1();
      setF1(0, 99);
      const { look } = server.client.readQuery<{ look: object }>({
        query: GET_LOOK,
        variables: { id: 'look-1' },
      })!;
      server.client.writeQuery({
        query: GET_LOOK,
        variables: { id: 'look-2' },
        data: { look: { ...look, id: 'look-2', fixtureValues: [] } },
      });
      server.fixtureIdsDelayMs = 20;
      server.getLookDelayMs = 100;
      fireEvent.click(saveButton());

      openLook('look-2');
      await waitFor(() => expect(server.updateCalls).toHaveLength(1));
      await settle();

      expect(server.updateCalls[0].id).toBe('look-1');
      expect(sentIds(0)).toEqual(['f1', 'f2']);
      expect(sentChannels(0, 'f1')).toContainEqual({ offset: 0, value: 99 });
    });

    it('does not send a deleted fixture, and says so', async () => {
      await renderAlone();
      server.deleteFixture('f2');
      await rename();

      await save();

      expect(sentIds(0)).toEqual(['f1']);
      expectMessage(STALE_NOTICE, 'status');
      expect(rows()).toEqual(['f1']);
    });

    it('recovers, keeps the other edits, and saves again', async () => {
      await renderAlone();
      await rename();
      await expandF1();
      setF1(0, 99);
      await user.click(f1Toggle(1));
      // Not in the look, and not deleted
      await addF3();
      server.failFixtureIdQuery = true;
      server.deleteFixturesOnNextUpdate(['f2']);

      await save();

      expectMessage(STALE_ERROR);
      expect(rows()).toEqual(['f1', 'f3']);
      expect(nameInput()).toHaveValue('New name');
      expect(f1Input(0)).toHaveValue(99);

      await save();

      expect(sentIds(1)).toEqual(['f1', 'f3']);
      expect(sentChannels(1, 'f1')).toEqual([{ offset: 0, value: 99 }]);
      expectNoMessage();
    });

    it('is not left dirty by an edit to the deleted fixture', async () => {
      await renderAlone();
      await user.click(screen.getAllByTitle('Expand channel sliders')[1]);
      fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '99' } });
      expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
      server.deleteFixturesOnNextUpdate(['f2']);

      await save();

      expectMessage(STALE_ERROR);
      expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    });

    it('forgets the channel on/off changes of the deleted fixture', async () => {
      await renderAlone();
      await user.click(screen.getAllByTitle('Expand channel sliders')[1]);
      await user.click(screen.getAllByRole('checkbox')[1]);
      server.deleteFixturesOnNextUpdate(['f2']);
      await save();
      expectMessage(STALE_ERROR);
      expect(server.updateCalls[0].input.fixtureValues).toContainEqual({
        fixtureId: 'f2',
        channels: [{ offset: 0, value: 10 }],
      });

      // Someone restores f2 and the user adds it again
      server.addFixture('f2');
      await save();
      await openAddFixtures();
      await user.click(screen.getByRole('checkbox', { name: /Fixture f2/ }));
      await user.click(screen.getByRole('button', { name: 'Add (1)' }));
      await save();

      expect(sentChannels(2, 'f2')).toEqual([
        { offset: 0, value: 0 },
        { offset: 1, value: 0 },
      ]);
    });

    it('keeps a pending removal of another fixture', async () => {
      await renderAlone();
      await user.click(screen.getAllByTitle('Remove from look')[0]);
      expect(rows()).toEqual(['f2']);
      server.deleteFixturesOnNextUpdate(['f2']);

      await save();

      expectMessage(STALE_ERROR);
      expect(screen.queryByText(/^Fixture f2/)).not.toBeInTheDocument();
      // f1 is still marked as removed, and f2 is gone
      await save();
      expect(sentIds(1)).toEqual([]);
    });

    it('clears the message when the editor closes', async () => {
      await renderAlone({ onClose });
      server.deleteFixture('f2');
      await rename();
      await save();
      expectMessage(STALE_NOTICE, 'status');

      await user.click(screen.getByTestId('unsaved-changes-discard-button'));

      expect(onClose).toHaveBeenCalled();
      expectNoMessage();
    });
  });

  describe('reload in the parent', () => {
    const createSharedState = (overrides: Partial<SharedEditorState>) =>
      ({
        channelValues: new Map(),
        activeChannels: new Map(),
        removedFixtureIds: new Set(),
        deletedFixtureIds: new Set(),
        isDirty: false,
        canUndo: false,
        canRedo: false,
        saveStatus: 'idle',
        saveMessage: null,
        onSaveMessageChange: jest.fn(),
        onFixturesDeleted: jest.fn(),
        onBeforeRecoveryRefetch: jest.fn(),
        isRecoveryPending: () => false,
        onRecoveredSave: jest.fn().mockResolvedValue(undefined),
        ...overrides,
      }) as unknown as SharedEditorState;

    it('does not happen in a normal save', async () => {
      const sharedState = createSharedState({});
      await renderAlone({ sharedState });

      await save();

      expect(sharedState.onRecoveredSave).not.toHaveBeenCalled();
    });

    it('does not happen when the save fails', async () => {
      const sharedState = createSharedState({ isRecoveryPending: () => true });
      await renderAlone({ sharedState });
      server.nextUpdateError = 'look not found: look-1';

      await save();

      expect(sharedState.onRecoveredSave).not.toHaveBeenCalled();
    });

    it('is not reported as a failed save when it fails', async () => {
      const sharedState = createSharedState({
        isRecoveryPending: () => true,
        onRecoveredSave: jest.fn().mockRejectedValue(new Error('fixture not found: f2')),
      });
      await renderAlone({ sharedState });

      await save();

      expect(sharedState.onRecoveredSave).toHaveBeenCalledTimes(1);
      expect(sharedState.onSaveMessageChange).not.toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'error' })
      );
      expect(sharedState.onBeforeRecoveryRefetch).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledWith(
        'Failed to reload look after save:',
        expect.any(Error)
      );
      expect(saveButton()).toBeEnabled();
    });
  });
});
