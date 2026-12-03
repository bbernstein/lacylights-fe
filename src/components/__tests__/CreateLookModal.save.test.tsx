import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApolloProvider } from '@apollo/client';
import CreateLookModal from '../CreateLookModal';
import { createFakeLookServer, FakeLookServer, GO_FOREIGN_KEY_ERROR } from '@/test-utils/fakeLookServer';

let mockIsMobile = false;
jest.mock('@/hooks/useMediaQuery', () => ({ useIsMobile: () => mockIsMobile }));

/** Long enough to act before the answer comes, also on a busy computer */
const SLOW_MS = 300;

/** What is sent for new looks with these fixtures */
const input = (...fixtureIds: string[]) => ({
  name: 'New look',
  description: 'New text',
  projectId: 'project-1',
  fixtureValues: fixtureIds.map((fixtureId) => ({
    fixtureId,
    channels: [{ offset: 0, value: 0 }, { offset: 1, value: 0 }],
  })),
});

describe('CreateLookModal, when fixtures are deleted elsewhere', () => {
  let server: FakeLookServer;
  const onClose = jest.fn();
  const onLookCreated = jest.fn();

  const nameInput = () => screen.getByLabelText('Look Name *');
  const descriptionInput = () => screen.getByLabelText('Description');
  const clickCreate = () => fireEvent.click(screen.getByRole('button', { name: 'Create Look' }));
  const submitForm = () => fireEvent.submit(nameInput().closest('form')!);
  const fillIn = () => {
    fireEvent.change(nameInput(), { target: { value: 'New look' } });
    fireEvent.change(descriptionInput(), { target: { value: 'New text' } });
  };
  const waitForCreated = () => waitFor(() => expect(onLookCreated).toHaveBeenCalledTimes(1));
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 40)));
  const renderModal = async (isMobile = false) => {
    mockIsMobile = isMobile;
    render(
      <ApolloProvider client={server.client}>
        <CreateLookModal isOpen onClose={onClose} projectId="project-1" onLookCreated={onLookCreated} />
      </ApolloProvider>
    );
    await screen.findByText('Fixtures to include (3)');
    fillIn();
  };

  beforeEach(() => {
    jest.clearAllMocks();
    server = createFakeLookServer();
  });
  afterEach(() => server.client.stop());

  it.each([
    ['desktop', false],
    ['phone', true],
  ])('creates one look without the deleted fixture (%s)', async (_layout, isMobile) => {
    await renderModal(isMobile);
    server.deleteFixture('f2');
    clickCreate();
    await waitForCreated();
    expect(server.createCalls).toEqual([input('f1', 'f3')]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('sends every fixture if none was deleted, and checks again for the next look', async () => {
    await renderModal();
    clickCreate();
    await waitForCreated();
    // The check does not change the list on the screen
    server.deleteFixture('f1');
    fillIn();
    clickCreate();
    await waitFor(() => expect(onLookCreated).toHaveBeenCalledTimes(2));
    expect(server.createCalls).toEqual([input('f1', 'f2', 'f3'), input('f2', 'f3')]);
    expect(server.counts.fixtureIds).toBe(2);
    expect(screen.getByText('Fixtures to include (3)')).toBeInTheDocument();
  });

  it.each(['failFixtureIdQuery', 'nullProject'] as const)('sends every fixture if the check fails (%s)', async (flag) => {
    server[flag] = true;
    await renderModal();
    clickCreate();
    await waitForCreated();
    expect(server.createCalls).toEqual([input('f1', 'f2', 'f3')]);
  });

  it('creates an empty look if every fixture was deleted', async () => {
    await renderModal();
    ['f1', 'f2', 'f3'].forEach(server.deleteFixture);
    clickCreate();
    await waitForCreated();
    expect(server.createCalls).toEqual([input()]);
  });

  it.each([
    ['a fixture is deleted after the check', GO_FOREIGN_KEY_ERROR, () => server.deleteFixturesOnNextUpdate(['f2']), ['f1', 'f3']],
    ['the server has another problem', 'Disk full', () => { server.nextUpdateError = 'Disk full'; }, ['f1', 'f2', 'f3']],
  ])('keeps the text and can create again if %s', async (_case, errorText, arrange, nextIds) => {
    arrange();
    await renderModal();
    clickCreate();
    expect(await screen.findByText(errorText)).toBeInTheDocument();
    expect(nameInput()).toHaveValue('New look');
    expect(descriptionInput()).toHaveValue('New text');
    expect(nameInput()).not.toHaveAttribute('readonly');
    expect(onClose).not.toHaveBeenCalled();
    clickCreate();
    await waitForCreated();
    expect(server.createCalls).toEqual([input('f1', 'f2', 'f3'), input(...nextIds)]);
  });

  it.each(['fixtureIdsDelayMs', 'updateDelayMs'] as const)('creates one look and takes no text meanwhile (%s)', async (delay) => {
    await renderModal();
    server[delay] = SLOW_MS;
    submitForm();
    submitForm();
    await settle();
    expect(nameInput()).toHaveAttribute('readonly');
    expect(descriptionInput()).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Creating...' })).toBeDisabled();
    submitForm();
    await waitForCreated();
    await settle();
    expect(server.createCalls).toEqual([input('f1', 'f2', 'f3')]);
    expect(server.counts.fixtureIds).toBe(1);
    expect(nameInput()).not.toHaveAttribute('readonly');
  });
});
