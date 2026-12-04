import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApolloProvider } from '@apollo/client';
import LookEditorLayout, { SharedEditorState } from '../LookEditorLayout';
import type LayoutCanvas from '../LayoutCanvas';
import { GET_LOOK } from '@/graphql/looks';
import { createFakeLookServer, FakeLookServer, GO_FOREIGN_KEY_ERROR } from '@/test-utils/fakeLookServer';

const NOTICE = 'Some fixtures were deleted elsewhere, so they were left out of this save.';
const DELETED_ERROR =
  'The look was not saved: a fixture may have been deleted elsewhere. Your edits are kept. Save again.';
const RELOAD_ERROR =
  'The look was saved, but could not be loaded again. Fixtures that were deleted elsewhere were left out.';
/** Long enough to make an edit before the answer comes, also on a busy computer */
const SLOW_MS = 300;

// What the layout last gave to the channel list, the 2D layout and the Stream Dock
const mockLatest: {
  state: SharedEditorState;
  canvas: React.ComponentProps<typeof LayoutCanvas>;
  dock: { handleSave: () => void };
} = {} as never;
jest.mock('../ChannelListEditor', () => function MockChannelList(props: { sharedState: SharedEditorState }) {
  mockLatest.state = props.sharedState;
  return <div data-testid="channel-list-editor" />;
});
jest.mock('../LayoutCanvas', () => function MockLayoutCanvas(props: typeof mockLatest.canvas) {
  mockLatest.canvas = props;
  return null;
});
jest.mock('@/contexts/StreamDockContext', () => {
  const streamDock = {
    registerLookEditorHandlers: (handlers: typeof mockLatest.dock) => (mockLatest.dock = handlers),
    registerColorPickerHandlers: jest.fn(),
    publishLookEditorState: jest.fn(),
    publishColorPickerState: jest.fn(),
  };
  return { useStreamDock: () => streamDock };
});
jest.mock('@/hooks/useMediaQuery', () => ({ useIsMobile: () => false }));
const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));

type Props = Partial<React.ComponentProps<typeof LookEditorLayout>>;

/** One fixture as it is sent, with the values of its channels 0, 1, ... */
const fx = (fixtureId: string, ...values: number[]) => ({
  fixtureId,
  channels: values.map((value, offset) => ({ offset, value })),
});
const F1 = fx('f1', 10, 20);
const F2 = fx('f2', 10, 20);

describe('LookEditorLayout save', () => {
  let server: FakeLookServer;
  let unexpectedErrors: unknown[][];
  let rerender: (props: Props) => void;
  const onClose = jest.fn();
  const onToggleMode = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    server = createFakeLookServer();
    unexpectedErrors = [];
    jest.spyOn(console, 'error').mockImplementation((...args) => {
      // Failed saves are logged on purpose
      if (args[0] !== 'Failed to save look:') unexpectedErrors.push(args);
    });
  });

  afterEach(() => {
    server.client.stop();
    jest.useRealTimers();
    jest.restoreAllMocks();
    expect(unexpectedErrors).toEqual([]);
  });

  /** Let pending replies and Apollo's delayed cache updates arrive. */
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 40)));
  const tree = (props: Props) => (
    <ApolloProvider client={server.client}>
      <LookEditorLayout lookId="look-1" mode="channels" onClose={onClose} onToggleMode={onToggleMode} {...props} />
    </ApolloProvider>
  );
  const renderEditor = async (props: Props = {}) => {
    const view = render(tree(props));
    rerender = (newProps) => view.rerender(tree(newProps));
    await screen.findByTestId('channel-list-editor');
    await settle();
  };
  const setMode = (mode: 'channels' | 'layout') => rerender({ mode });

  const state = () => mockLatest.state;
  const edit = (fixtureId: string, channel: number, value: number) =>
    act(() => state().onChannelValueChange(fixtureId, channel, value));
  const toggle = (fixtureId: string, channel: number, isActive: boolean) =>
    act(() => state().onToggleChannelActive(fixtureId, channel, isActive));
  const remove = (fixtureId: string) => act(() => state().onRemoveFixture(fixtureId));
  /** As the channel list adds a fixture: one value at a time */
  const addF3 = () => [0, 1].forEach((channel) => edit('f3', channel, 0));

  const saveButton = () => screen.getByTestId('look-editor-bottom-actions-save-button');
  const clickSave = (): void => {
    fireEvent.click(saveButton());
  };
  const pressDock = () => act(() => void mockLatest.dock.handleSave());
  const pressCmdS = () => {
    setMode('layout');
    fireEvent.keyDown(window, { key: 's', metaKey: true });
  };
  const click = (text: string) => fireEvent.click(screen.getByText(text));
  const clickInDialog = (name: 'save' | 'discard') =>
    fireEvent.click(screen.getAllByTestId(`unsaved-changes-${name}-button`)[0]);
  const saveInDialog = () => {
    click('Looks');
    clickInDialog('save');
  };
  const expectNoDialog = () => expect(screen.queryByTestId('unsaved-changes-modal')).not.toBeInTheDocument();

  /** Wait until `count` saves were sent, and the last one and its reload are done. */
  const waitForSaves = async (count: number) => {
    await waitFor(() => expect(server.updateCalls).toHaveLength(count));
    await waitFor(() => expect(saveButton()).not.toHaveTextContent('Saving'));
    await settle();
  };
  const save = async (saveIt = clickSave) => {
    const count = server.updateCalls.length + 1;
    saveIt();
    await waitForSaves(count);
  };
  const WAYS: Array<[string, () => void]> = [
    ['bottom bar', clickSave],
    ['2D Layout button', () => {
      setMode('layout');
      fireEvent.click(screen.getByTitle('Save changes (Cmd+S)'));
    }],
    ['Cmd+S', pressCmdS],
    ['Stream Dock', pressDock],
    ['shared with the channel list', () => act(() => void state().onSave())],
    ['dialog', saveInDialog],
  ];

  /** The data of one save must be exactly these fixtures. */
  const expectSent = (call: number, ...fixtureValues: object[]) =>
    expect(server.updateCalls[call]).toEqual({ id: 'look-1', input: { fixtureValues } });
  const MESSAGES = ['look-editor-bottom-actions-save-message', 'look-save-message'];
  const expectMessage = (text: string, role: 'alert' | 'status' = 'alert') =>
    MESSAGES.forEach((testId) => {
      expect(screen.getByTestId(testId).textContent).toBe(text);
      expect(screen.getByTestId(testId)).toHaveAttribute('role', role);
    });
  const expectNoMessage = () =>
    MESSAGES.forEach((testId) => expect(screen.queryByTestId(testId)).not.toBeInTheDocument());

  /** Edits, and what a save with only this edit sends */
  const EDITS: Array<[string, () => void, object[]]> = [
    ['a value', () => edit('f1', 0, 99), [fx('f1', 99, 20), F2]],
    ['a value of 0', () => edit('f1', 0, 0), [fx('f1', 0, 20), F2]],
    ['a removal', () => remove('f1'), [F2]],
    ['a removal of everything', () => ['f1', 'f2'].forEach(remove), []],
    ['a pending add', addF3, [F1, F2, fx('f3', 0, 0)]],
    ['a switch', () => toggle('f1', 1, false), [fx('f1', 10), F2]],
  ];

  // Only normal saves. This block also passes with the components on main.
  describe('same as main', () => {
    it.each(WAYS)('sends the same data: %s', async (_name, saveIt) => {
      await renderEditor();
      edit('f1', 0, 99);
      await save(saveIt);
      expectSent(0, fx('f1', 99, 20), F2);
      expectNoMessage();
    });

    it.each(EDITS)('the dialog sends %s and closes', async (_name, makeEdit, fixtures) => {
      await renderEditor();
      makeEdit();
      await save(saveInDialog);
      expectSent(0, ...fixtures);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(state().isDirty).toBe(false);
      expectNoMessage();
    });

    it('the dialog closes although the reload is slow', async () => {
      await renderEditor();
      addF3();
      remove('f1');
      server.getLookDelayMs = SLOW_MS;
      await save(saveInDialog);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('undo and redo work before a save, and are empty after it', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      act(() => state().onUndo());
      expect(state().channelValues.get('f1')).toEqual([10, 20]);
      act(() => state().onRedo());
      await save();
      expectSent(0, fx('f1', 99, 20), F2);
      expect([state().canUndo, state().canRedo, state().isDirty]).toEqual([false, false, false]);
      expect(state().channelValues.get('f1')).toEqual([99, 20]);
    });

    it.each([
      ['discard', [10, 20]],
      ['save', [99, 20]],
    ] as const)('the dialog can %s, then switch to the 2D Layout', async (button, values) => {
      await renderEditor();
      edit('f1', 0, 99);
      click('2D Layout');
      clickInDialog(button);
      await waitFor(() => expect(onToggleMode).toHaveBeenCalledTimes(1));
      setMode('layout');
      await settle();
      expect(mockLatest.canvas.fixtureValues.get('f1')).toEqual(values);
      expect(screen.getByTitle('Undo')).toBeDisabled();
      expect(saveButton()).toBeDisabled();
    });

    it.each([
      ['a look', []],
      ['an empty look', ['f1', 'f2']],
    ])('goes back to the player after a save of %s', async (_name, gone) => {
      gone.forEach(server.removeFromLook);
      await renderEditor({ fromPlayer: true, cueListId: 'list-1', returnCueNumber: '2' });
      await save(pressDock);
      expect(mockPush).toHaveBeenCalledWith('/cue-lists/list-1?highlightCue=2');
    });

    it('the dialog leaves when there is no look any more', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      const query = { query: GET_LOOK, variables: { id: 'look-1' } };
      act(() => void server.client.writeQuery({ ...query, data: { look: null } }));
      await settle();
      saveInDialog();
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(server.updateCalls).toHaveLength(0);
    });
  });

  describe('a fixture that was deleted elsewhere', () => {
    it.each(WAYS)('is left out, with a notice: %s', async (_name, saveIt) => {
      await renderEditor();
      edit('f1', 0, 99);
      addF3();
      toggle('f1', 1, false); // last: an added fixture resets the switches, as on main
      server.deleteFixture('f2');
      await save(saveIt);
      expectSent(0, fx('f1', 99), fx('f3', 0, 0));
      expectMessage(NOTICE, 'status');
      expectNoDialog();
      expect(onClose).not.toHaveBeenCalled();

      // It is gone, nothing is left to undo or save, and Back asks nothing
      setMode('layout');
      await settle();
      expect(mockLatest.canvas.fixtures.map(({ id }) => id)).toEqual(['f1', 'f3']);
      expect(screen.getByTitle('Undo')).toBeDisabled();
      expect(saveButton()).toBeDisabled();
      click('Looks');
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('lets the dialog switch editors only with a second press', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      server.deleteFixture('f2');
      click('2D Layout');
      await save(() => clickInDialog('save'));
      expect(onToggleMode).not.toHaveBeenCalled();
      click('2D Layout');
      expectNoDialog();
      expect(onToggleMode).toHaveBeenCalledTimes(1);
    });

    it('does not go back to the player, so that the notice can be read', async () => {
      await renderEditor({ fromPlayer: true, cueListId: 'list-1' });
      server.deleteFixture('f2');
      await save(pressDock);
      expectMessage(NOTICE, 'status');
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('is left out with a notice as a pending add, and then forgotten', async () => {
      await renderEditor();
      addF3();
      server.deleteFixture('f3');
      await save();
      expectSent(0, F1, F2);
      expectMessage(NOTICE, 'status');
      edit('f1', 0, 99);
      await save();
      expectSent(1, fx('f1', 99, 20), F2);
      expectNoMessage();
    });

    it('is sent again when its deletion was undone; one removed here does not come back', async () => {
      await renderEditor();
      remove('f1');
      edit('f2', 0, 5);
      server.deleteFixturesOnNextUpdate(['f2']);
      await save();
      server.restoreToLook('f2');
      await save();
      edit('f2', 0, 6);
      await save();
      expectSent(1, fx('f2', 5, 20));
      expectSent(2, fx('f2', 6, 20));
    });

    it('and all others too: no values are sent, so nothing gets lost on the server', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      ['f1', 'f2'].forEach(server.deleteFixture);
      server.restoreToLook('f4');
      await save();
      expect(server.updateCalls[0].input).toEqual({});
      expectMessage(NOTICE, 'status');
      expect(state().channelValues).toEqual(new Map([['f4', [33, 0]]]));
    });

    it('and the only other one was removed here: the look is emptied and stays empty', async () => {
      await renderEditor();
      remove('f1');
      server.deleteFixture('f2');
      await save();
      await save(pressDock);
      expectSent(0);
      expectSent(1);
    });
  });

  describe('a save that fails', () => {
    const renderAndEdit = async () => {
      await renderEditor();
      edit('f1', 0, 99);
      remove('f2');
      addF3();
      toggle('f1', 1, false);
    };
    const ALL_EDITS = [fx('f1', 99), fx('f3', 0, 0)];

    it.each([
      ['Permission denied', 'Permission denied', clickSave],
      ['Permission denied', 'Permission denied', saveInDialog],
      [GO_FOREIGN_KEY_ERROR, DELETED_ERROR, clickSave],
      [GO_FOREIGN_KEY_ERROR, DELETED_ERROR, saveInDialog],
    ])('loses no edit and stays in the editor: %s', async (serverText, text, saveIt) => {
      await renderAndEdit();
      server.nextUpdateError = serverText;
      await save(saveIt);
      expectMessage(text);
      expectNoDialog();
      expect([state().saveStatus, state().isDirty, state().canUndo]).toEqual(['error', true, true]);
      expect(state().channelValues.get('f1')).toEqual([99, 20]);
      expect(state().activeChannels.get('f1')).toEqual(new Set([0]));
      expect(state().removedFixtureIds).toEqual(new Set(['f2']));

      await save();
      expectSent(1, ...ALL_EDITS);
      expectNoMessage();
      expect(state().isDirty).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
    });

    it('leaves out a fixture that was deleted after the check, when saving again', async () => {
      await renderAndEdit();
      server.deleteFixturesOnNextUpdate(['f3']);
      await save();
      expectSent(0, ...ALL_EDITS);
      expectMessage(DELETED_ERROR);
      await save();
      expectSent(1, fx('f1', 99));
      expectMessage(NOTICE, 'status');
    });
  });

  describe('the check', () => {
    it('asks the network once for every save, and changes no cached data', async () => {
      await renderEditor();
      const before = server.client.extract();
      edit('f1', 0, 99);
      server.addFixture('f5');
      server.updateDelayMs = SLOW_MS;
      clickSave();
      await waitFor(() => expect(server.counts.fixtureIds).toBe(1));
      await settle();
      expect(server.client.extract()).toEqual(before);
      expect(server.updateCalls).toHaveLength(0); // still before the save's answer
      await waitForSaves(1);
      edit('f1', 0, 98);
      await save();
      expect(server.counts.fixtureIds).toBe(2);
    });

    it.each(['failFixtureIdQuery', 'nullProject'] as const)('sends everything when it fails: %s', async (failure) => {
      await renderEditor();
      edit('f1', 0, 99);
      addF3();
      server[failure] = true;
      await save();
      expectSent(0, fx('f1', 99, 20), F2, fx('f3', 0, 0));
      expectNoMessage();
      expect(state().isDirty).toBe(false);
    });
  });

  describe('while a save runs', () => {
    const PHASES = ['check', 'save', 'reload'] as const;
    type Phase = (typeof PHASES)[number];

    /** Start a save, make the change in the middle of the phase, and let the save end. */
    const changeDuring = async (phase: Phase, change: () => void, saveIt = clickSave) => {
      if (phase === 'check') server.fixtureIdsDelayMs = SLOW_MS;
      if (phase === 'save') server.updateDelayMs = SLOW_MS;
      if (phase === 'reload') server.getLookDelayMs = SLOW_MS;
      saveIt();
      if (phase === 'save') await waitFor(() => expect(server.counts.fixtureIds).toBe(1));
      if (phase === 'reload') await waitFor(() => expect(server.updateCalls).toHaveLength(1));
      await settle();
      change();
      // Otherwise the change came too late and proves nothing
      expect(server.counts.fixtureIds).toBe(phase === 'check' ? 0 : 1);
      expect(server.updateCalls).toHaveLength(phase === 'reload' ? 1 : 0);
      expect(saveButton()).toHaveTextContent('Saving');
      server.fixtureIdsDelayMs = server.updateDelayMs = server.getLookDelayMs = 0;
      await waitForSaves(1);
    };

    const KEPT = EDITS.filter(([name]) => name !== 'a switch');
    it.each(
      PHASES.flatMap((phase) => KEPT.map(([name, makeEdit, fixtures]) => ({ phase, name, makeEdit, fixtures })))
    )('$name during the $phase is kept', async ({ phase, makeEdit, fixtures }) => {
      await renderEditor();
      await changeDuring(phase, makeEdit, pressDock);
      if (phase === 'check') {
        expectSent(0, ...fixtures);
      } else {
        expectSent(0, F1, F2);
        expect(state().isDirty).toBe(true);
        await save();
        expectSent(1, ...fixtures);
      }
      expect(state().isDirty).toBe(false);
      expectNoMessage();
    });

    it('a newer edit keeps the dialog from closing the editor, and can be undone', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      await changeDuring('save', () => edit('f1', 1, 5), saveInDialog);
      expectNoDialog();
      expect(onClose).not.toHaveBeenCalled();
      expect(state().channelValues.get('f1')).toEqual([99, 5]);
      act(() => state().onUndo());
      expect(state().channelValues.get('f1')).not.toEqual([99, 5]);
    });

    describe('after a newer edit, Discard goes back to the server and clears "unsaved"', () => {
      const discard = async () => {
        click('Looks');
        clickInDialog('discard');
        await settle();
      };

      it.each([
        ['a fixture was deleted elsewhere', () => server.deleteFixture('f2'), ['f1']],
        ['a fixture was added here', addF3, ['f1', 'f2', 'f3']],
        ['a switch was turned off', () => toggle('f1', 1, false), ['f1', 'f2']],
      ])('%s', async (_name, arrange, ids) => {
        await renderEditor();
        edit('f1', 0, 99);
        arrange();
        await changeDuring('save', () => edit('f1', 0, 5));
        expect(state().isDirty).toBe(true);
        await discard();
        expect(Array.from(state().channelValues.keys())).toEqual(ids);
        expect(state().channelValues.get('f1')![0]).toBe(99);
        expect(state().isDirty).toBe(false);

        // A switch still counts as an edit
        toggle('f1', 0, false);
        expect(state().isDirty).toBe(true);
      });

      it('after a failed reload too', async () => {
        await renderEditor();
        toggle('f1', 1, false);
        server.failNextGetLook = true;
        await save();
        expectMessage(RELOAD_ERROR);
        edit('f1', 0, 5);
        await discard();
        expect(state().channelValues.get('f1')).toEqual([10, 20]);
        expect(state().isDirty).toBe(false);
      });
    });

    describe('fixtures that were removed before do not come back', () => {
      const removeAll = () => ['f1', 'f2'].forEach(remove);
      const removeAllAndAddF3 = () => {
        removeAll();
        addF3();
      };
      const editF3 = () => edit('f3', 0, 7);
      const removeF2 = () => remove('f2');
      const restoreF1 = () =>
        act(() => {
          state().onUnremoveFixture('f1');
          [10, 20].forEach((value, channel) => state().onChannelValueChangeNoUndo('f1', channel, value));
        });

      it.each(
        (['save', 'reload'] as const).flatMap((phase) => [
          { phase, name: 'all, then add', before: removeAll, during: addF3, next: [fx('f3', 0, 0)] },
          { phase, name: 'all, add, then edit', before: removeAllAndAddF3, during: editF3, next: [fx('f3', 7, 0)] },
          { phase, name: 'one, then the last', before: () => remove('f1'), during: removeF2, next: [] },
          { phase, name: 'all, then undo one', before: removeAll, during: restoreF1, next: [F1] },
        ])
      )('$name during the $phase', async ({ phase, before, during, next }) => {
        await renderEditor();
        before();
        await changeDuring(phase, during);
        await save();
        expectSent(1, ...next);
        expectNoMessage();
      });

      it('after a failed reload', async () => {
        await renderEditor();
        removeAll();
        server.failNextGetLook = true;
        await save();
        expectMessage(RELOAD_ERROR);
        addF3();
        await save();
        expectSent(0);
        expectSent(1, fx('f3', 0, 0));
      });

      it('after Discard', async () => {
        await renderEditor();
        remove('f1');
        click('Looks');
        clickInDialog('discard');
        await settle();
        await changeDuring('save', () => edit('f2', 0, 7), pressDock);
        await save();
        expectSent(1, fx('f2', 7, 20));
      });
    });

    it.each(PHASES)('a switch and paste do nothing during the %s', async (phase) => {
      await renderEditor();
      edit('f1', 0, 99);
      setMode('layout');
      const select = (id: string) => act(() => mockLatest.canvas.onSelectionChange!(new Set([id])));
      const flip = () => fireEvent.click(screen.getAllByRole('checkbox')[1]);
      const isOn = () => (screen.getAllByRole('checkbox')[1] as HTMLInputElement).checked;
      const paste = () => act(() => mockLatest.canvas.onPaste!());
      const f2Values = () => mockLatest.canvas.fixtureValues.get('f2');
      select('f1');
      act(() => mockLatest.canvas.onCopy!());
      select('f2');
      await changeDuring(phase, () => {
        flip();
        paste();
        expect([isOn(), f2Values()]).toEqual([true, [10, 20]]);
      });
      expectSent(0, fx('f1', 99, 20), F2);
      expect(saveButton()).toBeDisabled();

      paste();
      flip();
      expect([isOn(), f2Values()]).toEqual([false, [99, 20]]);
      await save();
      expectSent(1, fx('f1', 99, 20), fx('f2', 99));
    });

    it.each([
      ['Cmd+S', pressCmdS],
      ['Stream Dock', pressDock],
      ['bottom bar', clickSave],
    ])('a second save does nothing: %s', async (_name, saveIt) => {
      await renderEditor();
      edit('f1', 0, 99);
      saveIt();
      saveIt();
      await waitForSaves(1);
      expect(server.updateCalls).toHaveLength(1);
      expect(server.counts.fixtureIds).toBe(1);
    });

    it('another look that is opened during the check does not change what is sent', async () => {
      await renderEditor();
      const { look } = server.client.readQuery({ query: GET_LOOK, variables: { id: 'look-1' } });
      const { fixture, ...f1Value } = look.fixtureValues[0];
      const fixtureValues = [{ ...f1Value, id: 'other', fixture: { ...fixture, id: 'f3' } }];
      const query = { query: GET_LOOK, variables: { id: 'look-2' } };
      server.client.writeQuery({ ...query, data: { look: { ...look, id: 'look-2', fixtureValues } } });
      edit('f1', 0, 99);
      await changeDuring('check', () => rerender({ lookId: 'look-2' }));
      expectSent(0, fx('f1', 99, 20), F2);
    });

    it('a switch of a fixture that this save added works afterwards', async () => {
      await renderEditor();
      addF3();
      await changeDuring('save', () => edit('f1', 0, 99));
      toggle('f3', 1, false);
      await save();
      expectSent(1, fx('f1', 99, 20), F2, fx('f3', 0));
    });

    it('a switch of a fixture that someone else added meanwhile works afterwards', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      await changeDuring('reload', () => {
        edit('f1', 0, 98);
        server.restoreToLook('f4');
      });
      toggle('f4', 0, false);
      await save();
      expectSent(1, fx('f1', 98, 20), F2, fx('f4'));
    });

    describe.each([
      ['off and on again', false],
      ['on and off again', true],
    ])('a switch turned %s is an edit', (_name, isOn) => {
      const [before, after] = isOn ? [fx('f1', 10), fx('f1', 10, 0)] : [fx('f1', 10, 0), fx('f1', 10)];
      beforeEach(async () => {
        await renderEditor();
        // Off counts as 0, so with 0 only the switch can be the reason for "unsaved"
        edit('f1', 1, 0);
        toggle('f1', 1, !isOn);
        await save();
        server.updateCalls.length = 0;
        server.counts.fixtureIds = 0;
        toggle('f1', 1, isOn);
      });
      const turnBack = async () => {
        expectSent(0, after, F2);
        expect(state().isDirty).toBe(false);
        toggle('f1', 1, !isOn);
        expect(state().isDirty).toBe(true);
        await save();
        expectSent(1, before, F2);
      };

      it('after a failed reload', async () => {
        server.failNextGetLook = true;
        await save();
        expectMessage(RELOAD_ERROR);
        await turnBack();
      });

      it('after newer edits', async () => {
        await changeDuring('save', () => edit('f2', 0, 11));
        edit('f2', 0, 10);
        await turnBack();
      });
    });
  });

  describe('the message', () => {
    const failSave = async () => {
      await renderEditor();
      edit('f1', 0, 99);
      server.nextUpdateError = 'Permission denied';
      await save();
      expectMessage('Permission denied');
    };

    it('tells that the save worked when only the reload failed, and keeps the edits', async () => {
      await renderEditor();
      edit('f1', 0, 99);
      server.failNextGetLook = true;
      server.deleteFixture('f2');
      await save();
      expectSent(0, fx('f1', 99, 20));
      expectMessage(RELOAD_ERROR);
      expect([state().saveStatus, state().canUndo]).toEqual(['error', true]);
      expect(state().channelValues.get('f1')).toEqual([99, 20]);
    });

    it.each([0, 1])('shows in both modes; each row can be dismissed, which changes no edit: %s', async (row) => {
      await failSave();
      setMode('layout');
      expectMessage('Permission denied');
      fireEvent.click(screen.getAllByLabelText('Dismiss save message')[row]);
      setMode('channels');
      expectNoMessage();
      expect(state().channelValues.get('f1')).toEqual([99, 20]);
    });

    it('gets its own free space under the content on phones, until it is dismissed', async () => {
      await failSave();
      const content = () => screen.getByTestId('look-editor-content');
      expect(content()).toHaveClass('pb-64', 'md:pb-0');
      expect(content()).not.toHaveClass('pb-36');
      fireEvent.click(screen.getAllByLabelText('Dismiss save message')[0]);
      expect(content()).toHaveClass('pb-36', 'md:pb-0');
      expect(content()).not.toHaveClass('pb-64');
    });

    it('goes away on Discard', async () => {
      await failSave();
      click('Looks');
      clickInDialog('discard');
      expectNoMessage();
    });

    it('goes away when the next save starts', async () => {
      await failSave();
      clickSave();
      expectNoMessage();
      await waitForSaves(2);
    });

    it('stays after the Error state ends', async () => {
      jest.useFakeTimers();
      render(tree({}));
      await act(() => jest.advanceTimersByTimeAsync(100));
      edit('f1', 0, 99);
      server.nextUpdateError = 'Permission denied';
      clickSave();
      await act(() => jest.advanceTimersByTimeAsync(100));
      expect(state().saveStatus).toBe('error');
      await act(() => jest.advanceTimersByTimeAsync(4000));
      expect(state().saveStatus).toBe('idle');
      expectMessage('Permission denied');
    });
  });
});
