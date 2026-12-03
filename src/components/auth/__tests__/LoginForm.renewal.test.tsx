import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { LOGIN_ENDED_EVENT, LOGIN_RENEWED_EVENT } from '@/lib/auth-renewal';
import { clearTokens, getRefreshToken, storeTokens } from '@/lib/auth-storage';
import { openPage, reloadPage } from '@/lib/page-load';
import LoginForm from '../LoginForm';

jest.mock('@/lib/page-load', () => ({ reloadPage: jest.fn(), openPage: jest.fn() }));

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));

const mockLogin = jest.fn();
jest.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ login: mockLogin }) }));

/** What the browser sends to this tab after another tab changed the login. */
const storageEvent = (oldValue: string | null, newValue: string | null) =>
  act(() => {
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'refreshToken', oldValue, newValue, storageArea: localStorage })
    );
  });
const storeElsewhere = (token: string) => {
  const oldToken = getRefreshToken();
  storeTokens(token, token);
  storageEvent(oldToken, token);
};
const dispatch = (name: string) => act(() => { window.dispatchEvent(new CustomEvent(name)); });

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });

const expectNoPageLoad = () => {
  for (const load of [openPage, reloadPage, mockRouter.push, mockRouter.replace]) {
    expect(load).not.toHaveBeenCalled();
  }
};

describe('LoginForm when the login changes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  it.each([
    ['the wanted page', '/looks/?a=1', '/looks/?a=1'],
    ['the home page if none was wanted', undefined, '/'],
  ])('opens %s once after a sign-in on another tab', (_name, redirectTo, expected) => {
    render(<LoginForm redirectTo={redirectTo} />);
    storeElsewhere('r1');

    expect(jest.mocked(openPage).mock.calls).toEqual([[expected]]);
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it.each([
    ['e-mail', 'Email Address', 'a@example.com'],
    ['password', 'Password', 'secret'],
  ])('keeps a typed %s after a sign-in on another tab', (_name, label, value) => {
    render(<LoginForm redirectTo="/looks/" />);
    type(label, value);
    storeElsewhere('r1');

    expectNoPageLoad();
    expect(field(label).value).toBe(value);
  });

  it('goes on after a sign-in on another tab if the typed text was deleted', () => {
    render(<LoginForm redirectTo="/looks/" />);
    type('Email Address', 'a@example.com');
    type('Email Address', '');
    storeElsewhere('r1');

    expect(jest.mocked(openPage).mock.calls).toEqual([['/looks/']]);
  });

  it('stays while its own sign-in is running', async () => {
    let finish = () => {};
    mockLogin.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    render(<LoginForm redirectTo="/looks/" />);
    type('Email Address', 'a@example.com');
    type('Password', 'secret');
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    storeElsewhere('r1');
    expectNoPageLoad();

    await act(async () => { finish(); });
    expect(mockRouter.push.mock.calls).toEqual([['/looks/']]);
    expect(openPage).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    ['a normal renewal on another tab', () => storeElsewhere('r2')],
    ['a normal renewal on this tab', () => dispatch(LOGIN_RENEWED_EVENT)],
    ['an ended login', () => dispatch(LOGIN_ENDED_EVENT)],
    ['a sign-out on another tab', () => { clearTokens(); storageEvent('r1', null); }],
    ['a sign-in that is already over', () => { clearTokens(); storageEvent(null, 'r2'); }],
  ])('does nothing at %s', (_name, change) => {
    storeTokens('r1', 'r1');
    render(<LoginForm redirectTo="/looks/" />);
    change();

    expectNoPageLoad();
  });

  it('does nothing once the page was left', () => {
    render(<LoginForm redirectTo="/looks/" />).unmount();
    storeElsewhere('r1');

    expectNoPageLoad();
  });
});
