import { describe, expect, it } from 'vitest';
import { responseEndpointFromPath } from './response-endpoint.js';
describe('responseEndpointFromPath', () => {
  it('recognizes the three protected endpoint families', () => {
    expect(responseEndpointFromPath('/v1/chat/completions')).toBe('chat-completions');
    expect(responseEndpointFromPath('/v1/responses')).toBe('responses');
    expect(responseEndpointFromPath('/v1/messages')).toBe('messages');
    expect(responseEndpointFromPath('/v1/models')).toBeNull();
  });
});
