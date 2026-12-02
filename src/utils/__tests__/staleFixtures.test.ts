import { ApolloClient, ApolloError } from '@apollo/client';
import { GraphQLError } from 'graphql';
import { GET_PROJECT_FIXTURE_IDS } from '@/graphql/fixtures';
import { GET_LOOK } from '@/graphql/looks';
import {
  STALE_FIXTURES_ERROR,
  STALE_FIXTURES_NOTICE,
  fetchProjectFixtureIds,
  findFixturesDeletedElsewhere,
  findMissingFixtureIds,
  getSaveErrorMessage,
  isMissingFixtureError,
  splitByCurrentFixtures,
} from '../staleFixtures';

const FK_ERROR =
  'failed to update look and replace its fixture values: FOREIGN KEY constraint failed (787)';
const NOT_FOUND_ERROR = 'fixture not found: abc';

type Reply = () => Promise<unknown>;

const reply = (data: unknown, extra: object = {}): Reply => () =>
  Promise.resolve({ data, loading: false, networkStatus: 7, ...extra });
const fail = (message = 'boom'): Reply => () => Promise.reject(new Error(message));

/** A fake Apollo client that answers only the two queries these helpers make. */
function makeClient(replies: { look?: Reply; ids?: Reply }) {
  const query = jest.fn(({ query: document }: { query: unknown }) => {
    if (document === GET_LOOK && replies.look) return replies.look();
    if (document === GET_PROJECT_FIXTURE_IDS && replies.ids) return replies.ids();
    throw new Error('unexpected query');
  });
  return { client: { query } as unknown as ApolloClient<object>, query };
}

const idsReply = (...ids: string[]) =>
  reply({ project: { id: 'p1', fixtures: ids.map((id) => ({ id })) } });
const lookReply = (...ids: string[]) =>
  reply({ look: { id: 'l1', fixtureValues: ids.map((id) => ({ id: `v-${id}`, fixture: { id } })) } });

describe('staleFixtures', () => {
  describe('messages', () => {
    it('uses the agreed wording', () => {
      expect(STALE_FIXTURES_ERROR).toBe(
        'Some fixtures in this look were deleted elsewhere; they were removed — save again'
      );
      expect(STALE_FIXTURES_NOTICE).toBe(
        'Some fixtures in this look were deleted elsewhere; they were removed.'
      );
    });
  });

  describe('splitByCurrentFixtures', () => {
    const f1 = { fixtureId: 'f1', channels: [{ offset: 0, value: 10 }] };
    const f2 = { fixtureId: 'f2', channels: [{ offset: 0, value: 20 }] };
    const f3 = { fixtureId: 'f3', channels: [] };

    it('drops a fixture that is not in the current set', () => {
      expect(splitByCurrentFixtures([f1, f2], new Set(['f1']))).toEqual({
        kept: [f1],
        droppedIds: ['f2'],
      });
    });

    it('keeps everything when the current set is unknown', () => {
      expect(splitByCurrentFixtures([f1, f2], null)).toEqual({ kept: [f1, f2], droppedIds: [] });
    });

    it('drops everything when the project has no fixtures', () => {
      expect(splitByCurrentFixtures([f1, f2], new Set())).toEqual({
        kept: [],
        droppedIds: ['f1', 'f2'],
      });
    });

    it('keeps the original order', () => {
      expect(splitByCurrentFixtures([f3, f2, f1], new Set(['f1', 'f3']))).toEqual({
        kept: [f3, f1],
        droppedIds: ['f2'],
      });
    });
  });

  describe('findMissingFixtureIds', () => {
    it('trusts the current ID list, even for fixtures in neither version of the look', () => {
      expect(
        findMissingFixtureIds({
          submittedIds: ['f1', 'f2', 'f3'],
          currentIds: new Set(['f1', 'f3']),
          previousLookIds: new Set(['f1', 'f2']),
          refetchedLookIds: new Set(['f1']),
        })
      ).toEqual(['f2']);
    });

    it('compares the two looks when the ID list is unknown, and keeps pending adds', () => {
      expect(
        findMissingFixtureIds({
          submittedIds: ['f1', 'f2', 'f3'],
          currentIds: null,
          previousLookIds: new Set(['f1', 'f2']),
          refetchedLookIds: new Set(['f1']),
        })
      ).toEqual(['f2']);
    });

    it.each([
      ['the ID list is known', new Set(['f1', 'f2'])],
      ['the ID list is unknown', null],
    ])('returns nothing when all fixtures exist and %s', (_label, currentIds) => {
      expect(
        findMissingFixtureIds({
          submittedIds: ['f1', 'f2'],
          currentIds,
          previousLookIds: new Set(['f1', 'f2']),
          refetchedLookIds: new Set(['f1', 'f2']),
        })
      ).toEqual([]);
    });
  });

  describe('isMissingFixtureError', () => {
    it.each([FK_ERROR, NOT_FOUND_ERROR])('is true for a plain error: %s', (message) => {
      expect(isMissingFixtureError(new Error(message))).toBe(true);
    });

    it.each([FK_ERROR, NOT_FOUND_ERROR])('is true inside an ApolloError: %s', (message) => {
      expect(
        isMissingFixtureError(new ApolloError({ graphQLErrors: [new GraphQLError(message)] }))
      ).toBe(true);
    });

    it('checks every GraphQL error, not only the top-level message', () => {
      const error = new ApolloError({
        errorMessage: 'save failed',
        graphQLErrors: [new GraphQLError('something else'), new GraphQLError(FK_ERROR)],
      });
      expect(isMissingFixtureError(error)).toBe(true);
    });

    it.each([
      ['another missing entity', new Error('look not found: x')],
      ['null', null],
      ['undefined', undefined],
      ['a network error', new ApolloError({ networkError: new Error('Failed to fetch') })],
    ])('is false for %s', (_label, error) => {
      expect(isMissingFixtureError(error)).toBe(false);
    });
  });

  describe('getSaveErrorMessage', () => {
    it('prefers the first GraphQL error', () => {
      const error = new ApolloError({
        graphQLErrors: [new GraphQLError('first'), new GraphQLError('second')],
        networkError: new Error('boom'),
      });
      expect(getSaveErrorMessage(error)).toBe('first');
    });

    it('labels a network error', () => {
      expect(getSaveErrorMessage(new ApolloError({ networkError: new Error('boom') }))).toBe(
        'Network error: boom'
      );
    });

    it('uses the message of a plain error', () => {
      expect(getSaveErrorMessage(new Error('plain'))).toBe('plain');
    });

    it.each([
      ['undefined', undefined],
      ['null', null],
      ['an error without text', new Error('')],
    ])('falls back to a generic message for %s', (_label, error) => {
      expect(getSaveErrorMessage(error)).toBe('Failed to save look');
    });
  });

  describe('fetchProjectFixtureIds', () => {
    it('asks the server, not the cache, for the IDs', async () => {
      const { client, query } = makeClient({ ids: idsReply('f1', 'f2') });

      await expect(fetchProjectFixtureIds(client, 'p1')).resolves.toEqual(new Set(['f1', 'f2']));
      expect(query).toHaveBeenCalledTimes(1);
      expect(query).toHaveBeenCalledWith({
        query: GET_PROJECT_FIXTURE_IDS,
        variables: { projectId: 'p1' },
        fetchPolicy: 'network-only',
      });
    });

    it('returns an empty set for a project without fixtures', async () => {
      const { client } = makeClient({ ids: idsReply() });
      await expect(fetchProjectFixtureIds(client, 'p1')).resolves.toEqual(new Set());
    });

    it.each([
      ['the query rejects', fail()],
      ['the project is null', reply({ project: null })],
      ['there is no data', reply(undefined)],
    ])('returns null when %s', async (_label, ids) => {
      const { client } = makeClient({ ids });
      await expect(fetchProjectFixtureIds(client, 'p1')).resolves.toBeNull();
    });

    it('returns null when the client throws synchronously', async () => {
      const { client } = makeClient({});
      await expect(fetchProjectFixtureIds(client, 'p1')).resolves.toBeNull();
    });

    it.each([null, undefined, ''])('makes no query without a project ID (%p)', async (projectId) => {
      const { client, query } = makeClient({ ids: idsReply('f1') });
      await expect(fetchProjectFixtureIds(client, projectId)).resolves.toBeNull();
      expect(query).not.toHaveBeenCalled();
    });
  });

  describe('findFixturesDeletedElsewhere', () => {
    const args = {
      lookId: 'l1',
      projectId: 'p1',
      submittedIds: ['f1', 'f2', 'f3'],
      previousLookIds: new Set(['f1', 'f2']),
    };

    it('refetches the look and the IDs from the server and returns the missing IDs', async () => {
      const { client, query } = makeClient({ look: lookReply('f1'), ids: idsReply('f1', 'f3') });

      await expect(findFixturesDeletedElsewhere(client, args)).resolves.toEqual(['f2']);
      expect(query).toHaveBeenCalledTimes(2);
      expect(query).toHaveBeenCalledWith({
        query: GET_LOOK,
        variables: { id: 'l1' },
        fetchPolicy: 'network-only',
      });
      expect(query).toHaveBeenCalledWith({
        query: GET_PROJECT_FIXTURE_IDS,
        variables: { projectId: 'p1' },
        fetchPolicy: 'network-only',
      });
    });

    it('also finds a deleted fixture that was only a pending add', async () => {
      const { client } = makeClient({ look: lookReply('f1', 'f2'), ids: idsReply('f1', 'f2') });
      await expect(findFixturesDeletedElsewhere(client, args)).resolves.toEqual(['f3']);
    });

    it.each([
      ['rejects', fail()],
      ['returns a null look', reply({ look: null })],
      ['returns no data', reply(undefined)],
    ])('returns nothing when GET_LOOK %s, even if an ID is gone', async (_label, look) => {
      const { client } = makeClient({ look, ids: idsReply('f1', 'f3') });
      await expect(findFixturesDeletedElsewhere(client, args)).resolves.toEqual([]);
    });

    it('compares the two looks when the ID query fails', async () => {
      const { client } = makeClient({ look: lookReply('f1'), ids: fail() });
      await expect(findFixturesDeletedElsewhere(client, args)).resolves.toEqual(['f2']);
    });

    it('compares the two looks when there is no project ID', async () => {
      const { client, query } = makeClient({ look: lookReply('f1') });
      await expect(
        findFixturesDeletedElsewhere(client, { ...args, projectId: null })
      ).resolves.toEqual(['f2']);
      expect(query).toHaveBeenCalledTimes(1);
    });

    it('returns nothing when every fixture still exists', async () => {
      const { client } = makeClient({
        look: lookReply('f1', 'f2'),
        ids: idsReply('f1', 'f2', 'f3'),
      });
      await expect(findFixturesDeletedElsewhere(client, args)).resolves.toEqual([]);
    });
  });
});
