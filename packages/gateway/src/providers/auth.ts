import type { GatewayProviderAuthScheme } from './types.js';

export interface ApplyGatewayProviderAuthInput {
  url: string;
  headers: Headers;
  authScheme: GatewayProviderAuthScheme;
  apiKey: string;
}

export interface ApplyGatewayProviderAuthResult {
  url: string;
  headers: Headers;
}

export function applyGatewayProviderAuth(
  input: ApplyGatewayProviderAuthInput,
): ApplyGatewayProviderAuthResult {
  const headers = new Headers(input.headers);
  for (const [key, value] of Object.entries(input.authScheme.headers ?? {})) {
    if (!headers.has(key)) headers.set(key, value);
  }

  switch (input.authScheme.kind) {
    case 'none':
      return { url: input.url, headers };
    case 'anthropic': {
      headers.set('x-api-key', input.apiKey);
      if (!headers.has('anthropic-version')) headers.set('anthropic-version', '2023-06-01');
      return { url: input.url, headers };
    }
    case 'bearer': {
      headers.set('authorization', `Bearer ${input.apiKey}`);
      return { url: input.url, headers };
    }
    case 'header': {
      headers.set(input.authScheme.name, input.apiKey);
      return { url: input.url, headers };
    }
    case 'query': {
      const url = new URL(input.url);
      url.searchParams.set(input.authScheme.name, input.apiKey);
      return { url: url.toString(), headers };
    }
  }
}
