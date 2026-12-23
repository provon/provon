export type UpdatePhase =
  | 'idle'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'installing'
  | 'error';

export type UpdateOperation = 'check' | 'download' | 'install';

export type UpdateDownloadFailure = 'space' | 'permission' | 'busy';

export type UpdateCheckFailure = 'unavailable';

export type UpdatePreparationFailure = 'fullscreen-timeout';

/** Observable state owned by the main process; renderers never supply versions or URLs. */
export interface UpdateState {
  readonly phase: UpdatePhase;
  readonly version?: string;
  readonly percent?: number;
  readonly message?: string;
  readonly failedOperation?: UpdateOperation;
  readonly downloadFailure?: UpdateDownloadFailure;
  readonly checkFailure?: UpdateCheckFailure;
  readonly preparationFailure?: UpdatePreparationFailure;
  readonly technicalDetails?: string;
}
