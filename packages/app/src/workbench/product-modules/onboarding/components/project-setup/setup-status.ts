export type SetupCheckStatus = 'checking' | 'ready' | 'missing';

export type SetupCheckAction = {
  label: string;
  href: string;
};

/** A connection prerequisite surfaced on the setup guide tabs. */
export type SetupCheck = {
  id: string;
  label: string;
  status: SetupCheckStatus;
  action?: SetupCheckAction;
};

export const SETUP_CHECK_STATUS_LABEL: Record<SetupCheckStatus, string> = {
  checking: 'Checking',
  ready: 'Ready',
  missing: 'Missing',
};

/**
 * Default readiness check for the shared guide: the project has an API key.
 * Hosts can inject additional checks (for example installed agent hooks)
 * through the guide's `statusChecks` prop without changing the guide.
 */
export function apiKeySetupCheck(
  maskedApiKey: string | null,
  action?: SetupCheckAction,
): SetupCheck {
  const status: SetupCheckStatus =
    maskedApiKey === null ? 'checking' : maskedApiKey === '' ? 'missing' : 'ready';
  return { id: 'api-key', label: 'API key', status, action };
}

/**
 * Verifiable connection signal: a project only becomes activated once real
 * traffic reaches it, so this is the point where "connected" stops being a
 * claim and becomes observed.
 */
export function projectTrafficSetupCheck(
  projectActivatedAt: number | null,
  action?: SetupCheckAction,
): SetupCheck {
  return {
    id: 'project-traffic',
    label: 'First trace',
    status: projectActivatedAt === null ? 'missing' : 'ready',
    ...(action ? { action } : {}),
  };
}

/** Aggregate tone for the status dot: any missing check wins over checking. */
export function setupCheckTone(checks: readonly SetupCheck[]): SetupCheckStatus {
  if (checks.some((check) => check.status === 'missing')) return 'missing';
  if (checks.length === 0 || checks.some((check) => check.status === 'checking')) {
    return 'checking';
  }
  return 'ready';
}

export function setupStatusSummary(checks: readonly SetupCheck[]): string {
  if (checks.length === 0) return 'No setup checks';
  return checks
    .map((check) => `${check.label} ${SETUP_CHECK_STATUS_LABEL[check.status].toLowerCase()}`)
    .join(', ');
}
