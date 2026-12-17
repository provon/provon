import { describe, expect, it } from 'vitest';
import { deriveRuleStatus } from './rule-status';

describe('deriveRuleStatus', () => {
  it('renders every disabled rule as Off regardless of family/action', () => {
    expect(
      deriveRuleStatus({ family: 'enforcement', enabled: false, action: 'block' }),
    ).toMatchObject({
      key: 'off',
      tone: 'muted',
      label: 'Off',
    });
    expect(deriveRuleStatus({ family: 'diagnosis', enabled: false })).toMatchObject({
      key: 'off',
      tone: 'muted',
    });
  });

  it('maps an enabled audit enforcement rule to Log', () => {
    expect(
      deriveRuleStatus({ family: 'enforcement', enabled: true, action: 'audit' }),
    ).toMatchObject({
      key: 'log',
      tone: 'info',
      label: 'Log',
    });
  });

  it('maps block to the destructive Block status', () => {
    expect(
      deriveRuleStatus({ family: 'enforcement', enabled: true, action: 'block' }),
    ).toMatchObject({
      key: 'block',
      tone: 'destructive',
      label: 'Block',
    });
  });

  it('maps transform to the group-specific verb with warning tone', () => {
    const redact = deriveRuleStatus({
      family: 'enforcement',
      enabled: true,
      action: 'transform',
      transformLabel: 'Redact',
    });
    expect(redact).toMatchObject({ key: 'transform', tone: 'warning', label: 'Redact' });

    const limit = deriveRuleStatus({
      family: 'enforcement',
      enabled: true,
      action: 'transform',
      transformLabel: 'Limit',
    });
    expect(limit.label).toBe('Limit');
  });

  it('defaults an unknown/missing enforcement action to Log', () => {
    expect(deriveRuleStatus({ family: 'enforcement', enabled: true })).toMatchObject({
      key: 'log',
    });
  });

  it('maps an enabled diagnosis family to Diagnosing', () => {
    expect(deriveRuleStatus({ family: 'diagnosis', enabled: true })).toMatchObject({
      key: 'diagnosing',
      tone: 'primary',
      label: 'Diagnosing',
    });
  });
});
