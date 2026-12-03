import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { resetAuthRenewalForTests } from '@/lib/auth-renewal';
import StandaloneLayout from '../layout';

jest.mock('@/lib/apollo-client', () => {
  const { ApolloClient, ApolloLink, InMemoryCache } = jest.requireActual('@apollo/client');
  return {
    __esModule: true,
    default: new ApolloClient({ link: ApolloLink.empty(), cache: new InMemoryCache() }),
  };
});

describe('StandaloneLayout', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    localStorage.clear();
    resetAuthRenewalForTests();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('standalone pages keep sessions active', async () => {
    const refreshFetch = jest.fn();
    global.fetch = jest.fn(async (url: string) => {
      if (url === '/api/config') return { ok: false };
      refreshFetch();
      return {
        ok: true,
        json: async () => ({ data: { refreshToken: { accessToken: 'a2', refreshToken: 'r2' } } }),
      };
    }) as unknown as typeof fetch;
    // No receive time, so a renewal is due.
    localStorage.setItem('token', 'a1');
    localStorage.setItem('refreshToken', 'r1');

    render(<StandaloneLayout><p>player</p></StandaloneLayout>);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(refreshFetch).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('token')).toBe('a2');
    expect(screen.getByText('player')).toBeInTheDocument();
  });
});
