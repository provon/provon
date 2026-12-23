import type { UpdatePreparationFailure, UpdateState } from './update-state.js';

/** A main-owned window-preparation failure with user-facing recovery guidance. */
export class UpdatePreparationError extends Error {
  constructor(
    readonly kind: UpdatePreparationFailure,
    message: string,
    readonly technicalDetails?: string,
  ) {
    super(message);
    this.name = 'UpdatePreparationError';
  }
}

/**
 * Classifies a download failure. Structured diagnostics, including filesystem
 * paths, stay in technicalDetails for explicit inspection instead of summaries.
 */
export function downloadFailureDetails(
  error: unknown,
): Pick<UpdateState, 'downloadFailure' | 'technicalDetails'> {
  if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') return {};
  const code = error.code;
  const kind: UpdateState['downloadFailure'] =
    code === 'ENOSPC'
      ? 'space'
      : ['EACCES', 'EPERM', 'EROFS'].includes(code)
        ? 'permission'
        : code === 'EBUSY'
          ? 'busy'
          : undefined;
  const path = 'path' in error && typeof error.path === 'string' ? error.path : undefined;
  const destination = 'dest' in error && typeof error.dest === 'string' ? error.dest : undefined;
  return {
    ...(kind === undefined ? {} : { downloadFailure: kind }),
    technicalDetails: [code, error.message, path, destination]
      .filter((value) => value !== undefined)
      .join('\n'),
  };
}
