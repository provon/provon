import { describe, expect, it } from 'vitest';
import {
  absoluteTime,
  deliveryStatusLabel,
  deliveryStatusTone,
  eventLabel,
  isValidWebhookUrl,
  relativeTime,
} from './webhooks-view-model';

describe('webhooks view model', () => {
  it('labels known event types', () => {
    expect(eventLabel('finding.created')).toBe('Finding created');
    expect(eventLabel('finding.updated')).toBe('Finding updated');
    expect(eventLabel('something.else')).toBe('something.else');
  });

  it('maps delivery statuses to tones and labels', () => {
    expect(deliveryStatusTone('succeeded')).toBe('success');
    expect(deliveryStatusTone('failed')).toBe('danger');
    expect(deliveryStatusTone('pending')).toBe('warning');
    expect(deliveryStatusLabel('pending', 0)).toBe('Pending');
    expect(deliveryStatusLabel('pending', 2)).toBe('Retrying');
    expect(deliveryStatusLabel('succeeded', 1)).toBe('Delivered');
    expect(deliveryStatusLabel('failed', 6)).toBe('Failed');
  });

  it('formats relative and absolute times', () => {
    const now = 1_000_000_000_000;
    expect(relativeTime(now - 10_000, now)).toBe('just now');
    expect(relativeTime(now - 5 * 60_000, now)).toBe('5m ago');
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe('3h ago');
    expect(relativeTime(null, now)).toBe('never');
    expect(absoluteTime(null)).toBe('—');
  });

  it('validates webhook URLs', () => {
    expect(isValidWebhookUrl('https://example.com/hook')).toBe(true);
    expect(isValidWebhookUrl('http://127.0.0.1:9000')).toBe(true);
    expect(isValidWebhookUrl('ftp://example.com')).toBe(false);
    expect(isValidWebhookUrl('not-a-url')).toBe(false);
  });
});
