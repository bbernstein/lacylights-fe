import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApolloProvider } from '@apollo/client';
import LookEditorLayout, { SharedEditorState } from '../LookEditorLayout';
import { GET_LOOK, UPDATE_LOOK } from '@/graphql/looks';
import {
  createFakeLookServer,
  FakeLookServer,
  GO_FOREIGN_KEY_ERROR,
} from '@/test-utils/fakeLookServer';

const STALE_ERROR =
  'Some fixtures in this look were deleted elsewhere; they were removed — save again';
const STALE_NOTICE = 'Some fixtures in this look were deleted elsewhere; they were removed.';

const MOBILE_MESSAGE = 'look-editor-bottom-actions-save-message';
const DESKTOP_MESSAGE = 'look-save-message';

// Keeps the latest state that the layout shares with the channel list
const mockChild: { state: SharedEditorState | null } = { state: null };

jest.mock('../ChannelListEditor', () => {
  return function MockChannelListEditor(props: { sharedState: SharedEditorState }) {
    mockChild.state = props.sharedState;
    return <div data-testid="channel-list-editor">Channel List Editor</div>;
  };
});

// Keeps the latest props of the 2D layout and the latest Stream Dock handlers
const mockCanvas: {
  props: {
    fixtures: Array<{ id: string }>;
    selectedFixtureIds: Set<string>;
    highlightedFixtureId: string | null;
    onSelectionChange: (ids: Set<string>) => void;
  } | null;
} = { props: null };
const mockDock: {
  handlers: { handleNavigateFixture: (delta: number) => void; handleSave: () => void } | null;
} = { handlers: null };

jest.mock('../LayoutCanvas', () => {
  return function MockLayoutCanvas(props: typeof mockCanvas.props) {
    mockCanvas.props = props;
    return <div data-testid="layout-canvas">Layout Canvas</div>;
  };
});

jest.mock('@/hooks/useMediaQuery', () => ({
  useIsMobile: jest.fn(() => false),
}));

jest.mock('@/contexts/StreamDockContext', () => {
  const streamDock = {
    connectionState: 'disconnected',
    registerCuePlayerHandlers: jest.fn(),
    registerLookEditorHandlers: (handlers: typeof mockDock.handlers) => {
      mockDock.handlers = handlers;
    },
    registerColorPickerHandlers: jest.fn(),
    publishCueListState: jest.fn(),
    publishLookEditorState: jest.fn(),
    publishColorPickerState: jest.fn(),
  };
  return { useStreamDock: () => streamDock };
});

type Mode = 'channels' | 'layout';
type SentValues = Array<{ fixtureId: string; channels: Array<{ offset: number; value: number }> }>;

describe('LookEditorLayout save', () => {
  let server: FakeLookServer;
  let user: ReturnType<typeof userEvent.setup>;
  const onClose = jest.fn();
  const onToggleMode = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    mockChild.state = null;
    mockCanvas.props = null;
    mockDock.handlers = null;
    server = createFakeLookServer();
    user = userEvent.setup();
    // Failed saves are logged on purpose
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    server.client.stop();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const tree = (mode: Mode, lookId = 'look-1') => (
    <ApolloProvider client={server.client}>
      <LookEditorLayout lookId={lookId} mode={mode} onClose={onClose} onToggleMode={onToggleMode} />
    </ApolloProvider>
  );

  const state = (): SharedEditorState => {
    if (!mockChild.state) throw new Error('The channel list was not rendered');
    return mockChild.state;
  };

  const renderEditor = async () => {
    const view = render(tree('channels'));
    await screen.findByTestId('channel-list-editor');
    await waitFor(() => expect(state().channelValues.size).toBeGreaterThan(0));
    return { setMode: (mode: Mode) => view.rerender(tree(mode)) };
  };

  /** Let pending replies and Apollo's delayed cache updates arrive. */
  const settle = async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
  };

  const edit = (fixtureId: string, channel: number, value: number) =>
    act(() => state().onChannelValueChange(fixtureId, channel, value));
  const toggle = (fixtureId: string, channel: number, isActive: boolean) =>
    act(() => state().onToggleChannelActive(fixtureId, channel, isActive));

  const saveButton = () => screen.getByTestId('look-editor-bottom-actions-save-button');
  const clickSave = () => user.click(saveButton());

  const sent = (call: number): SentValues =>
    server.updateCalls[call].input.fixtureValues as SentValues;
  const sentIds = (call: number) => sent(call).map((value) => value.fixtureId);
  const sentChannels = (call: number, fixtureId: string) =>
    sent(call).find((value) => value.fixtureId === fixtureId)?.channels;

  const expectMessage = async (text: string) =>
    waitFor(() => expect(screen.getByTestId(MOBILE_MESSAGE)).toHaveTextContent(text));
  const expectNoMessage = () => {
    expect(screen.queryByTestId(MOBILE_MESSAGE)).not.toBeInTheDocument();
    expect(state().saveMessage).toBeNull();
  };
  const expectSaved = () => waitFor(() => expect(saveButton()).toHaveTextContent('Saved'));

  /** Edit f1, then save while someone deletes f2, so that the server rejects the save. */
  const failSaveBecauseF2WasDeleted = async () => {
    edit('f1', 0, 99);
    server.deleteFixturesOnNextUpdate(['f2']);
    await clickSave();
    await expectMessage(STALE_ERROR);
    await settle();
  };

  describe('pre-filter (T1)', () => {
    it('does not send a fixture that was deleted before the save, and says so', async () => {
      await renderEditor();
      server.deleteFixture('f2');
      edit('f1', 0, 99);

      await clickSave();
      await expectSaved();

      expect(server.updateCalls).toHaveLength(1);
      expect(sentIds(0)).toEqual(['f1']);
      expect(sentChannels(0, 'f1')).toEqual([
        { offset: 0, value: 99 },
        { offset: 1, value: 20 },
      ]);
      expect(server.counts.fixtureIds).toBe(1);
      expect(screen.getByTestId(MOBILE_MESSAGE).textContent).toBe(STALE_NOTICE);
      expect(state().saveMessage).toEqual({ kind: 'notice', text: STALE_NOTICE });
      expect(screen.getByRole('status')).toHaveTextContent(STALE_NOTICE);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('shows nothing after a normal save and leaves the editor clean', async () => {
      await renderEditor();
      edit('f1', 0, 99);

      await clickSave();
      await expectSaved();
      await settle();

      expect(sentIds(0)).toEqual(['f1', 'f2']);
      expect(server.counts.fixtureIds).toBe(1);
      expectNoMessage();
      expect(state().isDirty).toBe(false);
      expect(state().canUndo).toBe(false);
      expect(state().isRecoveryPending()).toBe(false);
    });

    it('clears the notice when the next save starts', async () => {
      await renderEditor();
      server.deleteFixture('f2');
      edit('f1', 0, 99);
      await clickSave();
      await expectMessage(STALE_NOTICE);
      await settle();

      edit('f1', 0, 55);
      await clickSave();
      await waitFor(() => expect(server.updateCalls).toHaveLength(2));
      await settle();

      expectNoMessage();
    });
  });

  describe('recovery after the server rejects the save', () => {
    it('shows the error, refetches, does not retry, and keeps the message (T2)', async () => {
      jest.useFakeTimers();
      user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      await renderEditor();
      edit('f1', 0, 99);
      server.deleteFixturesOnNextUpdate(['f2']);
      const getLookBefore = server.counts.getLook;

      await clickSave();
      await expectMessage(STALE_ERROR);

      expect(screen.getByTestId(MOBILE_MESSAGE).textContent).toBe(STALE_ERROR);
      expect(screen.getByTestId(MOBILE_MESSAGE)).toHaveAttribute('role', 'alert');
      expect(state().saveMessage).toEqual({ kind: 'error', text: STALE_ERROR });
      expect(saveButton()).toHaveTextContent('Error');
      expect(server.counts.getLook).toBeGreaterThan(getLookBefore);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(4000);
      });

      expect(server.updateCalls).toHaveLength(1);
      expect(saveButton()).not.toHaveTextContent('Error');
      expect(screen.getByTestId(MOBILE_MESSAGE).textContent).toBe(STALE_ERROR);
      expect(saveButton()).toBeEnabled();
      expect(state().canUndo).toBe(true);
      expect(state().isRecoveryPending()).toBe(true);
    });

    it('saves the remaining fixtures when the user saves again (T3)', async () => {
      await renderEditor();
      await failSaveBecauseF2WasDeleted();

      await clickSave();
      await expectSaved();
      await settle();

      expect(server.updateCalls).toHaveLength(2);
      expect(sentIds(1)).toEqual(['f1']);
      expect(sentChannels(1, 'f1')).toContainEqual({ offset: 0, value: 99 });
      expectNoMessage();
      expect(state().isDirty).toBe(false);
      expect(state().channelValues.get('f1')).toEqual([99, 20]);
      expect(state().isRecoveryPending()).toBe(false);
    });

    it('keeps unsaved channel on/off changes (T4)', async () => {
      await renderEditor();
      toggle('f1', 1, false);
      await failSaveBecauseF2WasDeleted();

      expect(state().activeChannels.get('f1')).toEqual(new Set([0]));
      expect(state().channelValues.get('f1')).toEqual([99, 20]);

      await clickSave();
      await expectSaved();
      expect(sent(1)).toEqual([{ fixtureId: 'f1', channels: [{ offset: 0, value: 99 }] }]);
    });

    it('keeps a pending removal of another fixture', async () => {
      await renderEditor();
      act(() => state().onRemoveFixture('f1'));
      server.deleteFixturesOnNextUpdate(['f2']);
      await clickSave();
      await expectMessage(STALE_ERROR);
      await settle();

      expect(state().removedFixtureIds).toEqual(new Set(['f1']));
    });

    it('lets a fixture come back after the next save', async () => {
      await renderEditor();
      await failSaveBecauseF2WasDeleted();
      await clickSave();
      await expectSaved();
      await settle();

      server.addFixture('f2');
      edit('f2', 0, 5);
      await clickSave();
      await waitFor(() => expect(server.updateCalls).toHaveLength(3));
      await settle();

      expect(sentIds(2)).toEqual(['f1', 'f2']);
      expect(state().activeChannels.get('f2')).toEqual(new Set([0]));
      expect(state().isDirty).toBe(false);
    });

    it('clears the selection and the highlight of a deleted fixture', async () => {
      const { setMode } = await renderEditor();
      edit('f1', 0, 99);
      setMode('layout');
      act(() => mockCanvas.props!.onSelectionChange(new Set(['f1', 'f2'])));
      act(() => mockDock.handlers!.handleNavigateFixture(1));
      act(() => mockDock.handlers!.handleNavigateFixture(1));
      expect(mockCanvas.props!.highlightedFixtureId).toBe('f2');
      server.deleteFixturesOnNextUpdate(['f2']);

      await clickSave();
      await expectMessage(STALE_ERROR);
      await settle();

      expect(mockCanvas.props!.selectedFixtureIds).toEqual(new Set(['f1']));
      expect(mockCanvas.props!.highlightedFixtureId).toBeNull();
    });

    it('forgets a pending removal of a deleted fixture', async () => {
      await renderEditor();
      act(() => state().onRemoveFixture('f2'));
      act(() => state().onFixturesDeleted(['f2']));

      expect(state().removedFixtureIds.size).toBe(0);
    });
  });

  describe('no other edits (T11)', () => {
    const saveAndRecover = async () => {
      server.deleteFixturesOnNextUpdate(['f2']);
      await act(async () => {
        expect(await state().onSave()).toBe(false);
      });
      await settle();
    };

    const readLook = () => server.client.readQuery({ query: GET_LOOK, variables: { id: 'look-1' } });

    /** A look reply that was sent before the deletion arrives late, then a fresh one follows. */
    const deliverOldLookThenFreshLook = async (oldLook: unknown) => {
      server.client.writeQuery({ query: GET_LOOK, variables: { id: 'look-1' }, data: oldLook });
      await settle();
      await server.client.query({
        query: GET_LOOK,
        variables: { id: 'look-1' },
        fetchPolicy: 'network-only',
      });
      await settle();
    };

    it('stays saveable', async () => {
      await renderEditor();
      toggle('f1', 1, false);
      toggle('f1', 1, true);
      expect(state().isDirty).toBe(false);

      await saveAndRecover();

      expect(state().isDirty).toBe(true);
      expect(state().activeChannels.has('f2')).toBe(false);
      expect(state().channelValues.has('f2')).toBe(false);
    });

    it('stays saveable when the deleted fixture was the only one', async () => {
      server.deleteFixture('f1');
      await renderEditor();

      await saveAndRecover();

      expect(state().isDirty).toBe(true);
      expect(state().activeChannels.has('f2')).toBe(false);
      expect(state().channelValues.has('f2')).toBe(false);

      await clickSave();
      await expectSaved();
      await settle();
      expect(sentIds(1)).toEqual([]);
      expect(state().isDirty).toBe(false);
    });

    it('ignores the deleted fixture in an old look', async () => {
      await renderEditor();
      const oldLook = readLook();
      await saveAndRecover();

      await deliverOldLookThenFreshLook(oldLook);

      expect(state().isDirty).toBe(true);
      expect(state().activeChannels.has('f2')).toBe(false);
      expect(state().channelValues.has('f2')).toBe(false);
    });

    it('ignores the deleted fixture in an old look when it was the only one', async () => {
      server.deleteFixture('f1');
      await renderEditor();
      const oldLook = readLook();
      await saveAndRecover();

      await deliverOldLookThenFreshLook(oldLook);

      expect(state().isDirty).toBe(true);
      expect(state().activeChannels.has('f2')).toBe(false);
      expect(state().channelValues.has('f2')).toBe(false);
    });
  });

  describe('old look that arrives late after a recovery (T12)', () => {
    const recoverThenDeliverOldLook = async () => {
      const oldLook = server.client.readQuery({ query: GET_LOOK, variables: { id: 'look-1' } });
      await failSaveBecauseF2WasDeleted();
      server.client.writeQuery({ query: GET_LOOK, variables: { id: 'look-1' }, data: oldLook });
      await settle();
    };

    it('does not send the deleted fixture again, also without the fixture IDs', async () => {
      await renderEditor();
      await recoverThenDeliverOldLook();
      server.failFixtureIdQuery = true;

      await clickSave();
      await waitFor(() => expect(server.updateCalls).toHaveLength(2));
      await settle();

      expect(sentIds(1)).toEqual(['f1']);
      expectNoMessage();
      expect(state().isDirty).toBe(false);
    });

    it('does not show the deleted fixture again', async () => {
      const { setMode } = await renderEditor();
      await recoverThenDeliverOldLook();

      setMode('layout');

      expect(mockCanvas.props!.fixtures.map((fixture) => fixture.id)).toEqual(['f1']);
      expect(state().deletedFixtureIds).toEqual(new Set(['f2']));
    });

    it('remembers the deleted fixtures of earlier recoveries', async () => {
      await renderEditor();
      edit('f3', 0, 10);
      const oldLook = server.client.readQuery({ query: GET_LOOK, variables: { id: 'look-1' } });
      await failSaveBecauseF2WasDeleted();
      server.deleteFixturesOnNextUpdate(['f1']);
      await clickSave();
      await waitFor(() => expect(server.updateCalls).toHaveLength(2));
      await settle();

      server.client.writeQuery({ query: GET_LOOK, variables: { id: 'look-1' }, data: oldLook });
      await settle();
      server.failFixtureIdQuery = true;
      await clickSave();
      await waitFor(() => expect(server.updateCalls).toHaveLength(3));

      expect(sentIds(2)).toEqual(['f3']);
    });

    it('shows and sends the fixture again if the user added it back', async () => {
      await renderEditor();
      await recoverThenDeliverOldLook();
      server.addFixture('f2');
      edit('f2', 0, 5);

      await clickSave();
      await waitFor(() => expect(server.updateCalls).toHaveLength(2));
      await settle();

      expect(sentIds(1)).toEqual(['f1', 'f2']);
      expect(state().deletedFixtureIds.size).toBe(0);
      expect(state().isDirty).toBe(false);
    });
  });

  describe('a deletion that was undone before the next save (T18)', () => {
    it('does not take the fixture out of the look', async () => {
      await renderEditor();
      await failSaveBecauseF2WasDeleted();
      server.restoreToLook('f2');
      await server.client.query({
        query: GET_LOOK,
        variables: { id: 'look-1' },
        fetchPolicy: 'network-only',
      });
      await settle();

      await clickSave();
      await waitFor(() => expect(server.updateCalls).toHaveLength(2));
      await settle();

      expect(sentIds(1)).toEqual(['f1', 'f2']);
      expect(sentChannels(1, 'f2')).toEqual([{ offset: 0, value: 33 }]);
      expect(state().channelValues.get('f2')).toEqual([33, 0]);
      expect(state().isDirty).toBe(false);
      expectNoMessage();
    });
  });

  describe('a fixture left out before the save that was then rejected (T13)', () => {
    it('is removed too, so the next save does not send it', async () => {
      await renderEditor();
      edit('f3', 0, 10);
      server.deleteFixture('f2');
      server.deleteFixturesOnNextUpdate(['f1']);
      await clickSave();
      await expectMessage(STALE_ERROR);
      await settle();
      expect(sentIds(0)).toEqual(['f1', 'f3']);
      expect(Array.from(state().channelValues.keys())).toEqual(['f3']);
      server.failFixtureIdQuery = true;

      await clickSave();
      await waitFor(() => expect(server.updateCalls).toHaveLength(2));
      await settle();

      expect(sentIds(1)).toEqual(['f3']);
      expectNoMessage();
    });

    it('does not turn another error into the deleted-fixtures message', async () => {
      await renderEditor();
      server.deleteFixture('f2');
      server.nextUpdateError = GO_FOREIGN_KEY_ERROR;
      edit('f1', 0, 99);

      await clickSave();
      await expectMessage(GO_FOREIGN_KEY_ERROR);
      await settle();

      expect(state().channelValues.has('f2')).toBe(false);
      expect(state().channelValues.get('f1')).toEqual([99, 20]);
    });
  });

  describe('edits of a fixture that still exists (T14)', () => {
    /** Someone takes f1 out of the look and deletes f2; nobody can tell which one is gone. */
    const failSaveWithoutFixtureIds = async (message: string) => {
      server.removeFromLook('f1');
      server.deleteFixturesOnNextUpdate(['f2']);
      server.failFixtureIdQuery = true;
      await clickSave();
      await expectMessage(message);
      await settle();
    };

    it('keeps changed values when the fixture IDs are not available', async () => {
      await renderEditor();
      edit('f1', 0, 99);

      await failSaveWithoutFixtureIds(STALE_ERROR);

      expect(state().channelValues.get('f1')).toEqual([99, 20]);
      expect(state().channelValues.has('f2')).toBe(false);
      await clickSave();
      await waitFor(() => expect(server.updateCalls).toHaveLength(2));
      await settle();
      expect(sent(1)).toEqual([
        {
          fixtureId: 'f1',
          channels: [
            { offset: 0, value: 99 },
            { offset: 1, value: 20 },
          ],
        },
      ]);
      expectNoMessage();
    });

    it('keeps channel on/off changes when the fixture IDs are not available', async () => {
      await renderEditor();
      toggle('f1', 1, false);

      await failSaveWithoutFixtureIds(STALE_ERROR);

      expect(state().activeChannels.get('f1')).toEqual(new Set([0]));
      await clickSave();
      await waitFor(() => expect(server.updateCalls).toHaveLength(2));
      expect(sent(1)).toEqual([{ fixtureId: 'f1', channels: [{ offset: 0, value: 10 }] }]);
    });

    it('removes nothing that was edited, until the fixture IDs are available again', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      edit('f2', 0, 88);

      await failSaveWithoutFixtureIds(GO_FOREIGN_KEY_ERROR);

      expect(state().channelValues.get('f1')).toEqual([99, 20]);
      expect(state().channelValues.get('f2')).toEqual([88, 20]);

      server.failFixtureIdQuery = false;
      await clickSave();
      await expectMessage(STALE_NOTICE);
      expect(sentIds(1)).toEqual(['f1']);
    });
  });

  describe('edits that a recovery kept (B)', () => {
    const kept = () => Array.from(state().keptEditedFixtureIds ?? []);
    const keepF1 = async () => {
      server.removeFromLook('f1');
      await failSaveBecauseF2WasDeleted();
      expect(kept()).toEqual(['f1']);
    };

    it('are not set without a recovery', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      server.nextUpdateError = 'look not found: look-1';
      await clickSave();
      await expectMessage('look not found: look-1');

      expect(kept()).toEqual([]);
    });

    it('do not include deleted, unedited or left-out fixtures', async () => {
      await renderEditor();
      edit('f2', 0, 88);
      edit('f3', 0, 10);
      server.deleteFixture('f3');
      server.deleteFixturesOnNextUpdate(['f2']);
      await clickSave();
      await expectMessage(STALE_ERROR);

      expect(kept()).toEqual([]);
    });

    it('are cleared by Discard', async () => {
      await renderEditor();
      await keepF1();

      await user.click(screen.getByText('2D Layout'));
      await user.click(await screen.findByTestId('unsaved-changes-discard-button'));
      await settle();

      expect(kept()).toEqual([]);
    });

    it('are cleared by a good save', async () => {
      await renderEditor();
      await keepF1();

      await clickSave();
      await expectSaved();
      await settle();

      expect(sentIds(1)).toEqual(['f1']);
      expect(kept()).toEqual([]);
    });

    it('are cleared by a good save in the channel list, but not if the reload fails', async () => {
      await renderEditor();
      await keepF1();
      server.failNextGetLook = true;
      await act(() => state().onRecoveredSave());
      expect(kept()).toEqual(['f1']);

      await act(() => state().onRecoveredSave());

      expect(kept()).toEqual([]);
    });

    it('stay when the next save fails for another reason', async () => {
      await renderEditor();
      await keepF1();
      server.nextUpdateError = 'look not found: look-1';
      await clickSave();
      await expectMessage('look not found: look-1');

      expect(kept()).toEqual(['f1']);
    });

    it('add up over recoveries in either editor', async () => {
      await renderEditor();
      await keepF1();

      act(() => state().onEditsKept(['f3']));

      expect(kept()).toEqual(['f1', 'f3']);
    });

    it.each([
      ['removes the fixture', () => state().onRemoveFixture('f1')],
      ['undoes an add', () => state().onDeleteFixtureValues('f1')],
    ])('end when the channel list %s', async (_label, deselect) => {
      await renderEditor();
      await keepF1();

      act(deselect);

      expect(kept()).toEqual([]);
    });
  });

  describe('selection after a save that left out a fixture (T15)', () => {
    it('forgets the deleted fixture in the selection and the highlight', async () => {
      const { setMode } = await renderEditor();
      edit('f1', 0, 99);
      setMode('layout');
      act(() => mockCanvas.props!.onSelectionChange(new Set(['f1', 'f2'])));
      act(() => mockDock.handlers!.handleNavigateFixture(1));
      act(() => mockDock.handlers!.handleNavigateFixture(1));
      expect(mockCanvas.props!.highlightedFixtureId).toBe('f2');
      server.deleteFixture('f2');

      await clickSave();
      await expectMessage(STALE_NOTICE);
      await settle();

      expect(mockCanvas.props!.selectedFixtureIds).toEqual(new Set(['f1']));
      expect(mockCanvas.props!.highlightedFixtureId).toBeNull();
    });

    it('forgets it after a save in the channel list too', async () => {
      const { setMode } = await renderEditor();
      setMode('layout');
      act(() => mockCanvas.props!.onSelectionChange(new Set(['f1', 'f2'])));
      setMode('channels');
      server.deleteFixture('f2');

      await act(async () => {
        await state().onRecoveredSave(['f2']);
      });
      await settle();
      setMode('layout');

      expect(mockCanvas.props!.selectedFixtureIds).toEqual(new Set(['f1']));
    });
  });

  describe('undo after a recovery (T16)', () => {
    it('cannot bring back the deleted fixture, and still undoes other edits', async () => {
      await renderEditor();
      edit('f2', 0, 88);
      server.deleteFixturesOnNextUpdate(['f2']);
      await clickSave();
      await expectMessage(STALE_ERROR);
      await settle();
      expect(state().canUndo).toBe(false);
      act(() => state().onUndo());
      expect(state().channelValues.has('f2')).toBe(false);

      edit('f1', 0, 99);
      expect(state().canUndo).toBe(true);
      act(() => state().onUndo());
      expect(state().channelValues.get('f1')).toEqual([10, 20]);
    });

    it('cannot bring back the deleted fixture after the channel list saved', async () => {
      await renderEditor();
      edit('f2', 0, 88);
      server.deleteFixture('f2');

      await act(async () => {
        await state().onRecoveredSave(['f2']);
      });
      await settle();

      expect(state().canUndo).toBe(false);
      expect(state().isDirty).toBe(false);
    });
  });

  describe('edits made during the fixture ID query (T17)', () => {
    const startSlowSave = async () => {
      await renderEditor();
      edit('f1', 0, 99);
      server.fixtureIdsDelayMs = 20;
      await clickSave();
      expect(server.updateCalls).toHaveLength(0);
    };

    it('do not come from another look that was opened meanwhile', async () => {
      const view = render(tree('channels'));
      await screen.findByTestId('channel-list-editor');
      await waitFor(() => expect(state().channelValues.size).toBeGreaterThan(0));
      const { look: firstLook } = server.client.readQuery<{
        look: { fixtureValues: Array<{ fixture: object }> };
      }>({ query: GET_LOOK, variables: { id: 'look-1' } })!;
      const f1Value = firstLook.fixtureValues[0];
      const f3Value = { ...f1Value, id: 'other', fixture: { ...f1Value.fixture, id: 'f3' } };
      server.client.writeQuery({
        query: GET_LOOK,
        variables: { id: 'look-2' },
        data: { look: { ...firstLook, id: 'look-2', fixtureValues: [f3Value] } },
      });
      edit('f1', 0, 99);
      server.fixtureIdsDelayMs = 20;
      server.getLookDelayMs = 100;
      await clickSave();

      view.rerender(tree('channels', 'look-2'));
      await waitFor(() => expect(server.updateCalls).toHaveLength(1));
      await settle();

      expect(server.updateCalls[0].id).toBe('look-1');
      expect(sentIds(0)).toEqual(['f1', 'f2']);
      expect(sentChannels(0, 'f1')).toContainEqual({ offset: 0, value: 99 });
    });

    it('are part of the save: a removed fixture', async () => {
      await startSlowSave();
      act(() => state().onRemoveFixture('f2'));
      await expectSaved();

      expect(sentIds(0)).toEqual(['f1']);
    });

    it('are part of the save: values and on/off changes', async () => {
      await startSlowSave();
      edit('f1', 0, 77);
      toggle('f1', 1, false);
      await expectSaved();
      await settle();

      expect(sentChannels(0, 'f1')).toEqual([{ offset: 0, value: 77 }]);
      expect(state().channelValues.get('f1')?.[0]).toBe(77);
      expect(state().isDirty).toBe(false);
    });
  });

  describe('fixture ID query unavailable (T5)', () => {
    it('sends everything when the query fails', async () => {
      await renderEditor();
      server.failFixtureIdQuery = true;
      edit('f1', 0, 99);

      await clickSave();
      await expectSaved();

      expect(sentIds(0)).toEqual(['f1', 'f2']);
      expectNoMessage();
    });

    it('sends everything when the project is null', async () => {
      await renderEditor();
      server.nullProject = true;
      edit('f1', 0, 99);

      await clickSave();
      await expectSaved();

      expect(sentIds(0)).toEqual(['f1', 'f2']);
      expectNoMessage();
    });

    it('recovers by comparing the old and the new look', async () => {
      await renderEditor();
      server.failFixtureIdQuery = true;
      await failSaveBecauseF2WasDeleted();

      await clickSave();
      await expectSaved();

      expect(server.updateCalls).toHaveLength(2);
      expect(sentIds(1)).toEqual(['f1']);
    });
  });

  describe('other errors (T6)', () => {
    it('shows the server text and does not refetch', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      server.nextUpdateError = 'look not found: look-1';
      const getLookBefore = server.counts.getLook;

      await clickSave();
      await expectMessage('look not found: look-1');
      await settle();

      expect(screen.getByTestId(MOBILE_MESSAGE)).toHaveAttribute('role', 'alert');
      expect(server.counts.getLook).toBe(getLookBefore);
      expect(server.counts.fixtureIds).toBe(1);
      expect(state().isRecoveryPending()).toBe(false);
    });

    it('shows the server text and removes nothing when no fixture is missing', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      server.nextUpdateError = 'FOREIGN KEY constraint failed';

      await clickSave();
      await expectMessage('FOREIGN KEY constraint failed');
      await settle();
      expect(state().channelValues.has('f2')).toBe(true);

      await clickSave();
      await expectSaved();
      expect(sentIds(1)).toEqual(['f1', 'f2']);
      expectNoMessage();
    });

    it('shows the server text and removes nothing when the look cannot be refetched', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      server.deleteFixturesOnNextUpdate(['f2']);
      server.failNextGetLook = true;

      await clickSave();
      await expectMessage(GO_FOREIGN_KEY_ERROR);
      await settle();

      expect(state().channelValues.has('f2')).toBe(true);
    });

    it('does not start a recovery when only the refetch after the save fails', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      server.failNextGetLook = true;

      let saved: boolean | undefined;
      await act(async () => {
        saved = await state().onSave();
      });

      expect(saved).toBe(false);
      expect(server.updateCalls).toHaveLength(1);
      expect(saveButton()).toHaveTextContent('Error');
      expect(state().saveMessage?.kind).toBe('error');
      expect(state().isRecoveryPending()).toBe(false);
    });
  });

  describe('unsaved changes modal (T7)', () => {
    const openModal = async () => {
      await user.click(screen.getAllByText('Back to Looks')[0]);
      await screen.findByTestId('unsaved-changes-modal');
    };
    const clickModalSave = () => user.click(screen.getByTestId('unsaved-changes-save-button'));

    it('closes the modal but not the editor when the save fails', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      server.deleteFixturesOnNextUpdate(['f2']);
      await openModal();

      await clickModalSave();
      await expectMessage(STALE_ERROR);
      await settle();

      expect(onClose).not.toHaveBeenCalled();
      expect(screen.queryByTestId('unsaved-changes-modal')).not.toBeInTheDocument();
      expect(screen.getByTestId(MOBILE_MESSAGE)).toHaveTextContent(STALE_ERROR);
    });

    it('does not switch the mode when the save fails', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      server.nextUpdateError = 'look not found: look-1';
      await user.click(screen.getByText('2D Layout'));
      await screen.findByTestId('unsaved-changes-modal');

      await clickModalSave();
      await expectMessage('look not found: look-1');
      await settle();

      expect(onToggleMode).not.toHaveBeenCalled();
      expect(screen.queryByTestId('unsaved-changes-modal')).not.toBeInTheDocument();
    });

    it('closes the editor when the save works', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      await openModal();

      await clickModalSave();
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      await settle();

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('unsaved-changes-modal')).not.toBeInTheDocument();
    });
  });

  describe('pending adds (T8)', () => {
    it('drops a pending add whose fixture was deleted', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      edit('f3', 0, 10);
      server.deleteFixturesOnNextUpdate(['f3']);

      await clickSave();
      await expectMessage(STALE_ERROR);
      await settle();
      await clickSave();
      await expectSaved();

      expect(sentIds(0)).toEqual(['f1', 'f2', 'f3']);
      expect(sentIds(1)).toEqual(['f1', 'f2']);
    });

    it('keeps a pending add when another fixture was deleted', async () => {
      await renderEditor();
      edit('f3', 0, 10);
      await failSaveBecauseF2WasDeleted();

      await clickSave();
      await expectSaved();

      expect(sentIds(1)).toEqual(['f1', 'f3']);
      expect(sentChannels(1, 'f3')).toEqual([{ offset: 0, value: 10 }]);
    });
  });

  describe('clearing the message (T9)', () => {
    it('hides the message when the user dismisses it', async () => {
      await renderEditor();
      await failSaveBecauseF2WasDeleted();

      await user.click(screen.getByRole('button', { name: 'Dismiss save message' }));

      expectNoMessage();
    });

    it('clears the message on Discard', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      server.nextUpdateError = 'look not found: look-1';
      await clickSave();
      await expectMessage('look not found: look-1');

      await user.click(screen.getByText('2D Layout'));
      await user.click(await screen.findByTestId('unsaved-changes-discard-button'));
      await settle();

      expectNoMessage();
    });

    it('is clean after Discard, so Back closes without a modal', async () => {
      const { setMode } = await renderEditor();
      await failSaveBecauseF2WasDeleted();

      await user.click(screen.getByText('2D Layout'));
      await user.click(await screen.findByTestId('unsaved-changes-discard-button'));
      expect(onToggleMode).toHaveBeenCalledTimes(1);
      setMode('layout');
      await settle();
      expect(screen.queryByTestId(DESKTOP_MESSAGE)).not.toBeInTheDocument();

      await user.click(screen.getAllByText('Back to Looks')[0]);

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('unsaved-changes-modal')).not.toBeInTheDocument();
    });
  });

  describe('layout mode (T10)', () => {
    it('shows the message under the top bar, only in layout mode', async () => {
      const { setMode } = await renderEditor();
      edit('f1', 0, 99);
      setMode('layout');
      server.deleteFixturesOnNextUpdate(['f2']);

      await user.click(screen.getByTitle('Save changes (Cmd+S)'));
      const message = await screen.findByTestId(DESKTOP_MESSAGE);

      expect(message.textContent).toBe(STALE_ERROR);
      expect(message).toHaveAttribute('role', 'alert');

      // The channel list draws the message itself in channels mode
      setMode('channels');
      expect(screen.queryByTestId(DESKTOP_MESSAGE)).not.toBeInTheDocument();
      expect(state().saveMessage?.text).toBe(STALE_ERROR);
    });

    it('can be dismissed', async () => {
      const { setMode } = await renderEditor();
      edit('f1', 0, 99);
      setMode('layout');
      server.nextUpdateError = 'look not found: look-1';
      await user.click(screen.getByTitle('Save changes (Cmd+S)'));
      await screen.findByTestId(DESKTOP_MESSAGE);

      await user.click(screen.getAllByRole('button', { name: 'Dismiss save message' })[0]);

      expect(screen.queryByTestId(DESKTOP_MESSAGE)).not.toBeInTheDocument();
    });
  });

  describe('state shared with the channel list', () => {
    it('lets the channel list set and clear the message', async () => {
      await renderEditor();

      act(() => state().onSaveMessageChange({ kind: 'error', text: 'from the child' }));
      await expectMessage('from the child');
      act(() => state().onSaveMessageChange(null));

      expectNoMessage();
    });

    it('reloads the look before it resets, after the child saved', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      act(() => {
        state().onBeforeRecoveryRefetch();
        state().onFixturesDeleted(['f2']);
      });
      expect(state().isRecoveryPending()).toBe(true);
      expect(state().channelValues.has('f2')).toBe(false);
      // What the child would have saved
      server.deleteFixture('f2');
      await server.client.mutate({
        mutation: UPDATE_LOOK,
        variables: {
          id: 'look-1',
          input: {
            fixtureValues: [
              {
                fixtureId: 'f1',
                channels: [
                  { offset: 0, value: 99 },
                  { offset: 1, value: 20 },
                ],
              },
            ],
          },
        },
      });

      await act(async () => {
        await state().onRecoveredSave();
      });
      await settle();

      expect(state().isRecoveryPending()).toBe(false);
      expect(state().isDirty).toBe(false);
      expect(state().channelValues.get('f1')).toEqual([99, 20]);
    });

    it('keeps the edits when that reload fails', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      act(() => state().onBeforeRecoveryRefetch());
      server.failNextGetLook = true;

      await act(async () => {
        await state().onRecoveredSave();
      });

      expect(state().isRecoveryPending()).toBe(true);
      expect(state().channelValues.get('f1')).toEqual([99, 20]);
    });
  });
});
