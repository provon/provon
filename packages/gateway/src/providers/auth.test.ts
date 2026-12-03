import { describe, expect, it } from 'vitest';
import { applyGatewayProviderAuth } from './auth.js';

describe('Gateway provider auth schemes', () => {
  it('adds a bearer token for OpenAI-shaped upstreams', () => {
    const applied = applyGatewayProviderAuth({
      url: 'https://api.openai.com/v1/chat/completions',
      headers: new Headers({ 'content-type': 'application/json' }),
      authScheme: { kind: 'bearer' },
      apiKey: 'sk-test',
    });

    expect(applied.headers.get('authorization')).toBe('Bearer sk-test');
    expect(applied.url).toBe('https://api.openai.com/v1/chat/completions');
  });

  it('sends the Anthropic key and version headers', () => {
    const applied = applyGatewayProviderAuth({
      url: 'https://api.anthropic.com/v1/messages',
      headers: new Headers(),
      authScheme: { kind: 'anthropic' },
      apiKey: 'sk-ant-test',
    });

    expect(applied.headers.get('x-api-key')).toBe('sk-ant-test');
    expect(applied.headers.get('anthropic-version')).toBe('2023-06-01');
  });

  it('keeps an explicit Anthropic version from the caller', () => {
    const applied = applyGatewayProviderAuth({
      url: 'https://api.anthropic.com/v1/messages',
      headers: new Headers({ 'anthropic-version': '2023-01-01' }),
      authScheme: { kind: 'anthropic' },
      apiKey: 'sk-ant-test',
    });

    expect(applied.headers.get('anthropic-version')).toBe('2023-01-01');
  });

  it('writes a named auth header', () => {
    const applied = applyGatewayProviderAuth({
      url: 'https://api.example/v1/chat/completions',
      headers: new Headers(),
      authScheme: { kind: 'header', name: 'x-goog-api-key' },
      apiKey: 'goog-test',
    });

    expect(applied.headers.get('x-goog-api-key')).toBe('goog-test');
    expect(applied.headers.has('authorization')).toBe(false);
  });

  it('puts a query auth key on the URL', () => {
    const applied = applyGatewayProviderAuth({
      url: 'https://api.example/v1/chat/completions?timeout=1',
      headers: new Headers(),
      authScheme: { kind: 'query', name: 'key' },
      apiKey: 'query-test',
    });

    expect(applied.url).toBe('https://api.example/v1/chat/completions?timeout=1&key=query-test');
    expect(applied.headers.has('key')).toBe(false);
  });

  it('applies static scheme headers without overwriting caller headers', () => {
    const applied = applyGatewayProviderAuth({
      url: 'https://api.example/v1/chat/completions',
      headers: new Headers({ 'x-region': 'eu' }),
      authScheme: { kind: 'none', headers: { 'x-region': 'us', 'x-tenant': 'provon' } },
      apiKey: 'unused',
    });

    expect(applied.headers.get('x-region')).toBe('eu');
    expect(applied.headers.get('x-tenant')).toBe('provon');
  });

  it('leaves the request untouched for self-hosted upstreams', () => {
    const applied = applyGatewayProviderAuth({
      url: 'https://models.example/v1/chat/completions',
      headers: new Headers({ 'content-type': 'application/json' }),
      authScheme: { kind: 'none' },
      apiKey: '',
    });

    expect(applied.url).toBe('https://models.example/v1/chat/completions');
    expect([...applied.headers.entries()]).toEqual([['content-type', 'application/json']]);
  });
});
