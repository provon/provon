import { describe, expect, it } from 'vitest';
import type { JsonValue } from '@provon/telemetry-schema';
import { introducedInputMessages } from './message-continuity.js';

describe('introducedInputMessages', () => {
  it('returns the continuation delta when the later request extends the previous transcript', () => {
    const system: JsonValue = { role: 'system', content: 'You are the assistant.' };
    const firstUser: JsonValue = { role: 'user', content: 'first' };
    const firstAssistant: JsonValue = { role: 'assistant', content: 'answer' };
    const secondUser: JsonValue = { role: 'user', content: 'second' };

    expect(
      introducedInputMessages(
        [system, firstUser],
        [firstAssistant],
        [system, firstUser, firstAssistant, secondUser],
      ),
    ).toEqual([secondUser]);
  });

  it('drops an unchanged leading system prompt when a stateless request is not a transcript continuation', () => {
    const system: JsonValue = {
      role: 'system',
      parts: [{ type: 'text', content: 'You are the reviewer subagent.' }],
    };
    const firstUser: JsonValue = { role: 'user', content: 'Review the contract.' };
    const secondUser: JsonValue = { role: 'user', content: 'Confirm the outcome.' };

    expect(
      introducedInputMessages(
        [system, firstUser],
        [{ role: 'assistant', content: 'Done.' }],
        [system, secondUser],
      ),
    ).toEqual([secondUser]);
  });

  it('keeps a changed system prompt', () => {
    const firstSystem: JsonValue = { role: 'system', content: 'You are the reviewer subagent.' };
    const nextSystem: JsonValue = { role: 'system', content: 'You are the auditor subagent.' };
    const firstUser: JsonValue = { role: 'user', content: 'Review the contract.' };
    const secondUser: JsonValue = { role: 'user', content: 'Confirm the outcome.' };

    expect(
      introducedInputMessages(
        [firstSystem, firstUser],
        [{ role: 'assistant', content: 'Done.' }],
        [nextSystem, secondUser],
      ),
    ).toEqual([nextSystem, secondUser]);
  });

  it('returns the full later input when nothing leads with the previous input', () => {
    const firstUser: JsonValue = { role: 'user', content: 'first' };
    const secondUser: JsonValue = { role: 'user', content: 'second' };
    const secondAssistant: JsonValue = { role: 'assistant', content: 'answer' };

    expect(
      introducedInputMessages(
        [firstUser],
        [{ role: 'assistant', content: 'answer' }],
        [secondUser, secondAssistant],
      ),
    ).toEqual([secondUser, secondAssistant]);
  });
});
