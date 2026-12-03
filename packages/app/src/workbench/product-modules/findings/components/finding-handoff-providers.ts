import type { FindingWorkItemProvider } from '@provon/diagnostics/work-items';

export interface HandoffProvider {
  kind: FindingWorkItemProvider;
  name: string;
  icon: string;
}

/** Issue trackers a finding can be handed off to, in display order. */
export const findingHandoffProviders: HandoffProvider[] = [
  { kind: 'github', name: 'GitHub', icon: '/icons/github.svg' },
  { kind: 'gitlab', name: 'GitLab', icon: '/icons/gitlab.svg' },
  { kind: 'linear', name: 'Linear', icon: '/icons/linear.svg' },
  { kind: 'jira', name: 'Jira', icon: '/icons/jira.svg' },
];

export function handoffProviderName(
  providers: readonly HandoffProvider[],
  provider: FindingWorkItemProvider,
): string {
  return providers.find((item) => item.kind === provider)?.name ?? provider;
}

export function handoffProviderIcon(
  providers: readonly HandoffProvider[],
  provider: FindingWorkItemProvider,
): string {
  return providers.find((item) => item.kind === provider)?.icon ?? '';
}
