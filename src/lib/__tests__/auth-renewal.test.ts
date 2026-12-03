import {
  LOGIN_ENDED_EVENT,
  LOGIN_RENEWED_EVENT,
  RENEWAL_CHECK_MS,
  RENEWAL_TIMEOUT_MS,
  isRenewalDue,
  renewLogin,
  resetAuthRenewalForTests,
  setServerAuthOff,
  startRenewalTimer,
} from '../auth-renewal';
import { clearTokens, storeTokens } from '../auth-storage';

const NOW = new Date('2026-12-02T12:00:00Z').getTime();
const NOW_SECONDS = NOW / 1000;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

function base64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** An access token with the given issue and end times (in seconds). */
function jwt(iat: number, exp: number): string {
  // The name makes the payload contain "-" and "_", which plain base64 does not use.
  return `${base64url({ alg: 'HS256' })}.${base64url({ name: '>>>???ü', iat, exp })}.sig`;
}

const FIFTEEN_MINUTE_TOKEN = jwt(NOW_SECONDS, NOW_SECONDS + 15 * 60);

type Answer = { ok?: boolean; status?: number; json: () => Promise<unknown> };

const jsonAnswer = (body: unknown): Answer => ({ ok: true, status: 200, json: async () => body });
const success = (accessToken = 'a2', refreshToken = 'r2') =>
  jsonAnswer({ data: { refreshToken: { accessToken, refreshToken } } });
const failure = (message: string) =>
  jsonAnswer({ data: null, errors: [{ message, path: ['refreshToken'] }] });

/** Answers GraphQL calls. Each test sets its own answer. */
const graphql = jest.fn<Promise<Answer>, [string, RequestInit]>();

const tokens = () => [localStorage.getItem('token'), localStorage.getItem('refreshToken')];

/** A promise that the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

/** Waits until every step that does not need time to pass is done. */
const settle = () => jest.advanceTimersByTimeAsync(0);

describe('auth-renewal', () => {
  const originalFetch = global.fetch;
  const onRenewed = jest.fn();
  const onEnded = jest.fn();
  let stopTimer: (() => void) | undefined;

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    localStorage.clear();
    resetAuthRenewalForTests();
    graphql.mockReset();
    graphql.mockImplementation(async () => success());
    onRenewed.mockReset();
    onEnded.mockReset();
    global.fetch = jest.fn(async (url: string, init: RequestInit) =>
      url === '/api/config' ? { ok: false } : graphql(url, init)
    ) as unknown as typeof fetch;
    window.addEventListener(LOGIN_RENEWED_EVENT, onRenewed);
    window.addEventListener(LOGIN_ENDED_EVENT, onEnded);
  });

  afterEach(() => {
    stopTimer?.();
    stopTimer = undefined;
    window.removeEventListener(LOGIN_RENEWED_EVENT, onRenewed);
    window.removeEventListener(LOGIN_ENDED_EVENT, onEnded);
    jest.restoreAllMocks();
    jest.useRealTimers();
    global.fetch = originalFetch;
  });

  describe('renewLogin', () => {
    beforeEach(() => {
      storeTokens('a1', 'r1');
    });

    it('sends the stored refresh token without an Authorization header', async () => {
      await renewLogin();

      expect(graphql).toHaveBeenCalledTimes(1);
      const [url, init] = graphql.mock.calls[0];
      expect(url).toBe('http://localhost:4000/graphql');
      expect(init.method).toBe('POST');
      expect(init.credentials).toBe('include');
      const body = JSON.parse(init.body as string);
      expect(body.variables).toEqual({ refreshToken: 'r1' });
      expect(body.query).toContain('mutation RefreshToken');
      const headers = new Headers(init.headers);
      expect(headers.get('content-type')).toBe('application/json');
      expect(headers.has('authorization')).toBe(false);
    });

    it('shares one request between simultaneous calls', async () => {
      const outcomes = await Promise.all([renewLogin(), renewLogin(), renewLogin()]);

      expect(outcomes).toEqual(['renewed', 'renewed', 'renewed']);
      expect(graphql).toHaveBeenCalledTimes(1);

      await renewLogin();
      expect(graphql).toHaveBeenCalledTimes(2);
    });

    it('stores the new tokens and announces it', async () => {
      await expect(renewLogin()).resolves.toBe('renewed');

      expect(tokens()).toEqual(['a2', 'r2']);
      expect(onRenewed).toHaveBeenCalledTimes(1);
      expect(onEnded).not.toHaveBeenCalled();
    });

    it.each([
      'invalid token',
      'token has expired',
      'invalid token type',
      'session not found',
      'session has expired',
      'user not found',
    ])('ends the login for "%s"', async (message) => {
      graphql.mockResolvedValue(failure(message));

      await expect(renewLogin()).resolves.toBe('ended');
      expect(tokens()).toEqual([null, null]);
      expect(onEnded).toHaveBeenCalledTimes(1);
      expect(onRenewed).not.toHaveBeenCalled();
    });

    it.each<[string, () => Promise<Answer>]>([
      ['fetch rejects', () => Promise.reject(new TypeError('Failed to fetch'))],
      ['the server answers HTTP 500', async () => ({ ...failure('session not found'), ok: false, status: 500 })],
      ['the answer is invalid JSON', async () => ({ ok: true, status: 200, json: () => Promise.reject(new SyntaxError('bad JSON')) })],
      ['the error text is different', async () => failure('Invalid token')],
      ['the payload is missing', async () => jsonAnswer({ data: null })],
      ['the answer is JSON null', async () => jsonAnswer(null)],
      ['only one new token arrives', async () => jsonAnswer({ data: { refreshToken: { accessToken: 'a2' } } })],
    ])('keeps the login when %s', async (_name, answer) => {
      graphql.mockImplementation(answer);

      await expect(renewLogin()).resolves.toBe('unavailable');
      expect(tokens()).toEqual(['a1', 'r1']);
      expect(onRenewed).not.toHaveBeenCalled();
      expect(onEnded).not.toHaveBeenCalled();
    });

    it('gives up after 10 seconds and keeps the login', async () => {
      const slow = deferred<Answer>();
      graphql.mockReturnValueOnce(slow.promise);
      let outcome: string | undefined;
      void renewLogin().then((o) => { outcome = o; });

      await jest.advanceTimersByTimeAsync(RENEWAL_TIMEOUT_MS - 1);
      expect(outcome).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      expect(outcome).toBe('unavailable');
      expect(graphql.mock.calls[0][1].signal?.aborted).toBe(true);

      // An answer that arrives too late is ignored.
      slow.resolve(success());
      await settle();
      expect(tokens()).toEqual(['a1', 'r1']);
      expect(onRenewed).not.toHaveBeenCalled();

      await expect(renewLogin()).resolves.toBe('renewed');
      expect(graphql).toHaveBeenCalledTimes(2);
    });

    it('ignores an answer whose body arrives after the timeout', async () => {
      const body = deferred<unknown>();
      graphql.mockResolvedValueOnce({ ok: true, status: 200, json: () => body.promise });
      const renewal = renewLogin();

      await jest.advanceTimersByTimeAsync(RENEWAL_TIMEOUT_MS);
      await expect(renewal).resolves.toBe('unavailable');

      body.resolve({ data: null, errors: [{ message: 'session not found' }] });
      await settle();
      expect(tokens()).toEqual(['a1', 'r1']);
      expect(onEnded).not.toHaveBeenCalled();
    });

    it('gives up after 10 seconds when the config request is stuck', async () => {
      const config = deferred<{ ok: boolean }>();
      global.fetch = jest.fn((url: string, init: RequestInit) =>
        url === '/api/config' ? config.promise : graphql(url, init)
      ) as unknown as typeof fetch;

      await jest.isolateModulesAsync(async () => {
        const fresh = await import('../auth-renewal'); // nothing cached
        const renewal = fresh.renewLogin();
        await jest.advanceTimersByTimeAsync(RENEWAL_TIMEOUT_MS);
        await expect(renewal).resolves.toBe('unavailable');

        // A config answer that arrives too late must not start the request.
        config.resolve({ ok: false });
        await settle();
        expect(graphql).not.toHaveBeenCalled();
      });
    });

    it('does nothing without a refresh token', async () => {
      localStorage.removeItem('refreshToken');

      await expect(renewLogin()).resolves.toBe('none');
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('stops renewing when the server has auth off', async () => {
      localStorage.removeItem('tokenReceivedAt');
      expect(isRenewalDue()).toBe(true);
      graphql.mockResolvedValueOnce(failure('authentication is not enabled'));

      await expect(renewLogin()).resolves.toBe('none');
      expect(tokens()).toEqual(['a1', 'r1']);
      expect(isRenewalDue()).toBe(false);
      expect(onEnded).not.toHaveBeenCalled();
    });

    it('a stored renewal shows that the server has auth on', async () => {
      setServerAuthOff(true);
      await renewLogin();
      localStorage.removeItem('tokenReceivedAt');

      expect(isRenewalDue()).toBe(true);
    });

    it('stays logged out when logout happens during renewal', async () => {
      const answer = deferred<Answer>();
      graphql.mockReturnValueOnce(answer.promise);
      const renewal = renewLogin();
      await settle();
      clearTokens();
      answer.resolve(success());

      await expect(renewal).resolves.toBe('none');
      expect(tokens()).toEqual([null, null]);
      expect(localStorage.getItem('tokenReceivedAt')).toBeNull();
      expect(onRenewed).not.toHaveBeenCalled();
      expect(onEnded).not.toHaveBeenCalled();
    });

    it.each([
      ['does not overwrite tokens replaced by another tab', success()],
      ['does not clear tokens replaced by another tab', failure('session not found')],
    ])('%s', async (_name, reply) => {
      const answer = deferred<Answer>();
      graphql.mockReturnValueOnce(answer.promise);
      const renewal = renewLogin();
      await settle();
      storeTokens('a9', 'r9');
      answer.resolve(reply);

      await expect(renewal).resolves.toBe('renewed');
      expect(tokens()).toEqual(['a9', 'r9']);
      expect(onRenewed).not.toHaveBeenCalled();
      expect(onEnded).not.toHaveBeenCalled();
    });

    it('reports unavailable when the new tokens cannot be saved', async () => {
      jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('storage is full');
      });

      await expect(renewLogin()).resolves.toBe('unavailable');
      expect(onRenewed).not.toHaveBeenCalled();
    });

    it('reports unavailable when an ended login cannot be cleared', async () => {
      graphql.mockResolvedValueOnce(failure('session not found'));
      jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
        throw new Error('storage is blocked');
      });

      await expect(renewLogin()).resolves.toBe('unavailable');
      expect(onEnded).not.toHaveBeenCalled();
    });

    it('accepts new tokens even with an errors list', async () => {
      graphql.mockResolvedValueOnce(jsonAnswer({
        data: { refreshToken: { accessToken: 'a2', refreshToken: 'r2' } },
        errors: [{ message: 'x' }],
      }));

      await expect(renewLogin()).resolves.toBe('renewed');
      expect(tokens()).toEqual(['a2', 'r2']);
    });
  });

  describe('isRenewalDue', () => {
    it('is due again after a failed renewal, even with a fresh token', async () => {
      storeTokens(FIFTEEN_MINUTE_TOKEN, 'r1');
      expect(isRenewalDue()).toBe(false);

      graphql.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await renewLogin();
      expect(isRenewalDue()).toBe(true);

      graphql.mockResolvedValueOnce(success(FIFTEEN_MINUTE_TOKEN, 'r1'));
      await expect(renewLogin()).resolves.toBe('renewed');
      expect(isRenewalDue()).toBe(false);
    });

    it('is due again after a renewal that timed out', async () => {
      storeTokens(FIFTEEN_MINUTE_TOKEN, 'r1');
      graphql.mockReturnValueOnce(new Promise(() => {}));
      const renewal = renewLogin();
      await jest.advanceTimersByTimeAsync(RENEWAL_TIMEOUT_MS);
      await renewal;

      expect(isRenewalDue()).toBe(true);
    });

    it('a new login is not due because an older one failed', async () => {
      storeTokens(FIFTEEN_MINUTE_TOKEN, 'r1');
      graphql.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await renewLogin();
      expect(isRenewalDue()).toBe(true);

      storeTokens(jwt(NOW_SECONDS, NOW_SECONDS + 900), 'r5');
      expect(isRenewalDue()).toBe(false);
    });

    it('is due with a refresh token but no access token', () => {
      storeTokens(FIFTEEN_MINUTE_TOKEN, 'r1');
      localStorage.removeItem('token');
      expect(isRenewalDue()).toBe(true);
    });

    it('is never due without a refresh token', () => {
      storeTokens(FIFTEEN_MINUTE_TOKEN, 'r1');
      localStorage.removeItem('refreshToken');
      jest.setSystemTime(NOW + HOUR);
      expect(isRenewalDue()).toBe(false);
    });

    it('is due at two thirds of the token lifetime', () => {
      storeTokens(FIFTEEN_MINUTE_TOKEN, 'r1');
      jest.setSystemTime(NOW + 9 * MINUTE + 59 * SECOND);
      expect(isRenewalDue()).toBe(false);
      jest.setSystemTime(NOW + 10 * MINUTE);
      expect(isRenewalDue()).toBe(true);
    });

    it('uses the lifetime of a short token', () => {
      storeTokens(jwt(NOW_SECONDS, NOW_SECONDS + 60), 'r1');
      jest.setSystemTime(NOW + 39 * SECOND);
      expect(isRenewalDue()).toBe(false);
      jest.setSystemTime(NOW + 40 * SECOND);
      expect(isRenewalDue()).toBe(true);
    });

    it('uses the lifetime of a long token', () => {
      storeTokens(jwt(NOW_SECONDS, NOW_SECONDS + 3600), 'r1');
      jest.setSystemTime(NOW + 39 * MINUTE);
      expect(isRenewalDue()).toBe(false);
      jest.setSystemTime(NOW + 40 * MINUTE);
      expect(isRenewalDue()).toBe(true);
    });

    it('ignores a wrong browser clock', () => {
      const year = 365 * 24 * 3600;
      storeTokens(jwt(NOW_SECONDS - year, NOW_SECONDS - year + 900), 'r1');
      expect(isRenewalDue()).toBe(false);
      storeTokens(jwt(NOW_SECONDS + year, NOW_SECONDS + year + 900), 'r1');
      expect(isRenewalDue()).toBe(false);
    });

    it('is due when the receive time is missing or in the future', () => {
      storeTokens(FIFTEEN_MINUTE_TOKEN, 'r1');
      localStorage.removeItem('tokenReceivedAt');
      expect(isRenewalDue()).toBe(true);
      localStorage.setItem('tokenReceivedAt', String(NOW + 1));
      expect(isRenewalDue()).toBe(true);
    });

    it.each([
      ['it cannot read', 'opaque'],
      ['without times', `${base64url({})}.${base64url({})}.sig`],
      ['with a null payload', `${base64url({})}.${base64url(null)}.sig`],
      ['that ends before it starts', jwt(NOW_SECONDS, NOW_SECONDS - 60)],
      ['that never ends', `${base64url({})}.${Buffer.from('{"iat":1,"exp":1e999}').toString('base64url')}.sig`],
    ])('uses 15 minutes for a token %s', (_name, token) => {
      storeTokens(token, 'r1');
      jest.setSystemTime(NOW + 9 * MINUTE + 59 * SECOND);
      expect(isRenewalDue()).toBe(false);
      jest.setSystemTime(NOW + 10 * MINUTE);
      expect(isRenewalDue()).toBe(true);
    });
  });

  describe('startRenewalTimer', () => {
    const start = () => {
      stopTimer = startRenewalTimer();
    };

    beforeEach(() => {
      storeTokens(FIFTEEN_MINUTE_TOKEN, 'r1');
      graphql.mockImplementation(async () => success(FIFTEEN_MINUTE_TOKEN, 'r2'));
    });

    it('timer renews early', async () => {
      start();
      await jest.advanceTimersByTimeAsync(9 * MINUTE + 45 * SECOND);
      expect(graphql).toHaveBeenCalledTimes(0);
      await jest.advanceTimersByTimeAsync(30 * SECOND);
      expect(graphql).toHaveBeenCalledTimes(1);
    });

    it('checks right away', async () => {
      localStorage.removeItem('tokenReceivedAt');
      start();
      await settle();
      expect(graphql).toHaveBeenCalledTimes(1);
    });

    it('timer retries after the network was down', async () => {
      graphql.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      start();
      await jest.advanceTimersByTimeAsync(10 * MINUTE);
      expect(graphql).toHaveBeenCalledTimes(1);
      expect(tokens()[1]).toBe('r1');

      await jest.advanceTimersByTimeAsync(RENEWAL_CHECK_MS);
      expect(graphql).toHaveBeenCalledTimes(2);
      expect(tokens()[1]).toBe('r2');
    });

    it('tries only once per check while the new tokens cannot be saved', async () => {
      localStorage.removeItem('tokenReceivedAt');
      jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('storage is full');
      });
      start();
      await jest.advanceTimersByTimeAsync(MINUTE);

      expect(graphql.mock.calls.length).toBeGreaterThan(1);
      expect(graphql.mock.calls.length).toBeLessThanOrEqual(5);
    });

    it.each<[string, () => void]>([
      ['the tab becomes visible', () => document.dispatchEvent(new Event('visibilitychange'))],
      ['the network returns', () => window.dispatchEvent(new Event('online'))],
      ['the page is shown', () => window.dispatchEvent(new Event('pageshow'))],
    ])('checks when %s', async (_name, trigger) => {
      start();
      jest.setSystemTime(NOW + 11 * MINUTE);
      await settle();
      expect(graphql).toHaveBeenCalledTimes(0);

      trigger();
      await settle();
      expect(graphql).toHaveBeenCalledTimes(1);
    });

    it('does not check when the tab becomes hidden', async () => {
      start();
      jest.setSystemTime(NOW + 11 * MINUTE);
      jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      await settle();
      expect(graphql).toHaveBeenCalledTimes(0);
    });

    it('catches up after sleep', async () => {
      start();
      jest.setSystemTime(NOW + HOUR);
      await jest.advanceTimersByTimeAsync(RENEWAL_CHECK_MS);
      expect(graphql).toHaveBeenCalledTimes(1);
    });

    it('stop() ends all checks', async () => {
      start();
      stopTimer?.();
      await jest.advanceTimersByTimeAsync(HOUR);
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('pageshow'));
      await settle();
      expect(isRenewalDue()).toBe(true);
      expect(graphql).toHaveBeenCalledTimes(0);
    });

    it('timer does nothing with auth off or a device-only login', async () => {
      setServerAuthOff(true);
      start();
      await jest.advanceTimersByTimeAsync(HOUR);
      expect(graphql).toHaveBeenCalledTimes(0);

      setServerAuthOff(false);
      localStorage.removeItem('refreshToken');
      await jest.advanceTimersByTimeAsync(HOUR);
      expect(graphql).toHaveBeenCalledTimes(0);
    });
  });
});
