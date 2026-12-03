import {
  ACCESS_TOKEN_KEY,
  REFRESH_TOKEN_KEY,
  TOKEN_RECEIVED_AT_KEY,
  clearTokens,
  getAccessToken,
  getRefreshToken,
  getTokenReceivedAt,
  storeTokens,
} from '../auth-storage';

const NOW = new Date('2026-12-02T12:00:00Z').getTime();

describe('auth-storage', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    clearTokens();
    localStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('keeps the existing key names', () => {
    expect(ACCESS_TOKEN_KEY).toBe('token');
    expect(REFRESH_TOKEN_KEY).toBe('refreshToken');
    expect(TOKEN_RECEIVED_AT_KEY).toBe('tokenReceivedAt');
  });

  it('storeTokens saves both tokens, the receive time and the session cookie', () => {
    expect(storeTokens('a1', 'r1')).toBe(true);

    expect(localStorage.getItem('token')).toBe('a1');
    expect(localStorage.getItem('refreshToken')).toBe('r1');
    expect(localStorage.getItem('tokenReceivedAt')).toBe(String(NOW));
    expect(document.cookie).toContain('lacylights_token=1');
    expect(getAccessToken()).toBe('a1');
    expect(getRefreshToken()).toBe('r1');
    expect(getTokenReceivedAt()).toBe(NOW);
  });

  it('storeTokens returns false when storage throws', () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage is full');
    });

    expect(storeTokens('a1', 'r1')).toBe(false);
  });

  it('storeTokens keeps the old receive time when it stops halfway', () => {
    storeTokens('a1', 'r1');
    jest.setSystemTime(NOW + 60_000);
    const setItem = Storage.prototype.setItem;
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === 'refreshToken') throw new Error('storage is full');
      setItem.call(this, key, value);
    });

    expect(storeTokens('a2', 'r2')).toBe(false);
    expect(getAccessToken()).toBe('a2');
    expect(getRefreshToken()).toBe('r1');
    expect(getTokenReceivedAt()).toBe(NOW);
  });

  it('clearTokens removes all three keys', () => {
    storeTokens('a1', 'r1');
    clearTokens();

    expect(localStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('refreshToken')).toBeNull();
    expect(localStorage.getItem('tokenReceivedAt')).toBeNull();
    expect(document.cookie).not.toContain('lacylights_token');
  });

  it.each(['soon', '', 'Infinity'])('has no receive time when the stored value is "%s"', (value) => {
    localStorage.setItem('tokenReceivedAt', value);
    expect(getTokenReceivedAt()).toBeNull();
  });

  it('reads nothing, without throwing, when storage throws', () => {
    storeTokens('a1', 'r1');
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage is blocked');
    });
    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('storage is blocked');
    });

    expect(getAccessToken()).toBeNull();
    expect(getRefreshToken()).toBeNull();
    expect(getTokenReceivedAt()).toBeNull();
    expect(() => clearTokens()).not.toThrow();
  });
});
