import { describe, expect, it } from 'vitest';
import {
  defaultInboxNotificationPreferences,
  parseInboxNotificationPreferences,
} from './inbox-notifications.js';

describe('inbox notification preferences', () => {
  it('starts with my dispatched tasks and every inbox item kind enabled', () => {
    expect(defaultInboxNotificationPreferences()).toEqual({
      scope: 'mine',
      kinds: {
        answer: true,
        unblock: true,
        reconnect: true,
        decide: true,
        review: true,
        mention: true,
        reply: true,
        comment: true,
      },
      system: false,
    });
  });

  it('normalizes valid overrides over the defaults', () => {
    expect(
      parseInboxNotificationPreferences({
        scope: 'project',
        system: true,
        kinds: { review: false, mention: false },
      }),
    ).toEqual({
      scope: 'project',
      kinds: {
        answer: true,
        unblock: true,
        reconnect: true,
        decide: true,
        review: false,
        mention: false,
        reply: true,
        comment: true,
      },
      system: true,
    });
  });

  it('rejects invalid shapes and unknown kinds', () => {
    expect(parseInboxNotificationPreferences(null)).toBeNull();
    expect(parseInboxNotificationPreferences({ scope: 'team' })).toBeNull();
    expect(parseInboxNotificationPreferences({ system: 'yes' })).toBeNull();
    expect(parseInboxNotificationPreferences({ kinds: { blocked: false } })).toBeNull();
    expect(parseInboxNotificationPreferences({ kinds: { review: 'no' } })).toBeNull();
  });
});
