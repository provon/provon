import type { WorkspaceProject } from '@provon/api/workbench/api-types';

export const ONBOARDING_STEPS = [
  { id: 'workspace', label: 'Workspace' },
  { id: 'connect', label: 'Connect' },
  { id: 'rule', label: 'Rule' },
] as const;

export type OnboardingStep = (typeof ONBOARDING_STEPS)[number]['id'];

export interface OnboardingProgress {
  workspace: boolean;
  connect: boolean;
  rule: boolean;
}

export function onboardingProgress(input: {
  hasProject: boolean;
  activatedAt: number | null;
  baselineRulesActive: boolean;
}): OnboardingProgress {
  return {
    workspace: input.hasProject,
    connect: input.hasProject && input.activatedAt !== null,
    rule: input.hasProject && input.baselineRulesActive,
  };
}

export function onboardingStepHref(
  step: OnboardingStep,
  project: Pick<WorkspaceProject, 'slug'>,
): string {
  const search = new URLSearchParams({ step, project: project.slug });
  return `/onboarding?${search}`;
}
