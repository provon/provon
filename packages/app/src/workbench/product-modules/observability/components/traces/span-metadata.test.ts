import { describe, expect, it } from 'vitest';
import { OTelSpanSchema } from '@provon/telemetry-schema';
import { epochMillisMetadata, formattedMetadataFields, metadataFromSpan } from './span-metadata';

describe('span metadata projection', () => {
  it('keeps raw span fields while removing content presented by Input and Output', () => {
    const attributes = {
      'service.name': 'agent-runtime',
      'gen_ai.request.model': 'gpt-5',
      'gen_ai.input.messages': [{ role: 'user', content: 'Hello' }],
      'gen_ai.output.messages': [{ role: 'assistant', content: 'Hi' }],
      'gen_ai.tool.definitions': [{ type: 'function', function: { name: 'search' } }],
      'gen_ai.tool.call.arguments': { query: 'hello' },
      'gen_ai.tool.call.result': { matches: 1 },
      'custom.metadata': 'preserved',
      'user.id': 'user_123',
      'user.email': 'user@example.com',
    };
    const span = OTelSpanSchema.parse({
      trace_id: 'trace_1',
      span_id: 'span_1',
      name: 'chat gpt-5',
      start_ms: 100,
      end_ms: 200,
      attributes,
      resource_attributes: { 'deployment.environment.name': 'production' },
      events: [
        {
          name: 'exception',
          time_ms: 190,
          attributes: { 'exception.type': 'TimeoutError' },
        },
      ],
    });

    const metadata = metadataFromSpan(span);

    expect(metadata).toMatchObject({
      trace_id: 'trace_1',
      span_id: 'span_1',
      name: 'chat gpt-5',
      attributes: {
        'service.name': 'agent-runtime',
        'gen_ai.request.model': 'gpt-5',
        'custom.metadata': 'preserved',
        'user.id': 'user_123',
        'user.email': 'user@example.com',
      },
      resource_attributes: {
        'deployment.environment.name': 'production',
      },
      events: [
        {
          name: 'exception',
          attributes: { 'exception.type': 'TimeoutError' },
        },
      ],
    });
    expect(metadata.attributes).not.toHaveProperty('gen_ai.input.messages');
    expect(metadata.attributes).not.toHaveProperty('gen_ai.output.messages');
    expect(metadata.attributes).not.toHaveProperty('gen_ai.tool.definitions');
    expect(metadata).not.toHaveProperty('gen_ai');
    expect(metadata).not.toHaveProperty('user');
  });

  it('flattens nested metadata into formatted field paths', () => {
    expect(
      formattedMetadataFields({
        id: 'codex-local',
        roles: ['admin', 'developer'],
        profile: {
          email: null,
          settings: {},
        },
      }),
    ).toEqual([
      { path: 'id', value: 'codex-local' },
      { path: 'roles[0]', value: 'admin' },
      { path: 'roles[1]', value: 'developer' },
      { path: 'profile.email', value: null },
      { path: 'profile.settings', value: {} },
    ]);
  });

  it('recognizes epoch millisecond time fields only on time-shaped paths', () => {
    const epochMs = 1_797_089_657_971;
    expect(epochMillisMetadata('start_ms', epochMs)).toBe(epochMs);
    expect(epochMillisMetadata('events[0].time_ms', epochMs)).toBe(epochMs);
    expect(epochMillisMetadata('end_ms', 200)).toBeNull();
    expect(epochMillisMetadata('duration_ms', epochMs)).toBeNull();
    expect(epochMillisMetadata('start_ms', '1797089657971')).toBeNull();
  });
});
