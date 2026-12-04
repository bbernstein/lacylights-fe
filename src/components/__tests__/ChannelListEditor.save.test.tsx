import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApolloProvider } from '@apollo/client';
import ChannelListEditor from '../ChannelListEditor';
import LookEditorLayout from '../LookEditorLayout';
import type LayoutCanvas from '../LayoutCanvas';
import { GET_LOOK } from '@/graphql/looks';
import { createFakeLookServer, FakeLookServer, GO_FOREIGN_KEY_ERROR } from '@/test-utils/fakeLookServer';

const NOTICE = 'Some fixtures were deleted elsewhere, so they were left out of this save.';
const DELETED_ERROR =
  'The look was not saved: a fixture may have been deleted elsewhere. Your edits are kept. Save again.';
/** Long enough to make an edit before the answer comes, also on a busy computer */
const SLOW_MS = 300;
const LIST_MESSAGE = 'channel-list-save-message';
const PARENT_MESSAGE = 'look-save-message';

const mockCanvas: { props: React.ComponentProps<typeof LayoutCanvas> } = {} as never;
jest.mock('../LayoutCanvas', () => function MockLayoutCanvas(props: typeof mockCanvas.props) {
  mockCanvas.props = props;
  return null;
});
jest.mock('@/hooks/useCurrentActiveLook', () => ({ useCurrentActiveLook: () => ({ currentActiveLook: null }) }));
jest.mock('@/hooks/useMediaQuery', () => ({ useIsMobile: () => false }));
jest.mock('@/contexts/StreamDockContext', () => {
  const streamDock = {
    registerLookEditorHandlers: jest.fn(),
    registerColorPickerHandlers: jest.fn(),
    publishLookEditorState: jest.fn(),
    publishColorPickerState: jest.fn(),
  };
  return { useStreamDock: () => streamDock };
});

type Props = Partial<React.ComponentProps<typeof LookEditorLayout>>;

/** One fixture as it is sent, with the values of its channels 0, 1, ... */
const fx = (fixtureId: string, ...values: number[]) => ({
  fixtureId,
  channels: values.map((value, offset) => ({ offset, value })),
});
const F1 = fx('f1', 10, 20);
const F2 = fx('f2', 10, 20);
const F3 = fx('f3', 0, 0);

describe('ChannelListEditor save, inside the real LookEditorLayout', () => {
  let server: FakeLookServer;
  let unexpectedErrors: unknown[][];
  let view: ReturnType<typeof render>;
  const onClose = jest.fn();
  const onToggleMode = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    server = createFakeLookServer();
    unexpectedErrors = [];
    jest.spyOn(console, 'error').mockImplementation((...args) => {
      // Failed saves of the parent are logged on purpose
      if (args[0] !== 'Failed to save look:') unexpectedErrors.push(args);
    });
  });

  afterEach(() => {
    server.client.stop();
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
  const renderEditor = async (editor = tree) => {
    view = render(editor({}));
    await waitFor(() => expect(nameInput()).toHaveValue('Test Look'));
    await settle();
    fireEvent.click(screen.getAllByTitle('Expand channel sliders')[0]); // f1
  };
  const setMode = async (mode: 'channels' | 'layout') => {
    view.rerender(tree({ mode }));
    await settle();
  };

  const click = (text: string) => fireEvent.click(screen.getByText(text));
  const clickInDialog = (name: 'save' | 'discard') =>
    fireEvent.click(screen.getAllByTestId(`unsaved-changes-${name}-button`)[0]);
  const nameInput = () => screen.getByLabelText('Look Name *');
  const descriptionInput = () => screen.getByLabelText('Description');
  const setText = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
  const rename = () => setText(nameInput(), 'New name');
  const describeLook = () => setText(descriptionInput(), 'New text');

  // Only f1 is open, so these are its channels
  const f1Input = (channel: number) => screen.getAllByRole('spinbutton')[channel];
  const f1Switch = (channel: number) => screen.getAllByRole('checkbox')[channel] as HTMLInputElement;
  const setF1 = (channel: number, value: number) => setText(f1Input(channel), String(value));
  /** The row of f2, which is closed: "10,20", or "10,(20)" if channel 1 is off */
  const f2Values = () => screen.getByText('Values:').parentElement!.textContent!.replace('Values:', '');

  /** The fixtures in the list, from top to bottom */
  const rows = () =>
    screen
      .queryAllByRole('heading', { level: 4 })
      .map((heading) => /^Fixture (f\d)/.exec(heading.textContent ?? '')?.[1])
      .filter(Boolean);
  const remove = (fixtureId: string) =>
    fireEvent.click(screen.getAllByTitle('Remove from look')[rows().indexOf(fixtureId)]);
  const addF3 = () => {
    click('Add Fixtures');
    fireEvent.click(screen.getByRole('checkbox', { name: /Fixture f3/ }));
    click('Add (1)');
  };
  const undo = () => fireEvent.click(screen.getByTitle('Undo (Cmd+Z)'));
  const redo = () => fireEvent.click(screen.getByTitle('Redo (Cmd+Shift+Z)'));

  const listButton = () => document.querySelector('form button[type="submit"]') as HTMLButtonElement;
  const parentButton = () => screen.getByTestId('look-editor-bottom-actions-save-button');
  const submit = () => fireEvent.submit(document.querySelector('form')!);
  const clickListSave = () => fireEvent.click(listButton());
  const clickParentSave = () => fireEvent.click(parentButton());
  const WAYS: Array<[string, () => void]> = [
    ['Save Changes', clickListSave],
    ['Enter', submit],
  ];

  /** Wait until `count` saves were sent, and the last one and its reload are done. */
  const waitForSaves = async (count: number) => {
    await waitFor(() => expect(server.updateCalls).toHaveLength(count));
    await waitFor(() => expect(listButton()).not.toHaveTextContent('Saving'));
    await waitFor(() => expect(parentButton()).not.toHaveTextContent('Saving'));
    await settle();
  };
  const save = async (saveIt: () => void = clickListSave) => {
    const count = server.updateCalls.length + 1;
    saveIt();
    await waitForSaves(count);
  };
  const saveInParent = () => save(clickParentSave);

  type Texts = { name?: string; description?: string };
  const expectInput = (call: number, input: object) =>
    expect(server.updateCalls[call]).toEqual({ id: 'look-1', input });
  /** The data of one list save must be exactly this. */
  const expectSent = (call: number, fixtureValues: object[], texts: Texts = {}) =>
    expectInput(call, { name: 'Test Look', description: 'Test description', ...texts, fixtureValues });
  const expectMessage = (text: string, role: 'alert' | 'status' = 'alert', testId = LIST_MESSAGE) => {
    expect(screen.getByTestId(testId).textContent).toBe(text);
    expect(screen.getByTestId(testId)).toHaveAttribute('role', role);
  };
  const expectNoMessage = (testId = LIST_MESSAGE) => {
    expect(screen.queryByTestId(testId)).not.toBeInTheDocument();
    // This banner is for sort and reorder errors only
    expect(screen.queryByText('Error updating look')).not.toBeInTheDocument();
  };
  const isUnsaved = () => screen.queryByText('Unsaved changes') !== null;

  type Edit = { name: string; makeEdit: () => void; fixtures?: object[]; texts?: Texts };
  /** Edits, and what a list save with only this edit sends */
  const EDITS: Edit[] = [
    { name: 'a value', makeEdit: () => setF1(0, 99), fixtures: [fx('f1', 99, 20), F2] },
    { name: 'a value of 0', makeEdit: () => setF1(0, 0), fixtures: [fx('f1', 0, 20), F2] },
    { name: 'a removal', makeEdit: () => remove('f2'), fixtures: [F1] },
    { name: 'a pending add', makeEdit: addF3, fixtures: [F1, F2, F3] },
    { name: 'a name', makeEdit: rename, texts: { name: 'New name' } },
    { name: 'a description', makeEdit: describeLook, texts: { description: 'New text' } },
  ];
  const removeAll = () => ['f1', 'f2'].forEach(remove);

  // Only normal saves. This block also passes with the components on main.
  describe('same as main', () => {
    it.each([
      ...WAYS.flatMap(([way, saveIt]) => EDITS.map((edit) => ({ way, saveIt, ...edit }))),
      { way: 'Save Changes', saveIt: clickListSave, name: 'a switch', makeEdit: () => fireEvent.click(f1Switch(1)),
        fixtures: [fx('f1', 10), F2] },
      { way: 'Save Changes', saveIt: clickListSave, name: 'no description',
        makeEdit: () => setText(descriptionInput(), ''), texts: { description: undefined } },
      { way: 'Save Changes', saveIt: clickListSave, name: 'a removal of everything', makeEdit: removeAll,
        fixtures: [] },
    ] as Array<Edit & { way: string; saveIt: () => void }>)('$way sends $name and stays', async (edit) => {
      await renderEditor();
      edit.makeEdit();
      await save(edit.saveIt);
      expectSent(0, edit.fixtures ?? [F1, F2], edit.texts);
      expectNoMessage();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('undo and redo work before and after a save', async () => {
      await renderEditor();
      setF1(0, 99);
      undo();
      expect(f1Input(0)).toHaveValue(10);
      redo();
      await save();
      expectSent(0, [fx('f1', 99, 20), F2]);
      expect(isUnsaved()).toBe(false);
      undo();
      expect(f1Input(0)).toHaveValue(10);
      await save();
      expectSent(1, [F1, F2]);
    });

    it.each([
      ['before a save', false, 10],
      ['after a save', true, 99],
    ])('Discard and switching to the 2D Layout and back: %s', async (_name, saveFirst, value) => {
      await renderEditor();
      setF1(0, 99);
      if (saveFirst) await save();
      setF1(1, 55);
      click('2D Layout');
      clickInDialog('discard');
      expect(onToggleMode).toHaveBeenCalledTimes(1);
      await setMode('layout');
      expect(mockCanvas.props.fixtureValues.get('f1')).toEqual([value, 20]);
      await setMode('channels');
      expect(screen.getAllByText('Values:')[0].parentElement).toHaveTextContent(`Values:${value},20`);
    });

    it('a list save and then a parent save, and the reverse', async () => {
      await renderEditor();
      rename();
      setF1(0, 99);
      await save();
      setF1(1, 55);
      await saveInParent();
      setF1(0, 98);
      describeLook();
      await save();
      expectSent(0, [fx('f1', 99, 20), F2], { name: 'New name' });
      expectInput(1, { fixtureValues: [fx('f1', 99, 55), F2] });
      expectSent(2, [fx('f1', 98, 55), F2], { name: 'New name', description: 'New text' });
      expectNoMessage();
      expectNoMessage(PARENT_MESSAGE);
    });

    it('a list save and then a parent save: a removal and a pending add stay as they were saved', async () => {
      await renderEditor();
      remove('f2');
      addF3();
      await save();
      expect(rows()).toEqual(['f1', 'f3']);
      setF1(0, 99);
      await saveInParent();
      expectInput(1, { fixtureValues: [fx('f1', 99, 20), F3] });
      expect([rows(), isUnsaved()]).toEqual([['f1', 'f3'], false]);
    });
  });

  it.each([
    ['list', clickListSave, (call: number) => expectSent(call, [F3])],
    ['parent', clickParentSave, (call: number) => expectInput(call, { fixtureValues: [F3] })],
  ])('removed fixtures do not come back: everything removed, list save, add, %s save', async (_name, saveIt, expectF3) => {
    await renderEditor();
    removeAll();
    await save();
    addF3();
    await save(saveIt);
    expectSent(0, []);
    expectF3(1);
  });

  describe('a fixture that was deleted elsewhere', () => {
    it.each(WAYS)('is left out, with a notice, and all other edits are sent: %s', async (_name, saveIt) => {
      await renderEditor();
      rename();
      describeLook();
      setF1(0, 99);
      addF3();
      fireEvent.click(f1Switch(1)); // last: an added fixture resets the switches, as on main
      server.deleteFixture('f2');
      await save(saveIt);
      expectSent(0, [fx('f1', 99), F3], { name: 'New name', description: 'New text' });
      expectMessage(NOTICE, 'status');
      expect(rows()).toEqual(['f1', 'f3']);
      // Only the editor that saved shows the message
      expectNoMessage(PARENT_MESSAGE);

      await save();
      expectSent(1, [fx('f1', 99), F3], { name: 'New name', description: 'New text' });
      expectNoMessage();
    });

    it('does not change the order of the others', async () => {
      await renderEditor();
      addF3();
      server.deleteFixture('f1');
      await save();
      expectSent(0, [F2, F3]);
    });

    it('is left out of every list save as a pending add, and stays visible until it is removed', async () => {
      await renderEditor();
      addF3();
      server.deleteFixture('f3');
      for (const call of [0, 1]) {
        await save();
        expectSent(call, [F1, F2]);
        expectMessage(NOTICE, 'status');
        expect(rows()).toEqual(['f1', 'f2', 'f3']);
      }
      remove('f3');
      await save();
      expectSent(2, [F1, F2]);
      expectNoMessage();
    });

    it('is left out with a notice by one parent save as a pending add, and the list still shows it', async () => {
      await renderEditor();
      addF3();
      server.deleteFixture('f3');
      await saveInParent();
      expectInput(0, { fixtureValues: [F1, F2] });
      expectMessage(NOTICE, 'status', PARENT_MESSAGE);
      setF1(0, 99);
      await saveInParent();
      expectInput(1, { fixtureValues: [fx('f1', 99, 20), F2] });
      expectNoMessage(PARENT_MESSAGE);
      expect(rows()).toEqual(['f1', 'f2', 'f3']);
    });

    it('is sent again when its deletion was undone', async () => {
      await renderEditor();
      addF3();
      server.deleteFixture('f3');
      await save();
      server.addFixture('f3');
      await save();
      expectSent(1, [F1, F2, F3]);
      expectNoMessage();
      expect(rows()).toEqual(['f1', 'f2', 'f3']);
    });

    it('and all others too: no values are sent, so nothing gets lost on the server', async () => {
      await renderEditor();
      rename();
      setF1(0, 99);
      ['f1', 'f2'].forEach(server.deleteFixture);
      server.restoreToLook('f4');
      await save();
      expectInput(0, { name: 'New name', description: 'Test description' });
      expectMessage(NOTICE, 'status');
      expect(rows()).toEqual(['f4']);
      expect(f2Values()).toBe('33,(0)'); // the only row
    });

    it('and the only other one was removed here: the look is emptied and stays empty', async () => {
      await renderEditor();
      remove('f1');
      server.deleteFixture('f2');
      await save();
      await save();
      expectSent(0, []);
      expectSent(1, []);
      expect(rows()).toEqual([]);
    });

    describe('after the save', () => {
      beforeEach(async () => {
        await renderEditor();
        setF1(0, 99);
        server.deleteFixture('f2');
        await save();
      });

      it('undo and redo still work, and no save sends the deleted fixture', async () => {
        undo();
        expect(f1Input(0)).toHaveValue(10);
        redo();
        expect(f1Input(0)).toHaveValue(99);
        undo();
        await save();
        expectSent(1, [F1]);
        // The parent still holds its values, so a parent save tells once more
        setF1(1, 55);
        await saveInParent();
        expectInput(2, { fixtureValues: [fx('f1', 10, 55)] });
        expectMessage(NOTICE, 'status', PARENT_MESSAGE);
        expect(isUnsaved()).toBe(false);
      });

      it.each([
        ['switching', false],
        ['Discard and switching', true],
      ])('%s: the other editor does not show it, and the message is gone', async (_name, edit) => {
        if (edit) {
          setF1(1, 55);
          click('2D Layout');
          clickInDialog('discard');
        }
        await setMode('layout');
        expect(mockCanvas.props.fixtures.map(({ id }) => id)).toEqual(['f1']);
        expect(mockCanvas.props.fixtureValues.get('f1')).toEqual([99, 20]);
        await setMode('channels');
        expect(rows()).toEqual(['f1']);
        expectNoMessage();
        await save();
        expectSent(1, [fx('f1', 99, 20)]);
      });
    });
  });

  describe('a save that fails', () => {
    const makeEdits = () => {
      rename();
      describeLook();
      setF1(0, 99);
      remove('f2');
      addF3();
      fireEvent.click(f1Switch(1));
    };
    const ALL_EDITS = [fx('f1', 99), F3];
    const TEXTS = { name: 'New name', description: 'New text' };
    const expectAllKept = () => {
      expect(rows()).toEqual(['f1', 'f3']);
      expect(nameInput()).toHaveValue('New name');
      expect(descriptionInput()).toHaveValue('New text');
      expect(f1Input(0)).toHaveValue(99);
      expect([f1Switch(0).checked, f1Switch(1).checked]).toEqual([true, false]);
      expect(isUnsaved()).toBe(true);
    };

    it.each([
      ['Permission denied', 'Permission denied'],
      [GO_FOREIGN_KEY_ERROR, DELETED_ERROR],
    ])('loses no edit, and saving again works: %s', async (serverText, text) => {
      await renderEditor();
      makeEdits();
      server.nextUpdateError = serverText;
      const { getLook } = server.counts;
      await save();
      expectMessage(text);
      expect(screen.queryByText('Error updating look')).not.toBeInTheDocument();
      expectAllKept();
      // No automatic retry and no reload
      expect([server.updateCalls.length, server.counts.getLook]).toEqual([1, getLook]);
      expect(screen.getByTitle('Undo (Cmd+Z)')).toBeEnabled();
      await save();
      expectSent(1, ALL_EDITS, TEXTS);
      expectNoMessage();
    });

    it('leaves out a fixture that was deleted after the check, when saving again', async () => {
      await renderEditor();
      makeEdits();
      server.deleteFixturesOnNextUpdate(['f3']);
      await save();
      expectSent(0, ALL_EDITS, TEXTS);
      expectMessage(DELETED_ERROR);
      expectAllKept();
      await save();
      expectSent(1, [fx('f1', 99)], TEXTS);
      expectMessage(NOTICE, 'status');
    });

    it('in the parent loses no edit of the list either', async () => {
      await renderEditor();
      makeEdits();
      server.nextUpdateError = GO_FOREIGN_KEY_ERROR;
      await saveInParent();
      expectMessage(DELETED_ERROR, 'alert', PARENT_MESSAGE);
      expectNoMessage();
      expectAllKept();
      await save();
      expectSent(1, ALL_EDITS, TEXTS);
    });
  });

  describe('the check', () => {
    it('asks the network once for every save, and changes no cached data', async () => {
      await renderEditor();
      setF1(0, 99);
      server.addFixture('f5');
      const before = server.client.extract();
      server.updateDelayMs = SLOW_MS;
      clickListSave();
      await waitFor(() => expect(server.counts.fixtureIds).toBe(1));
      await settle();
      expect(server.client.extract()).toEqual(before);
      expect(server.updateCalls).toHaveLength(0); // still before the save's answer
      await waitForSaves(1);
      await save();
      expect(server.counts.fixtureIds).toBe(2);
    });

    it('is done by each editor when both save at the same time', async () => {
      await renderEditor();
      setF1(0, 99);
      server.fixtureIdsDelayMs = SLOW_MS;
      clickListSave();
      clickParentSave();
      await waitForSaves(2);
      expect(server.counts.fixtureIds).toBe(2);
      expectNoMessage();
    });

    it.each(['failFixtureIdQuery', 'nullProject'] as const)('sends everything when it fails: %s', async (failure) => {
      await renderEditor();
      setF1(0, 99);
      addF3();
      server[failure] = true;
      await save();
      expectSent(0, [fx('f1', 99, 20), F2, F3]);
      expectNoMessage();
    });
  });

  describe('while a save runs', () => {
    const PHASES = ['check', 'save', 'reload'] as const;
    type Phase = (typeof PHASES)[number];

    /** Start a save, make the change in the middle of the phase, and let the save end. */
    const changeDuring = async (phase: Phase, change: () => unknown, saveIt = clickListSave) => {
      if (phase === 'check') server.fixtureIdsDelayMs = SLOW_MS;
      if (phase === 'save') server.updateDelayMs = SLOW_MS;
      if (phase === 'reload') server.getLookDelayMs = SLOW_MS;
      saveIt();
      if (phase === 'save') await waitFor(() => expect(server.counts.fixtureIds).toBe(1));
      if (phase === 'reload') await waitFor(() => expect(server.updateCalls).toHaveLength(1));
      await settle();
      await change();
      // Otherwise the change came too late and proves nothing
      expect(server.counts.fixtureIds).toBe(phase === 'check' ? 0 : 1);
      expect(server.updateCalls).toHaveLength(phase === 'reload' ? 1 : 0);
      server.fixtureIdsDelayMs = server.updateDelayMs = server.getLookDelayMs = 0;
    };

    it.each(PHASES.flatMap((phase) => EDITS.map((edit) => ({ phase, ...edit }))))(
      '$name during the $phase is kept',
      async ({ phase, makeEdit, fixtures = [F1, F2], texts }) => {
        await renderEditor();
        await changeDuring(phase, () => {
          makeEdit();
          expect(listButton()).toHaveTextContent('Saving');
          expect(listButton()).toBeDisabled();
        });
        await waitForSaves(1);
        if (phase === 'check') {
          expectSent(0, fixtures, texts);
        } else {
          expectSent(0, [F1, F2]);
          expect(isUnsaved()).toBe(true);
          await save();
          expectSent(1, fixtures, texts);
        }
        expectNoMessage();
      }
    );

    const SAVES = [
      { editor: 'list', saveIt: clickListSave },
      { editor: 'parent', saveIt: clickParentSave },
    ];
    it.each(SAVES.flatMap((save) => PHASES.map((phase) => ({ ...save, phase }))))(
      'a switch and paste do nothing during the $phase of a $editor save, and work after it',
      async ({ saveIt, phase }) => {
        await renderEditor();
        setF1(0, 99);
        fireEvent.click(f1Switch(1));
        fireEvent.click(screen.getAllByTitle('Copy channel values')[0]);
        fireEvent.click(f1Switch(1));
        const change = () => {
          fireEvent.click(f1Switch(1));
          fireEvent.click(screen.getAllByTitle('Paste channel values')[1]);
        };
        await changeDuring(phase, () => {
          change();
          expect([f1Switch(1).checked, f2Values()]).toEqual([true, '10,20']);
        }, saveIt);
        await waitForSaves(1);
        expect(server.updateCalls[0].input.fixtureValues).toEqual([fx('f1', 99, 20), F2]);
        expect([f1Switch(1).checked, f2Values()]).toEqual([true, '10,20']);

        change();
        expect([f1Switch(1).checked, f2Values()]).toEqual([false, '99,(20)']);
        await save();
        expectSent(1, [fx('f1', 99), fx('f2', 99)]);
      }
    );

    /** Main sets all switches back to the stored ones when one of these happens. */
    const SWITCH_RESETS = [
      { reset: 'adding a fixture', makeChange: addF3, fixtures: [fx('f1', 10), F2, F3] },
      { reset: 'removing a fixture', makeChange: () => remove('f2'), fixtures: [fx('f1', 10)] },
      {
        reset: 'a reload, because someone else moved a fixture',
        makeChange: () =>
          server.client.cache.modify({ id: 'FixtureInstance:f1', fields: { layoutX: () => 500 } }),
        fixtures: [fx('f1', 10), F2],
      },
    ];
    it.each(SAVES.flatMap((save) => SWITCH_RESETS.map((reset) => ({ ...save, ...reset }))))(
      'a switch turned off before a $editor save stays off in what is sent, after $reset during the check',
      async ({ saveIt, makeChange, fixtures }) => {
        await renderEditor();
        fireEvent.click(f1Switch(1));
        await changeDuring('check', async () => {
          makeChange();
          await settle();
          expect(f1Switch(1).checked).toBe(true); // otherwise there was no reset
        }, saveIt);
        await waitForSaves(1);
        expect(server.updateCalls[0].input.fixtureValues).toEqual(fixtures);
        expect(f1Switch(1).checked).toBe(false); // the reload shows what was saved
        expectNoMessage();
        expectNoMessage(PARENT_MESSAGE);
      }
    );

    it.each([
      ['two clicks', clickListSave],
      ['two submits', submit],
    ])('a second save does nothing: %s', async (_name, saveIt) => {
      await renderEditor();
      setF1(0, 99);
      saveIt();
      saveIt();
      await waitForSaves(1);
      expect([server.updateCalls.length, server.counts.fixtureIds]).toEqual([1, 1]);
    });

    it('sends the name from the click when the name is empty after the check', async () => {
      await renderEditor();
      rename();
      await changeDuring('check', () => setText(nameInput(), ' '));
      await waitForSaves(1);
      expectSent(0, [F1, F2], { name: 'New name' });
      expect(nameInput()).toHaveValue(' ');
    });

    it('Discard during the check wins', async () => {
      await renderEditor();
      setF1(0, 99);
      await changeDuring('check', () => {
        click('Looks');
        clickInDialog('discard');
      });
      await waitForSaves(1);
      expectSent(0, [F1, F2]);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('closing the list during the check does not stop the save', async () => {
      await renderEditor();
      setF1(0, 99);
      await changeDuring('check', () => view.unmount());
      await waitFor(() => expect(server.updateCalls).toHaveLength(1));
      expectSent(0, [fx('f1', 99, 20), F2]);
      await settle();
    });

    it.each([
      ['the list and its parent', tree],
      // The parent closes the list for that; alone, the list stays open
      ['the list alone', ({ lookId = 'look-1' }: Props) => (
        <ApolloProvider client={server.client}>
          <ChannelListEditor lookId={lookId} />
        </ApolloProvider>
      )],
    ])('another look that is opened during the check does not change what is sent: %s', async (_name, editor) => {
      await renderEditor(editor);
      const { look } = server.client.readQuery({ query: GET_LOOK, variables: { id: 'look-1' } });
      const query = { query: GET_LOOK, variables: { id: 'look-2' } };
      const other = { id: 'look-2', name: 'Other', fixtureValues: look.fixtureValues.slice(1) };
      server.client.writeQuery({ ...query, data: { look: { ...look, ...other } } });
      rename();
      setF1(0, 99);
      await changeDuring('check', () => {
        view.rerender(editor({ lookId: 'look-2' }));
        return settle();
      });
      await waitFor(() => expect(server.updateCalls).toHaveLength(1));
      expectSent(0, [fx('f1', 99, 20), F2], { name: 'New name' });
      await settle();
    });
  });

  describe('the message', () => {
    const failSave = async () => {
      await renderEditor();
      setF1(0, 99);
      server.nextUpdateError = 'Permission denied';
      await save();
      expectMessage('Permission denied');
    };

    it('can be dismissed, which changes no edit', async () => {
      await failSave();
      fireEvent.click(screen.getByLabelText('Dismiss save message'));
      expectNoMessage();
      expect(f1Input(0)).toHaveValue(99);
      expect(server.updateCalls).toHaveLength(1);
    });

    it('goes away when the next save starts', async () => {
      await failSave();
      clickListSave();
      expectNoMessage();
      await waitForSaves(2);
    });

    it('goes away when a list without a parent closes', async () => {
      await renderEditor(() => (
        <ApolloProvider client={server.client}>
          <ChannelListEditor lookId="look-1" onClose={onClose} />
        </ApolloProvider>
      ));
      rename();
      server.deleteFixture('f2');
      clickListSave();
      await waitFor(() => expectMessage(NOTICE, 'status'));
      clickInDialog('discard');
      await settle();
      expect(onClose).toHaveBeenCalledTimes(1);
      expectNoMessage();
    });

    it('stays when the other editor saves', async () => {
      await failSave();
      await saveInParent();
      expectMessage('Permission denied');
      expectNoMessage(PARENT_MESSAGE);
    });

    it.each([false, true])('does not report a failed reload; a fixture was left out: %s', async (leftOut) => {
      await renderEditor();
      setF1(0, 99);
      if (leftOut) server.deleteFixture('f2');
      server.failNextGetLook = true;
      await save();
      expectSent(0, leftOut ? [fx('f1', 99, 20)] : [fx('f1', 99, 20), F2]);
      if (leftOut) {
        expectMessage(NOTICE, 'status');
      } else {
        expectNoMessage();
      }
      expect(f1Input(0)).toHaveValue(99);
    });
  });
});
