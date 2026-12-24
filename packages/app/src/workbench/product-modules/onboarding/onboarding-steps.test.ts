import { describe, expect, it } from 'vitest';
import { onboardingProgress, onboardingStepHref } from './onboarding-steps';

describe('onboardingProgress', () => {
  it('requires a project before any step can be complete', () => {
    expect(
      onboardingProgress({ hasProject: false, activatedAt: 1, baselineRulesActive: true }),
    ).toEqual({ workspace: false, connect: false, rule: false });
  });

  it('derives connect from first traffic and rule from active baseline rules', () => {
    expect(
      onboardingProgress({ hasProject: true, activatedAt: null, baselineRulesActive: false }),
    ).toEqual({ workspace: true, connect: false, rule: false });
    expect(
      onboardingProgress({ hasProject: true, activatedAt: 100, baselineRulesActive: true }),
    ).toEqual({ workspace: true, connect: true, rule: true });
  });
});

describe('onboardingStepHref', () => {
  it('encodes the step and project slug', () => {
    expect(onboardingStepHref('rule', { slug: 'web agent' })).toBe(
      '/onboarding?step=rule&project=web+agent',
    );
  });
});
