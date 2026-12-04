const successfulCommanderCodes = new Set([
  'commander.help',
  'commander.helpDisplayed',
  'commander.version',
]);

const usageErrorCommanderCodes = new Set([
  'commander.excessArguments',
  'commander.invalidArgument',
  'commander.invalidOptionArgument',
  'commander.missingArgument',
  'commander.missingMandatoryOptionValue',
  'commander.unknownCommand',
  'commander.unknownOption',
]);

export class CliHandledError extends Error {
  readonly exitCode: number;

  constructor(exitCode: number) {
    super(`CLI command failed with exit code ${exitCode}`);
    this.name = 'CliHandledError';
    this.exitCode = exitCode;
  }
}

export class CliCommandInputError extends Error {
  readonly code: string;
  readonly exitCode: number;
  readonly retryable: boolean;
  readonly details: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    opts: { exitCode?: number; retryable?: boolean; details?: Record<string, unknown> } = {},
  ) {
    super(message);
    this.name = 'CliCommandInputError';
    this.code = code;
    this.exitCode = opts.exitCode ?? 6;
    this.retryable = opts.retryable ?? false;
    this.details = opts.details ?? {};
  }
}

export interface CliApiErrorOptions {
  status?: number;
  code?: string;
  retryable?: boolean;
  body?: unknown;
}

export class CliApiError extends Error {
  readonly status?: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly body?: unknown;

  constructor(message: string, opts: CliApiErrorOptions = {}) {
    super(message);
    this.name = 'CliApiError';
    this.status = opts.status;
    this.code = opts.code ?? codeForStatus(opts.status);
    this.retryable = opts.retryable ?? retryableStatus(opts.status);
    this.body = opts.body;
  }
}

function codeForStatus(status: number | undefined): string {
  if (status === 401) return 'auth.unauthorized';
  if (status === 403) return 'auth.forbidden';
  if (status === 404) return 'api.not_found';
  if (status === 408) return 'api.timeout';
  if (status === 429) return 'api.rate_limited';
  if (status !== undefined && status >= 400 && status < 500) return 'api.validation_failed';
  if (status !== undefined && status >= 500) return 'api.upstream_error';
  return 'api.request_failed';
}

function retryableStatus(status: number | undefined): boolean {
  return status === 408 || status === 429 || (status !== undefined && status >= 500);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class CliConfigError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CliConfigError';
    this.code = code;
  }
}

interface CommanderErrorLike {
  code?: unknown;
  message?: unknown;
}

export function getCliExitCode(error: unknown): number | undefined {
  if (error instanceof CliHandledError) {
    return error.exitCode;
  }

  const code = getErrorProperty(error, 'code');

  if (typeof code !== 'string') {
    return undefined;
  }

  if (successfulCommanderCodes.has(code)) {
    return 0;
  }

  if (usageErrorCommanderCodes.has(code)) {
    return 2;
  }

  return undefined;
}

export function formatCliError(error: unknown): string {
  const message = getErrorProperty(error, 'message');

  if (typeof message === 'string' && message.length > 0) {
    return `provon: ${message}\n`;
  }

  return `provon: ${String(error)}\n`;
}

function getErrorProperty(error: unknown, property: keyof CommanderErrorLike): unknown {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }

  return (error as CommanderErrorLike)[property];
}
