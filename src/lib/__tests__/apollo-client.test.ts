import type { ApolloClient, NormalizedCacheObject } from '@apollo/client';
import { gql } from '@apollo/client';
import type { ClientOptions } from 'graphql-ws';

const mockCreateClient = jest.fn();
jest.mock('graphql-ws', () => ({
  ...jest.requireActual('graphql-ws'),
  createClient: (options: unknown) => mockCreateClient(options),
}));

type ConnectionParams = () => Promise<Record<string, unknown>>;

interface Answer {
  data?: unknown;
  errors?: { message: string; path?: string[] }[];
}

/** Answers GraphQL calls. Each test sets its own answer. */
const graphql = jest.fn<Promise<Answer>, [RequestInit]>();

const renewed: Answer = {
  data: { refreshToken: { accessToken: 'a2', refreshToken: 'r2' } },
};

/** Stores a login whose tokens arrived this long ago. */
function storeLogin(ageMs: number): void {
  localStorage.setItem('token', 'a1');
  localStorage.setItem('refreshToken', 'r1');
  localStorage.setItem('tokenReceivedAt', String(Date.now() - ageMs));
}
const FRESH = 1_000;
/** Past two thirds of the 15 minutes assumed for an unreadable token. */
const DUE = 11 * 60 * 1000;

/** Loads a new copy of the client, with nothing remembered. */
function loadClient() {
  let client!: ApolloClient<NormalizedCacheObject>;
  jest.isolateModules(() => {
    client = jest.requireActual('../apollo-client').default;
  });
  const options = mockCreateClient.mock.calls[0][0] as ClientOptions;
  return { client, connectionParams: options.connectionParams as ConnectionParams };
}

describe('apollo-client', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    localStorage.clear();
    mockCreateClient.mockReset();
    mockCreateClient.mockReturnValue({ subscribe: jest.fn(), dispose: jest.fn() });
    graphql.mockReset();
    graphql.mockResolvedValue(renewed);
    global.fetch = jest.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/config') return { ok: false };
      const body = JSON.stringify(await graphql(init));
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => JSON.parse(body),
        text: async () => body,
      };
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = originalFetch;
  });

  it('WebSocket connects with a renewed token', async () => {
    storeLogin(DUE);
    localStorage.setItem('lacylights_device_id', 'device-1');
    const { connectionParams } = loadClient();

    await expect(connectionParams()).resolves.toEqual({
      authorization: 'Bearer a2',
      'X-Device-Fingerprint': 'device-1',
    });
    expect(graphql).toHaveBeenCalledTimes(1);
  });

  it('WebSocket does not renew a fresh token', async () => {
    storeLogin(FRESH);
    const { connectionParams } = loadClient();

    await expect(connectionParams()).resolves.toEqual({ authorization: 'Bearer a1' });
    expect(graphql).not.toHaveBeenCalled();
  });

  it('WebSocket still connects when renewal fails', async () => {
    storeLogin(DUE);
    graphql.mockRejectedValue(new Error('offline'));
    const { connectionParams } = loadClient();

    await expect(connectionParams()).resolves.toEqual({ authorization: 'Bearer a1' });
    expect(graphql).toHaveBeenCalledTimes(1);
  });

  it('WebSocket connects when storage is blocked', async () => {
    const { connectionParams } = loadClient();
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });

    await expect(connectionParams()).resolves.toEqual({ authorization: '' });
  });

  it('WebSocket sends no token when the session ended', async () => {
    storeLogin(DUE);
    graphql.mockResolvedValue({
      data: null,
      errors: [{ message: 'session has expired', path: ['refreshToken'] }],
    });
    const { connectionParams } = loadClient();

    await expect(connectionParams()).resolves.toEqual({ authorization: '' });
  });

  it('WebSocket does nothing when signed out', async () => {
    const { connectionParams } = loadClient();

    await expect(connectionParams()).resolves.toEqual({ authorization: '' });
    expect(graphql).not.toHaveBeenCalled();
  });

  it('the app client renews and retries over HTTP', async () => {
    storeLogin(FRESH);
    graphql
      .mockResolvedValueOnce({
        data: null,
        errors: [{ message: 'not authenticated', path: ['projectCount'] }],
      })
      .mockResolvedValueOnce(renewed)
      .mockResolvedValueOnce({ data: { projectCount: 3 } });
    const { client } = loadClient();

    const { data } = await client.query({ query: gql`query P { projectCount }` });

    expect(data).toEqual({ projectCount: 3 });
    expect(graphql).toHaveBeenCalledTimes(3);
    const header = (call: number) =>
      new Headers(graphql.mock.calls[call][0].headers).get('authorization');
    expect(header(0)).toBe('Bearer a1');
    expect(header(2)).toBe('Bearer a2');
  });
});
