export interface CliIo {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
}

export interface CliNextAction {
  label: string;
  command: string;
}

export interface CliSuccessEnvelope<T> {
  ok: true;
  data: T;
  warnings: string[];
  nextActions: CliNextAction[];
}

export interface CliErrorEnvelope {
  ok: false;
  error: {
    code: string;
    message: string;
    retryable: boolean;
    details: Record<string, unknown>;
  };
}

export interface OutputFormatter {
  writeSuccess<T>(
    io: CliIo,
    data: T,
    opts?: { warnings?: string[]; nextActions?: CliNextAction[] },
  ): void;
  writeFailure(
    io: CliIo,
    input: {
      code: string;
      message: string;
      retryable?: boolean;
      details?: Record<string, unknown>;
    },
  ): void;
}

class JsonOutputFormatter implements OutputFormatter {
  writeSuccess<T>(
    io: CliIo,
    data: T,
    opts: { warnings?: string[]; nextActions?: CliNextAction[] } = {},
  ): void {
    io.stdout(
      `${JSON.stringify(
        {
          ok: true,
          data,
          warnings: opts.warnings ?? [],
          nextActions: opts.nextActions ?? [],
        } satisfies CliSuccessEnvelope<T>,
        null,
        2,
      )}\n`,
    );
  }

  writeFailure(
    io: CliIo,
    input: {
      code: string;
      message: string;
      retryable?: boolean;
      details?: Record<string, unknown>;
    },
  ): void {
    io.stderr(
      `${JSON.stringify(
        {
          ok: false,
          error: {
            code: input.code,
            message: input.message,
            retryable: input.retryable ?? false,
            details: input.details ?? {},
          },
        } satisfies CliErrorEnvelope,
        null,
        2,
      )}\n`,
    );
  }
}

export function createDefaultFormatter(): OutputFormatter {
  return new JsonOutputFormatter();
}

export function writeSuccess<T>(
  io: CliIo,
  data: T,
  opts: { warnings?: string[]; nextActions?: CliNextAction[] } = {},
): void {
  createDefaultFormatter().writeSuccess(io, data, opts);
}

export function writeFailure(
  io: CliIo,
  input: {
    code: string;
    message: string;
    retryable?: boolean;
    details?: Record<string, unknown>;
  },
): void {
  createDefaultFormatter().writeFailure(io, input);
}
