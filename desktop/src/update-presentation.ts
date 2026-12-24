import type { UpdateState } from './update-state.js';

/** Classified failure shown by renderer-owned update indicators without raw diagnostics. */
export type UpdateFailureKind =
  | 'unavailable'
  | 'check'
  | 'check-network'
  | 'download'
  | 'download-network'
  | 'download-space'
  | 'download-permission'
  | 'download-busy'
  | 'install'
  | 'install-network'
  | 'fullscreen-timeout';

/** Semantic update state sent to the Workbench; it cannot select artifacts or authorize installation. */
export interface UpdatePresentation {
  readonly phase: UpdateState['phase'];
  readonly version?: string;
  readonly percent?: number;
  readonly failure?: UpdateFailureKind;
}

const NETWORK_FAILURE =
  /\b(?:ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ETIMEDOUT)\b/u;

/** Classifies one failed update state for both native and Workbench-owned copy. */
export function updateFailureKind(state: UpdateState): UpdateFailureKind {
  const network = NETWORK_FAILURE.test(state.message ?? '');
  if (state.failedOperation === 'download') {
    if (state.downloadFailure === 'space') return 'download-space';
    if (state.downloadFailure === 'permission') return 'download-permission';
    if (state.downloadFailure === 'busy') return 'download-busy';
    return network ? 'download-network' : 'download';
  }
  if (state.failedOperation === 'install') {
    if (state.preparationFailure === 'fullscreen-timeout') return 'fullscreen-timeout';
    return network ? 'install-network' : 'install';
  }
  if (state.checkFailure === 'unavailable') return 'unavailable';
  return network ? 'check-network' : 'check';
}

/** Reduces main-process state to the semantic presentation the Workbench can observe. */
export function presentUpdateState(state: UpdateState): UpdatePresentation {
  return {
    phase: state.phase,
    ...(state.version === undefined ? {} : { version: state.version }),
    ...(state.percent === undefined ? {} : { percent: Math.floor(state.percent) }),
    ...(state.phase === 'error' ? { failure: updateFailureKind(state) } : {}),
  };
}
