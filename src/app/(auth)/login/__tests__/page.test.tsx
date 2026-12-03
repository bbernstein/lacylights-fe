import React from 'react';
import { render, screen } from '@testing-library/react';
import LoginPage from '../page';

let search = '';
const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(search),
}));

jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: false, isAuthEnabled: true, isLoading: false }),
}));

jest.mock('@/components/auth/LoginForm', () => ({
  __esModule: true,
  default: ({ redirectTo }: { redirectTo: string }) => <p data-testid="redirect">{redirectTo}</p>,
}));

describe('LoginPage', () => {
  const redirectFor = (wanted: string) => {
    search = `redirect=${encodeURIComponent(wanted)}`;
    render(<LoginPage />);
    return screen.getByTestId('redirect').textContent;
  };

  it.each(['/', '/looks/', '/looks/?a=1&b=//c', '/looks/a\\b/'])(
    'passes on a page of this app: %s',
    (wanted) => {
      expect(redirectFor(wanted)).toBe(wanted);
    }
  );

  it.each([
    'looks',
    'https://example.com/',
    '//example.com/',
    '/\\example.com/',
    '/\t/example.com/',
    '//[',
  ])('opens the home page for anything else: %j', (wanted) => {
    expect(redirectFor(wanted)).toBe('/');
  });

  it('opens the home page if no page was wanted', () => {
    search = '';
    render(<LoginPage />);
    expect(screen.getByTestId('redirect')).toHaveTextContent(/^\/$/);
  });
});
