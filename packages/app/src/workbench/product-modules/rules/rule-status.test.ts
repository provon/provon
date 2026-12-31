import { describe, expect, it } from 'vitest';
import { deriveRuleStatus } from './rule-status';

describe('deriveRuleStatus', () => {
  it('renders every disabled rule as Off regardless of family/action', () => {
    expect(deriveRuleStatus({ family: 'enforce', enabled: false, action: 'block' })).toMatchObject({
      key: 'off',
      tone: 'muted',
      label: 'Off',
    });
    expect(deriveRuleStatus({ family: 'guide', enabled: false })).toMatchObject({
      key: 'off',
      tone: 'muted',
    });
    expect(deriveRuleStatus({ family: 'learn', enabled: false })).toMatchObject({
      key: 'off',
      tone: 'muted',
    });
  });

  it('maps an enabled audit enforce rule to Log', () => {
    expect(deriveRuleStatus({ family: 'enforce', enabled: true, action: 'audit' })).toMatchObject({
      key: 'log',
      tone: 'info',
      label: 'Log',
    });
  });

  it('maps block to the destructive Block status', () => {
    expect(deriveRuleStatus({ family: 'enforce', enabled: true, action: 'block' })).toMatchObject({
      key: 'block',
      tone: 'destructive',
      label: 'Block',
    });
  });

  it('maps transform to the group-specific verb with warning tone', () => {
    const redact = deriveRuleStatus({
      family: 'enforce',
      enabled: true,
      action: 'transform',
      transformLabel: 'Redact',
    });
    expect(redact).toMatchObject({ key: 'transform', tone: 'warning', label: 'Redact' });

    const limit = deriveRuleStatus({
      family: 'enforce',
      enabled: true,
      action: 'transform',
      transformLabel: 'Limit',
    });
    expect(limit.label).toBe('Limit');
  });

  it('defaults an unknown/missing enforce action to Log', () => {
    expect(deriveRuleStatus({ family: 'enforce', enabled: true })).toMatchObject({
      key: 'log',
    });
  });

  it('maps enabled guide and learn rules to their family status', () => {
    expect(deriveRuleStatus({ family: 'guide', enabled: true })).toMatchObject({
      key: 'guide',
      tone: 'primary',
      label: 'Guide',
    });
    expect(deriveRuleStatus({ family: 'learn', enabled: true })).toMatchObject({
      key: 'learn',
      tone: 'primary',
      label: 'Learn',
    });
  });
});
