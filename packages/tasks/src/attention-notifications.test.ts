import { describe, expect, it } from 'vitest';
import {
  defaultAttentionNotificationPreferences,
  parseAttentionNotificationPreferences,
} from './attention-notifications.js';

describe('attention notification preferences', () => {
  it('starts with my dispatched tasks and every attention kind enabled', () => {
    expect(defaultAttentionNotificationPreferences()).toEqual({
      scope: 'mine',
      kinds: { answer: true, unblock: true, reconnect: true, decide: true, review: true },
      system: false,
    });
  });

  it('normalizes valid overrides over the defaults', () => {
    expect(
      parseAttentionNotificationPreferences({
        scope: 'project',
        system: true,
        kinds: { review: false },
      }),
    ).toEqual({
      scope: 'project',
      kinds: { answer: true, unblock: true, reconnect: true, decide: true, review: false },
      system: true,
    });
  });

  it('rejects invalid shapes and unknown kinds', () => {
    expect(parseAttentionNotificationPreferences(null)).toBeNull();
    expect(parseAttentionNotificationPreferences({ scope: 'team' })).toBeNull();
    expect(parseAttentionNotificationPreferences({ system: 'yes' })).toBeNull();
    expect(parseAttentionNotificationPreferences({ kinds: { blocked: false } })).toBeNull();
    expect(parseAttentionNotificationPreferences({ kinds: { review: 'no' } })).toBeNull();
  });
});
