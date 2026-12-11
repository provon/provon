/**
 * Neutral workspace operation policy seam.
 *
 * The community build admits every create action. A private composition may
 * inject a policy that resolves neutral project-count and member-count limits;
 * the public API never carries
 * commercial allowance, balance or subscription models itself.
 */

/** Neutral subject snapshot supplied by the route at call time. */
export interface OperationPolicySubject {
  /** Number of projects the actor already holds in the target organization. */
  readonly projectCount?: number;
  /** Number of organizations the actor already belongs to. */
  readonly organizationCount?: number;
}

export interface CreateProjectPolicyInput {
  readonly organizationId: string;
  readonly subject: OperationPolicySubject;
}

export interface CreateOrganizationPolicyInput {
  /** Organization sponsoring the new one; empty when the actor has none yet. */
  readonly sponsorOrganizationId: string;
  readonly subject: OperationPolicySubject;
}

/**
 * Neutral conditional returned by an injected policy. `maxActiveProjects` is the
 * hard active-project limit the real store applies in its conditional insert;
 * `undefined` keeps community behavior and `null` means unlimited.
 */
export interface OperationPolicyDecision {
  readonly maxActiveProjects?: number | null;
}

/**
 * Injected policy for workspace create operations. Implementations resolve any
 * capacity restriction on their own side and throw {@link OperationPolicyDeniedError}
 * when the action is not permitted. Absence means the community default:
 * everything admitted. The public store remains the final write-time authority:
 * it compares active rows in the same conditional INSERT statement.
 */
export interface OperationPolicy {
  assertCreateProject(input: CreateProjectPolicyInput): Promise<OperationPolicyDecision | void>;
  assertCreateOrganization(input: CreateOrganizationPolicyInput): Promise<void>;
  /** Neutral member cap; omitted in unrestricted community compositions. */
  resolveOrganizationMemberLimit?(organizationId: string): Promise<number | null>;
}

export const allowAllOperationPolicy: OperationPolicy = {
  async assertCreateProject(): Promise<void> {},
  async assertCreateOrganization(): Promise<void> {},
};

/**
 * Standard neutral denial rendered as HTTP 403. Injected policies may throw this
 * directly; the limit detail, when present, describes the neutral subject cap
 * without naming a commercial plan.
 */
export class OperationPolicyDeniedError extends Error {
  readonly status = 403;
  readonly code = 'LIMIT_EXCEEDED';

  constructor(
    message = 'Action not permitted under the current workspace policy.',
    readonly limit?: number,
  ) {
    super(message);
    this.name = 'OperationPolicyDeniedError';
  }
}

/**
 * Recognize a denial thrown by an injected policy. A private host may bundle its
 * own copy of this package, so the documented denial shape is also accepted when
 * the class identity differs.
 */
export function isOperationPolicyDeniedError(error: unknown): error is OperationPolicyDeniedError {
  if (error instanceof OperationPolicyDeniedError) return true;
  if (!(error instanceof Error) || error.name !== 'OperationPolicyDeniedError') {
    return false;
  }
  const denial = error as { status?: unknown; code?: unknown };
  return denial.status === 403 && denial.code === 'LIMIT_EXCEEDED';
}

/**
 * Neutral post-create lifecycle notifications fired after a genuine public row
 * exists. Commercial compositions use these to run idempotent bootstrap work
 * (for example a Free plan profile and wallet account); the standalone OSS
 * composition supplies no hooks and keeps its unlimited allow-all behavior.
 *
 * Hooks receive only neutral identifiers — never a commercial plan id, wallet
 * state or a database row. A hook failure after the row exists must be
 * retryable and must not erase the public row.
 */
export interface WorkspaceLifecycleHooks {
  onOrganizationCreated?(event: {
    organizationId: string;
    actorUserId: string;
    sponsorOrganizationId?: string;
  }): Promise<void> | void;
  onProjectCreated?(event: {
    organizationId: string;
    projectId: string;
    actorUserId: string;
  }): Promise<void> | void;
}

/** Empty hook set used when a composition does not inject lifecycle work. */
export const noopWorkspaceLifecycleHooks: WorkspaceLifecycleHooks = Object.freeze({});
