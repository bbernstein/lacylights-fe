import { act, renderHook } from '@testing-library/react';
import {
  LOGIN_ENDED_EVENT,
  LOGIN_RENEWED_EVENT,
  RENEWAL_CHECK_MS,
  resetAuthRenewalForTests,
  setServerAuthOff,
  startRenewalTimer,
} from '@/lib/auth-renewal';
import { loginUrlForCurrentPage, useLoginRenewal } from '../useLoginRenewal';

// The real module, with a counter on startRenewalTimer.
jest.mock('@/lib/auth-renewal', () => {
  const actual = jest.requireActual('@/lib/auth-renewal');
  return { ...actual, startRenewalTimer: jest.fn(actual.startRenewalTimer) };
});

/** Counts renewal requests. They all fail, so that each check tries again. */
const refreshFetch = jest.fn();

const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const dispatch = (name: string) => act(() => { window.dispatchEvent(new CustomEvent(name)); });

describe('useLoginRenewal', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    resetAuthRenewalForTests();
    refreshFetch.mockReset();
    global.fetch = jest.fn(async (url: string) => {
      if (url !== '/api/config') refreshFetch();
      return { ok: false };
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    jest.useRealTimers();
    global.fetch = originalFetch;
    window.history.pushState({}, '', '/');
  });

  it('starts and stops the timer with runTimer', async () => {
    // No receive time, so a renewal is due.
    localStorage.setItem('token', 'a1');
    localStorage.setItem('refreshToken', 'r1');

    const { rerender, unmount } = renderHook(
      ({ runTimer }) => useLoginRenewal({ listen: false, runTimer }),
      { initialProps: { runTimer: false } }
    );
    await advance(RENEWAL_CHECK_MS * 2);
    expect(refreshFetch).toHaveBeenCalledTimes(0);

    rerender({ runTimer: true });
    await advance(0);
    expect(refreshFetch).toHaveBeenCalledTimes(1);

    rerender({ runTimer: false });
    await advance(RENEWAL_CHECK_MS * 2);
    expect(refreshFetch).toHaveBeenCalledTimes(1);

    rerender({ runTimer: true });
    await advance(0);
    expect(refreshFetch).toHaveBeenCalledTimes(2);

    unmount();
    await advance(RENEWAL_CHECK_MS * 2);
    expect(refreshFetch).toHaveBeenCalledTimes(2);
  });

  it('does not restart when callbacks change', () => {
    (startRenewalTimer as jest.Mock).mockClear();
    const { rerender } = renderHook(() =>
      useLoginRenewal({ listen: true, runTimer: true, onEnded: () => {}, onRenewed: () => {} })
    );

    for (let i = 0; i < 5; i += 1) rerender();

    expect(startRenewalTimer).toHaveBeenCalledTimes(1);
  });

  it('calls the latest callbacks', () => {
    const old = { onEnded: jest.fn(), onRenewed: jest.fn() };
    const latest = { onEnded: jest.fn(), onRenewed: jest.fn() };
    const { rerender, unmount } = renderHook(
      (props: { listen: boolean; onEnded: () => void; onRenewed: () => void }) =>
        useLoginRenewal({ runTimer: false, ...props }),
      { initialProps: { listen: true, ...old } }
    );
    rerender({ listen: true, ...latest });

    dispatch(LOGIN_ENDED_EVENT);
    expect(latest.onEnded).toHaveBeenCalledTimes(1);
    expect(latest.onRenewed).toHaveBeenCalledTimes(0);

    dispatch(LOGIN_RENEWED_EVENT);
    expect(latest.onEnded).toHaveBeenCalledTimes(1);
    expect(latest.onRenewed).toHaveBeenCalledTimes(1);

    rerender({ listen: false, ...latest });
    dispatch(LOGIN_ENDED_EVENT);
    dispatch(LOGIN_RENEWED_EVENT);

    rerender({ listen: true, ...latest });
    unmount();
    dispatch(LOGIN_ENDED_EVENT);
    dispatch(LOGIN_RENEWED_EVENT);

    expect(latest.onEnded).toHaveBeenCalledTimes(1);
    expect(latest.onRenewed).toHaveBeenCalledTimes(1);
    expect(old.onEnded).not.toHaveBeenCalled();
    expect(old.onRenewed).not.toHaveBeenCalled();
  });

  describe('when another tab changes the login', () => {
    const calls: string[] = [];
    const onEnded = () => calls.push('ended');
    const onRenewed = () => calls.push('renewed');

    /** What the browser sends to this tab after another tab changed the storage. */
    const storageEvent = (init: StorageEventInit) =>
      act(() => {
        window.dispatchEvent(
          new StorageEvent('storage', { key: 'refreshToken', storageArea: localStorage, ...init })
        );
      });
    const listen = () =>
      renderHook(
        (props: { listen: boolean }) =>
          useLoginRenewal({ runTimer: false, onEnded, onRenewed, ...props }),
        { initialProps: { listen: true } }
      );

    beforeEach(() => {
      calls.length = 0;
    });

    it('reports a removed login as ended', () => {
      listen();
      storageEvent({ oldValue: 'r1', newValue: null });
      expect(calls).toEqual(['ended']);
    });

    it('reports cleared storage as ended', () => {
      listen();
      storageEvent({ key: null });
      expect(calls).toEqual(['ended']);
    });

    it('reports new tokens as renewed', () => {
      listen();
      localStorage.setItem('refreshToken', 'r2');
      storageEvent({ oldValue: 'r1', newValue: 'r2' });
      expect(calls).toEqual(['renewed']);
    });

    it('tells a sign-in from a renewal', () => {
      const signIns: boolean[] = [];
      renderHook(() =>
        useLoginRenewal({
          listen: true,
          runTimer: false,
          onRenewed: (isSignIn) => signIns.push(isSignIn),
        })
      );
      localStorage.setItem('refreshToken', 'r2');
      storageEvent({ oldValue: 'r1', newValue: 'r2' });
      storageEvent({ oldValue: null, newValue: 'r2' });
      storageEvent({ oldValue: 'r1', newValue: null });
      storageEvent({ key: null });
      dispatch(LOGIN_RENEWED_EVENT);
      expect(signIns).toEqual([false, true, false, false, false]);
    });

    it('reports both when a new login replaced the removed one', () => {
      listen();
      localStorage.setItem('refreshToken', 'r2');
      storageEvent({ oldValue: 'r1', newValue: null });
      expect(calls).toEqual(['ended', 'renewed']);
    });

    it('ignores new tokens that are already gone again', () => {
      listen();
      storageEvent({ oldValue: 'r1', newValue: 'r2' });
      expect(calls).toEqual([]);
    });

    it('ignores other keys and other storage', () => {
      listen();
      storageEvent({ key: 'token', newValue: null });
      storageEvent({ key: 'theme', newValue: null });
      storageEvent({ storageArea: sessionStorage, key: null });
      expect(calls).toEqual([]);
    });

    it('ignores a removed login when the server has auth off', () => {
      setServerAuthOff(true);
      listen();
      storageEvent({ oldValue: 'r1', newValue: null });
      expect(calls).toEqual([]);
    });

    it('stops listening', () => {
      const { rerender, unmount } = listen();
      rerender({ listen: false });
      storageEvent({ oldValue: 'r1', newValue: null });
      rerender({ listen: true });
      unmount();
      storageEvent({ oldValue: 'r1', newValue: null });
      expect(calls).toEqual([]);
    });
  });

  it('builds the login URL', () => {
    window.history.pushState({}, '', '/player/x/?a=1');
    expect(loginUrlForCurrentPage()).toBe('/login?redirect=%2Fplayer%2Fx%2F%3Fa%3D1');

    window.history.pushState({}, '', '/login');
    expect(loginUrlForCurrentPage()).toBeNull();

    window.history.pushState({}, '', '/login/');
    expect(loginUrlForCurrentPage()).toBeNull();
  });
});
