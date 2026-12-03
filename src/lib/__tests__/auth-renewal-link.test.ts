import { ApolloLink, FetchResult, Observable, Operation, execute, from, gql } from '@apollo/client';
import type { DocumentNode, GraphQLFormattedError } from 'graphql';
import { isRenewalDue, renewLogin } from '@/lib/auth-renewal';
import type { RenewalOutcome } from '@/lib/auth-renewal';
import { authRenewalLink, isSafeToRetry, resetAuthRenewalLink } from '../auth-renewal-link';

jest.mock('@/lib/auth-renewal', () => ({
  renewLogin: jest.fn(),
  isRenewalDue: jest.fn(),
}));

const mockRenewLogin = renewLogin as jest.MockedFunction<typeof renewLogin>;
const mockIsRenewalDue = isRenewalDue as jest.MockedFunction<typeof isRenewalDue>;

const QUERY = gql`query Q { userGroup { members { id } } }`;
const NEXT_CUE = gql`mutation NextCue { nextCue }`;
const TWO_FIELDS = gql`mutation Two { a b }`;
const SUBSCRIPTION = gql`subscription S { dmxOutputChanged }`;

const refusal = (path?: (string | number)[]): GraphQLFormattedError => ({
  message: 'not authenticated',
  ...(path && { path }),
});
const refused = (...paths: (string | number)[][]): FetchResult => ({
  data: null,
  errors: paths.map((path) => refusal(path)),
});
const ok = (data: Record<string, unknown> = { done: true }): FetchResult => ({ data });

/** Sets the header from storage, as the app's own auth link does. */
const fakeAuthLink = new ApolloLink((operation, forward) => {
  const token = localStorage.getItem('token');
  operation.setContext({ headers: { authorization: token ? `Bearer ${token}` : '' } });
  return forward(operation);
});

/** Stands in for the server. Gets the call number (from 1) and the request. */
const server = jest.fn<FetchResult | Error | Observable<FetchResult>, [number, Operation]>();
/** The authorization header of every request that reached the server. */
let sentHeaders: string[] = [];

const terminatingLink = new ApolloLink((operation) => {
  sentHeaders.push(operation.getContext().headers.authorization);
  const answer = server(sentHeaders.length, operation);
  if (answer instanceof Error) return new Observable((observer) => observer.error(answer));
  if (answer instanceof Observable) return answer;
  return Observable.of(answer);
});

const link = from([authRenewalLink, fakeAuthLink, terminatingLink]);

interface Outcome {
  results: FetchResult[];
  error?: Error;
  completed: boolean;
}

/** Sends a request and waits until its stream ends. */
function send(query: DocumentNode, variables = {}): Promise<Outcome> {
  return new Promise((resolve) => {
    const results: FetchResult[] = [];
    execute(link, { query, variables }).subscribe({
      next: (result) => results.push(result),
      error: (error) => resolve({ results, error, completed: false }),
      complete: () => resolve({ results, completed: true }),
    });
  });
}

/** Makes the server answer with these, one per request. The last one repeats. */
function script(...answers: (FetchResult | Error)[]): void {
  server.mockImplementation((call) => answers[Math.min(call, answers.length) - 1]);
}

/** Makes renewal store a new token each time: a2, a3, ... */
function renewalStoresNewTokens(): void {
  let version = 1;
  mockRenewLogin.mockImplementation(async () => {
    version += 1;
    localStorage.setItem('token', `a${version}`);
    return 'renewed';
  });
}

/** A promise that the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('authRenewalLink', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('token', 'a1');
    resetAuthRenewalLink();
    sentHeaders = [];
    server.mockReset();
    mockRenewLogin.mockReset();
    mockIsRenewalDue.mockReset();
    mockIsRenewalDue.mockReturnValue(false);
    renewalStoresNewTokens();
  });

  const expectNotRetried = (outcome: Outcome, result: FetchResult) => {
    expect(outcome).toEqual({ results: [result], completed: true });
    expect(sentHeaders).toHaveLength(1);
    expect(mockRenewLogin).not.toHaveBeenCalled();
  };

  describe('retrying', () => {
    it('renews once and retries a query once', async () => {
      const data = ok({ userGroup: { members: [] } });
      script(refused(['userGroup']), data);

      await expect(send(QUERY)).resolves.toEqual({ results: [data], completed: true });
      expect(sentHeaders).toEqual(['Bearer a1', 'Bearer a2']);
      expect(mockRenewLogin).toHaveBeenCalledTimes(1);
    });

    it('retries a cue GO mutation refused at the root', async () => {
      const data = ok({ nextCue: true });
      script(refused(['nextCue']), data);

      await expect(send(NEXT_CUE)).resolves.toEqual({ results: [data], completed: true });
      expect(sentHeaders).toEqual(['Bearer a1', 'Bearer a2']);
    });

    it('retries only once', async () => {
      const refusedGo = refused(['nextCue']);
      // Answers "ok" from the sixth request on, so that endless retries end too.
      script(refusedGo, refusedGo, refusedGo, refusedGo, refusedGo, ok());

      await expect(send(NEXT_CUE)).resolves.toEqual({ results: [refusedGo], completed: true });
      expect(sentHeaders).toHaveLength(2);
      expect(mockRenewLogin).toHaveBeenCalledTimes(1);
    });

    it('retries when every root field was refused', async () => {
      script(refused(['a'], ['b']), ok());

      await expect(send(TWO_FIELDS)).resolves.toEqual({ results: [ok()], completed: true });
      expect(sentHeaders).toHaveLength(2);
    });

    it('matches aliases and root fragments', async () => {
      const query = gql`
        mutation Mixed {
          x: nextCue
          ...Rest
          ... on Mutation { z: stopCueList }
        }
        fragment Rest on Mutation { y: fadeToBlack }
      `;
      script(refused(['x'], ['y'], ['z']), ok());

      await expect(send(query)).resolves.toEqual({ results: [ok()], completed: true });
      expect(sentHeaders).toHaveLength(2);
    });

    it('retries a query with a nested refusal', async () => {
      script(refused(['userGroup', 'members']), ok());

      await expect(send(QUERY)).resolves.toEqual({ results: [ok()], completed: true });
      expect(sentHeaders).toHaveLength(2);
    });

    it('uses a token that was renewed meanwhile', async () => {
      server.mockImplementation((call) => {
        if (call > 1) return ok();
        localStorage.setItem('token', 'a2');
        return refused(['nextCue']);
      });

      await expect(send(NEXT_CUE)).resolves.toEqual({ results: [ok()], completed: true });
      expect(sentHeaders).toEqual(['Bearer a1', 'Bearer a2']);
      expect(mockRenewLogin).not.toHaveBeenCalled();
    });

    it('renews when no access token was sent', async () => {
      localStorage.clear();
      localStorage.setItem('refreshToken', 'r1');
      script(refused(['nextCue']), ok());

      await expect(send(NEXT_CUE)).resolves.toEqual({ results: [ok()], completed: true });
      expect(mockRenewLogin).toHaveBeenCalledTimes(1);
      expect(sentHeaders).toEqual(['', 'Bearer a2']);
    });

    it('handles many requests refused together', async () => {
      const shared = deferred<RenewalOutcome>();
      mockRenewLogin.mockReturnValue(shared.promise);
      const answered = new Set<number>();
      server.mockImplementation((_, { variables }) => {
        if (answered.has(variables.n)) return ok({ nextCue: variables.n });
        answered.add(variables.n);
        return refused(['nextCue']);
      });

      const requests = [1, 2, 3, 4, 5].map((n) => send(NEXT_CUE, { n }));
      await settle();
      expect(sentHeaders).toHaveLength(5);

      localStorage.setItem('token', 'a2');
      shared.resolve('renewed');

      expect(await Promise.all(requests)).toEqual(
        [1, 2, 3, 4, 5].map((n) => ({ results: [ok({ nextCue: n })], completed: true }))
      );
      expect(sentHeaders).toHaveLength(10);
    });

    it('passes a failed retry through', async () => {
      const offline = new Error('offline');
      script(refused(['nextCue']), offline);

      await expect(send(NEXT_CUE)).resolves.toEqual({
        results: [],
        error: offline,
        completed: false,
      });
      expect(sentHeaders).toHaveLength(2);
    });
  });

  describe('not retrying', () => {
    it('passes a success through', async () => {
      script(ok());

      expectNotRetried(await send(NEXT_CUE), ok());
    });

    it('does not retry a mutation when one root field returned a result', async () => {
      const result = { data: { a: null, b: true }, errors: [refusal(['a'])] };
      script(result);

      expectNotRetried(await send(TWO_FIELDS), result);
    });

    it('does not retry when data is null but one root field has no error', async () => {
      script(refused(['a']));

      expectNotRetried(await send(TWO_FIELDS), refused(['a']));
    });

    it('does not retry a mutation with a nested refusal', async () => {
      const query = gql`mutation U { updateLook { project { id } } }`;
      const result = refused(['updateLook', 'project']);
      script(result);

      expectNotRetried(await send(query), result);
    });

    it('does not retry a mutation refused without a path', async () => {
      const result = { data: null, errors: [refusal()] };
      script(result);

      expectNotRetried(await send(NEXT_CUE), result);
    });

    it('does not retry a mutation that also has another error', async () => {
      const result = {
        data: null,
        errors: [refusal(['nextCue']), { message: 'boom', path: ['nextCue'] }],
      };
      script(result);

      expectNotRetried(await send(NEXT_CUE), result);
    });

    it.each([
      'not authorized',
      'Not authenticated',
      'x: not authenticated',
      'authentication is not enabled',
    ])('ignores "%s"', async (message) => {
      const queryResult = { data: null, errors: [{ message, path: ['userGroup'] }] };
      script(queryResult);
      expectNotRetried(await send(QUERY), queryResult);

      sentHeaders = [];
      const mutationResult = { data: null, errors: [{ message, path: ['nextCue'] }] };
      script(mutationResult);
      expectNotRetried(await send(NEXT_CUE), mutationResult);
    });

    it('passes network errors through', async () => {
      const offline = new Error('not authenticated');
      script(offline);

      await expect(send(QUERY)).resolves.toEqual({
        results: [],
        error: offline,
        completed: false,
      });
      expect(sentHeaders).toHaveLength(1);
      expect(mockRenewLogin).not.toHaveBeenCalled();
    });

    it('does not retry when a network error follows the refusal', async () => {
      // Apollo's HTTP link does this when a failed response has a readable body.
      const serverError = new Error('status 500');
      server.mockReturnValue(new Observable((observer) => {
        observer.next(refused(['nextCue']));
        observer.error(serverError);
      }));

      await expect(send(NEXT_CUE)).resolves.toEqual({
        results: [refused(['nextCue'])],
        error: serverError,
        completed: false,
      });
      await settle();
      expect(sentHeaders).toHaveLength(1);
    });

    it.each([
      ['login', gql`mutation NextCue { login { accessToken } }`],
      ['register', gql`mutation NextCue { register { accessToken } }`],
      ['refreshToken', gql`mutation NextCue { refreshToken { accessToken } }`],
    ])('never renews for %s', async (field, query) => {
      script(refused([field]));

      expectNotRetried(await send(query), refused([field]));
    });

    it('never renews for an aliased login', async () => {
      script(refused(['nextCue']));

      const query = gql`mutation M { nextCue: login { accessToken } }`;
      expectNotRetried(await send(query), refused(['nextCue']));
    });

    it('never renews for a login inside a fragment', async () => {
      script(refused(['login']));

      const query = gql`
        mutation M { ...F }
        fragment F on Mutation { login { accessToken } }
      `;
      expectNotRetried(await send(query), refused(['login']));
    });

    it('never renews for a subscription', async () => {
      script(refused(['dmxOutputChanged']));

      expectNotRetried(await send(SUBSCRIPTION), refused(['dmxOutputChanged']));
    });

    it.each<RenewalOutcome>(['ended', 'unavailable', 'none'])(
      'does not retry when renewal is %s',
      async (outcome) => {
        mockRenewLogin.mockReset();
        mockRenewLogin.mockResolvedValue(outcome);
        script(refused(['nextCue']));

        await expect(send(NEXT_CUE)).resolves.toEqual({
          results: [refused(['nextCue'])],
          completed: true,
        });
        expect(sentHeaders).toHaveLength(1);
      }
    );

    it('does not keep renewing for a device login', async () => {
      script(refused(['userGroup']));

      for (let i = 0; i < 5; i++) {
        await expect(send(QUERY)).resolves.toEqual({
          results: [refused(['userGroup'])],
          completed: true,
        });
      }
      expect(mockRenewLogin).toHaveBeenCalledTimes(1);

      localStorage.setItem('token', 'new login');
      await send(QUERY);
      expect(mockRenewLogin).toHaveBeenCalledTimes(2);
    });

    it('renews a token that did not help before once it is due', async () => {
      script(refused(['userGroup']));
      await send(QUERY);
      await send(QUERY);
      expect(mockRenewLogin).toHaveBeenCalledTimes(1);

      mockIsRenewalDue.mockReturnValue(true);
      await send(QUERY);
      expect(mockRenewLogin).toHaveBeenCalledTimes(2);
    });
  });

  it('remembers the refused token, not one stored while the retry was running', async () => {
    server.mockImplementation((call) => {
      // The timer stores a3 while the retry, sent with a2, is running.
      if (call === 2) localStorage.setItem('token', 'a3');
      return refused(['userGroup']);
    });
    await send(QUERY);
    expect(sentHeaders).toEqual(['Bearer a1', 'Bearer a2']);

    // a3 was never tried, so a refusal of it renews.
    await send(QUERY);
    expect(mockRenewLogin).toHaveBeenCalledTimes(2);
  });

  describe('unsubscribing', () => {
    it('does not send the request after unsubscribe', async () => {
      const renewal = deferred<RenewalOutcome>();
      mockRenewLogin.mockReset();
      mockRenewLogin.mockReturnValue(renewal.promise);
      script(refused(['nextCue']), ok());
      const next = jest.fn();

      const subscription = execute(link, { query: NEXT_CUE }).subscribe(next);
      await settle();
      expect(mockRenewLogin).toHaveBeenCalledTimes(1);

      subscription.unsubscribe();
      renewal.resolve('renewed');
      await settle();

      expect(sentHeaders).toHaveLength(1);
      expect(next).not.toHaveBeenCalled();
    });

    it('cancels the request that is running', async () => {
      const cancelled = jest.fn();
      const running = () => new Observable<FetchResult>(() => cancelled);
      server.mockImplementation((call) => (call === 2 ? refused(['nextCue']) : running()));

      const first = execute(link, { query: NEXT_CUE }).subscribe(() => {});
      await settle();
      first.unsubscribe();
      expect(cancelled).toHaveBeenCalledTimes(1);

      const retried = execute(link, { query: NEXT_CUE }).subscribe(() => {});
      await settle();
      expect(sentHeaders).toHaveLength(3);
      retried.unsubscribe();
      expect(cancelled).toHaveBeenCalledTimes(2);
    });
  });
});

describe('isSafeToRetry', () => {
  it('is false without errors', () => {
    expect(isSafeToRetry(QUERY, [])).toBe(false);
    expect(isSafeToRetry(NEXT_CUE, [])).toBe(false);
  });

  it('is false for a subscription', () => {
    expect(isSafeToRetry(SUBSCRIPTION, [refusal(['dmxOutputChanged'])])).toBe(false);
  });

  it('is false when an error names a field that was not requested', () => {
    expect(isSafeToRetry(NEXT_CUE, [refusal(['nextCue']), refusal(['other'])])).toBe(false);
  });

  it('is true for a query with one refusal among other errors', () => {
    expect(isSafeToRetry(QUERY, [{ message: 'boom' }, refusal()])).toBe(true);
  });
});
