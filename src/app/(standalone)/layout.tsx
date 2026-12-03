'use client';

import { ReactNode } from 'react';
import { ApolloProvider } from '@apollo/client';
import StandaloneLoginRenewal from '@/components/auth/StandaloneLoginRenewal';
import apolloClient from '@/lib/apollo-client';

export default function StandaloneLayout({ children }: { children: ReactNode }) {
  return (
    <ApolloProvider client={apolloClient}>
      <StandaloneLoginRenewal />
      {children}
    </ApolloProvider>
  );
}
