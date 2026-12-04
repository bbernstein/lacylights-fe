import {
  ApolloClient,
  ApolloLink,
  FetchResult,
  InMemoryCache,
  NormalizedCacheObject,
  Observable,
  Operation,
} from '@apollo/client';
import { getMainDefinition } from '@apollo/client/utilities';
import { GraphQLError, SelectionSetNode } from 'graphql';

/**
 * A small in-memory backend for tests of the look editors.
 *
 * Unlike MockedProvider it keeps state, so a test can delete a fixture between
 * two requests and see what the editor does next. It lives outside `__tests__`
 * because Jest runs every file in there as a test.
 */
export interface FakeLookServer {
  client: ApolloClient<NormalizedCacheObject>;
  /** Delete a fixture and its look values, as another user would. */
  deleteFixture(id: string): void;
  /** Add a fixture to the project, as another user would. */
  addFixture(id: string): void;
  /** Delete these when the next updateLook or createLook arrives, after the check (the race). */
  deleteFixturesOnNextUpdate(ids: string[]): void;
  /** Undo a deletion as the server does: the fixture and its look values are back. */
  restoreToLook(id: string): void;
  /** Take a fixture out of the look, as another user would. The fixture still exists. */
  removeFromLook(id: string): void;
  /** While true, GetProjectFixtureIds fails with a network error. */
  failFixtureIdQuery: boolean;
  /** While true, GetProjectFixtureIds answers with `project: null`. */
  nullProject: boolean;
  /** Fail the next GetLook with a network error. */
  failNextGetLook: boolean;
  /** Answer GetLook this much later, as a slow network does. */
  getLookDelayMs: number;
  /** Answer GetProjectFixtureIds this much later, as a slow network does. */
  fixtureIdsDelayMs: number;
  /** Answer UpdateLook and CreateLook this much later, as a slow network does. */
  updateDelayMs: number;
  /** Reject the next updateLook or createLook with this GraphQL error text. */
  nextUpdateError: string | null;
  updateCalls: Array<{ id: string; input: Record<string, unknown> }>;
  /** The inputs of all createLook calls. */
  createCalls: Array<Record<string, unknown>>;
  counts: { getLook: number; fixtureIds: number };
}

/** The error text lacylights-go sends when a look refers to a deleted fixture. */
export const GO_FOREIGN_KEY_ERROR =
  'failed to update look and replace its fixture values: FOREIGN KEY constraint failed (787)';

type Entity = Record<string, unknown>;

interface FixtureValuesInput {
  fixtureId: string;
  channels: Array<{ offset: number; value: number }>;
}

const PROJECT_ID = 'project-1';
const LOOK_ID = 'look-1';
const CHANNEL_NAMES = ['Intensity', 'Red'];

function createFixture(id: string, order: number): Entity {
  return {
    __typename: 'FixtureInstance',
    id,
    name: `Fixture ${id}`,
    description: null,
    universe: 1,
    startChannel: order * CHANNEL_NAMES.length + 1,
    tags: [],
    projectOrder: order,
    createdAt: '2026-01-01T00:00:00Z',
    definitionId: 'definition-1',
    manufacturer: 'Generic',
    model: 'Dimmer',
    type: 'LED_PAR',
    modeName: 'Default',
    channelCount: CHANNEL_NAMES.length,
    channels: CHANNEL_NAMES.map((name, offset) => ({
      __typename: 'InstanceChannel',
      id: `${id}-channel-${offset}`,
      offset,
      name,
      type: name.toUpperCase(),
      minValue: 0,
      maxValue: 255,
      defaultValue: 0,
      fadeBehavior: 'FADE',
      isDiscrete: false,
    })),
    layoutX: 100 * order,
    layoutY: 100,
    layoutRotation: 0,
  };
}

/** Copy only the fields the query asks for, as a real server does. */
function pickFields(value: unknown, selectionSet: SelectionSetNode | undefined): unknown {
  if (!selectionSet || value === null) return value;
  if (Array.isArray(value)) return value.map((item) => pickFields(item, selectionSet));
  const picked: Entity = {};
  for (const selection of selectionSet.selections) {
    if (selection.kind !== 'Field') throw new Error('fakeLookServer: fragments are not supported');
    const name = selection.name.value;
    const source = value as Entity;
    if (!(name in source)) throw new Error(`fakeLookServer: no data for field "${name}"`);
    picked[name] = pickFields(source[name], selection.selectionSet);
  }
  return picked;
}

/** look-1 in project-1; fixtures f1 and f2 are in the look, f3 is not; 2 channels each. */
export function createFakeLookServer(): FakeLookServer {
  let nextValueId = 1;
  let nextFixtureOrder = 0;
  let fixturesToDeleteOnUpdate: string[] = [];

  const fixtures = new Map<string, Entity>();
  const addFixture = (id: string) => {
    fixtures.set(id, createFixture(id, nextFixtureOrder++));
  };
  ['f1', 'f2', 'f3'].forEach(addFixture);

  const createLookValue = ({ fixtureId, channels }: FixtureValuesInput) => ({
    id: `value-${nextValueId++}`,
    fixtureId,
    channels,
  });

  const look = {
    name: 'Test Look',
    description: 'Test description' as string | null,
    version: 0,
    values: ['f1', 'f2'].map((fixtureId) =>
      createLookValue({
        fixtureId,
        channels: [
          { offset: 0, value: 10 },
          { offset: 1, value: 20 },
        ],
      })
    ),
  };

  const removeFromLook = (id: string) => {
    look.values = look.values.filter((value) => value.fixtureId !== id);
  };

  const deleteFixture = (id: string) => {
    fixtures.delete(id);
    removeFromLook(id);
  };

  const restoreToLook = (id: string) => {
    addFixture(id);
    look.values.push(createLookValue({ fixtureId: id, channels: [{ offset: 0, value: 33 }] }));
  };

  const projectData = (): Entity => ({
    __typename: 'Project',
    id: PROJECT_ID,
    name: 'Test Project',
    layoutCanvasWidth: 2000,
    layoutCanvasHeight: 2000,
    fixtures: Array.from(fixtures.values()),
  });

  const lookData = (): Entity => ({
    __typename: 'Look',
    id: LOOK_ID,
    name: look.name,
    description: look.description,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: `version-${look.version}`,
    project: projectData(),
    fixtureValues: look.values.map((value) => ({
      __typename: 'FixtureValue',
      id: value.id,
      fixture: fixtures.get(value.fixtureId),
      channels: value.channels.map((channel) => ({ __typename: 'ChannelValue', ...channel })),
    })),
  });

  /** The error text if the server refuses this updateLook or createLook. */
  const refuseSave = (input: Record<string, unknown>): string | null => {
    fixturesToDeleteOnUpdate.forEach(deleteFixture);
    fixturesToDeleteOnUpdate = [];

    if (server.nextUpdateError) {
      const message = server.nextUpdateError;
      server.nextUpdateError = null;
      return message;
    }

    const values = input.fixtureValues as FixtureValuesInput[] | undefined;
    // Like the real server: one unknown fixture rejects the whole save.
    if (values?.some((value) => !fixtures.has(value.fixtureId))) return GO_FOREIGN_KEY_ERROR;
    return null;
  };

  const updateLook = (input: Record<string, unknown>): string | null => {
    const refusal = refuseSave(input);
    if (refusal) return refusal;

    const values = input.fixtureValues as FixtureValuesInput[] | undefined;
    if (typeof input.name === 'string') look.name = input.name;
    if (typeof input.description === 'string') look.description = input.description;
    if (values) look.values = values.map(createLookValue);
    look.version += 1;
    return null;
  };

  const respond = (operation: Operation): FetchResult => {
    const { operationName, variables, query } = operation;
    const reply = (data: Entity): FetchResult => ({
      data: pickFields(data, getMainDefinition(query).selectionSet) as Entity,
    });

    switch (operationName) {
      case 'GetLook':
        server.counts.getLook += 1;
        if (server.failNextGetLook) {
          server.failNextGetLook = false;
          throw new Error('fakeLookServer: GetLook failed');
        }
        return reply({ look: variables.id === LOOK_ID ? lookData() : null });
      case 'GetProjectFixtures':
        return reply({ project: projectData() });
      case 'GetProjectFixtureIds':
        server.counts.fixtureIds += 1;
        if (server.failFixtureIdQuery) {
          throw new Error('fakeLookServer: GetProjectFixtureIds failed');
        }
        return reply({ project: server.nullProject ? null : projectData() });
      case 'UpdateLook': {
        // A copy, so later changes by the caller cannot alter what was recorded.
        const { id, input } = JSON.parse(JSON.stringify(variables));
        server.updateCalls.push({ id, input });
        const message = updateLook(input);
        if (message) return { data: null, errors: [new GraphQLError(message)] };
        return reply({ updateLook: lookData() });
      }
      case 'CreateLook': {
        const { input } = JSON.parse(JSON.stringify(variables));
        server.createCalls.push(input);
        const message = refuseSave(input);
        if (message) return { data: null, errors: [new GraphQLError(message)] };
        return reply({ createLook: { ...lookData(), id: 'look-2', fixtureValues: [] } });
      }
      case 'ActivateLook':
        return reply({ setLookLive: true });
      case 'StartPreviewSession':
        return reply({
          startPreviewSession: {
            __typename: 'PreviewSession',
            id: 'preview-1',
            project: projectData(),
            isActive: true,
            createdAt: '2026-01-01T00:00:00Z',
            dmxOutput: [],
          },
        });
      case 'CancelPreviewSession':
        return reply({ cancelPreviewSession: true });
      case 'InitializePreviewWithLook':
        return reply({ initializePreviewWithLook: true });
      default:
        throw new Error(`fakeLookServer: unexpected operation "${operationName}"`);
    }
  };

  const delayMs = (operationName: string) => {
    if (operationName === 'GetLook') return server.getLookDelayMs;
    if (operationName === 'GetProjectFixtureIds') return server.fixtureIdsDelayMs;
    if (operationName === 'UpdateLook' || operationName === 'CreateLook') return server.updateDelayMs;
    return 0;
  };

  const link = new ApolloLink((operation) => {
    const definition = getMainDefinition(operation.query);
    if (definition.kind === 'OperationDefinition' && definition.operation === 'subscription') {
      return new Observable<FetchResult>(() => {});
    }
    return new Observable<FetchResult>((observer) => {
      // Answer later, as a real network does.
      const timer = setTimeout(() => {
        try {
          observer.next(respond(operation));
          observer.complete();
        } catch (error) {
          observer.error(error);
        }
      }, delayMs(operation.operationName));
      return () => clearTimeout(timer);
    });
  });

  const server: FakeLookServer = {
    client: new ApolloClient({
      link,
      cache: new InMemoryCache(),
      // Same default as src/lib/apollo-client.ts.
      defaultOptions: { watchQuery: { fetchPolicy: 'cache-and-network' } },
    }),
    deleteFixture,
    addFixture,
    removeFromLook,
    restoreToLook,
    deleteFixturesOnNextUpdate: (ids) => {
      fixturesToDeleteOnUpdate = ids;
    },
    failFixtureIdQuery: false,
    nullProject: false,
    failNextGetLook: false,
    getLookDelayMs: 0,
    fixtureIdsDelayMs: 0,
    updateDelayMs: 0,
    nextUpdateError: null,
    updateCalls: [],
    createCalls: [],
    counts: { getLook: 0, fixtureIds: 0 },
  };
  return server;
}
