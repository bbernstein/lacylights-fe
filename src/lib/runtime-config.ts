// Runtime configuration cache
let runtimeConfig: { graphqlUrl: string; graphqlWsUrl: string } | null = null;
let configPromise: Promise<{ graphqlUrl: string; graphqlWsUrl: string }> | null = null;

/** Fetches the runtime configuration from the API endpoint, once per page. */
export async function fetchRuntimeConfig(): Promise<{ graphqlUrl: string; graphqlWsUrl: string }> {
  if (runtimeConfig) {
    return runtimeConfig;
  }

  if (configPromise) {
    return configPromise;
  }

  configPromise = (async () => {
    try {
      const response = await fetch('/api/config');
      if (response.ok) {
        runtimeConfig = await response.json();
        return runtimeConfig!;
      }
    } catch (error) {
      console.warn('Failed to fetch runtime config, using defaults:', error);
    }

    // Fallback to env vars (baked at build time) or defaults if API fetch fails
    runtimeConfig = {
      graphqlUrl: process.env.NEXT_PUBLIC_GRAPHQL_URL || 'http://localhost:4000/graphql',
      graphqlWsUrl: process.env.NEXT_PUBLIC_GRAPHQL_WS_URL || 'ws://localhost:4000/graphql',
    };
    return runtimeConfig;
  })();

  return configPromise;
}

/**
 * Makes sure the configuration is loaded before a request.
 * Only pages served from localhost use it; other pages use their own host.
 */
export async function ensureRuntimeConfig(): Promise<void> {
  if (typeof window !== 'undefined' && window.location.hostname === 'localhost' && !runtimeConfig) {
    await fetchRuntimeConfig();
  }
}

/**
 * The GraphQL URL. In production (behind nginx) it is on the page's own host.
 * In development or the Mac app it comes from the runtime configuration.
 */
export function getGraphQLUrl(): string {
  if (typeof window !== 'undefined' && window.location.hostname !== 'localhost') {
    // Production: use relative path (nginx proxy)
    return `${window.location.protocol}//${window.location.host}/graphql`;
  }

  // Mac app or development: use cached config, env vars, or default
  return runtimeConfig?.graphqlUrl || process.env.NEXT_PUBLIC_GRAPHQL_URL || 'http://localhost:4000/graphql';
}

/**
 * The WebSocket URL. In production (behind nginx) it is on the page's own host.
 * In development or the Mac app it comes from the runtime configuration, which
 * is loaded first if needed.
 */
export async function getWebSocketUrl(): Promise<string> {
  if (typeof window !== 'undefined' && window.location.hostname !== 'localhost') {
    // Production: use WebSocket with current host (nginx proxy)
    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProtocol}//${window.location.host}/ws`;
  }

  // Mac app or development: ensure config is loaded first
  if (!runtimeConfig) {
    await fetchRuntimeConfig();
  }
  return runtimeConfig?.graphqlWsUrl || process.env.NEXT_PUBLIC_GRAPHQL_WS_URL || 'ws://localhost:4000/graphql';
}
