export interface TaskRunnerLaunchProfile {
  /** Null selects the CLI discovered for the runner's agent. */
  command: string | null;
  /** Extra arguments inserted by the runner before the agent-owned launch tokens. */
  arguments: string[];
}

export const MAX_TASK_RUNNER_COMMAND_LENGTH = 4_096;
export const MAX_TASK_RUNNER_ARGUMENTS_TEXT_LENGTH = 16_384;
export const MAX_TASK_RUNNER_ARGUMENTS = 128;
export const MAX_TASK_RUNNER_ARGUMENT_LENGTH = 4_096;

export const DEFAULT_TASK_RUNNER_LAUNCH_PROFILE: Readonly<TaskRunnerLaunchProfile> = {
  command: null,
  arguments: [],
};

export function defaultTaskRunnerLaunchProfile(): TaskRunnerLaunchProfile {
  return { command: null, arguments: [] };
}

export class TaskRunnerLaunchProfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TaskRunnerLaunchProfileError';
  }
}

/** Parse the shell-like argument text accepted by the launch-profile API. */
export function parseTaskRunnerLaunchArguments(value: string): string[] {
  if (value.length > MAX_TASK_RUNNER_ARGUMENTS_TEXT_LENGTH) {
    throw new TaskRunnerLaunchProfileError(
      `arguments_text must be at most ${MAX_TASK_RUNNER_ARGUMENTS_TEXT_LENGTH} characters.`,
    );
  }
  if ([...value].some((char) => char.charCodeAt(0) === 0)) {
    throw new TaskRunnerLaunchProfileError('arguments_text cannot contain NUL characters.');
  }

  const arguments_: string[] = [];
  let token = '';
  let tokenStarted = false;
  let quote: 'single' | 'double' | null = null;

  const finishToken = () => {
    if (!tokenStarted) return;
    if (token.length > MAX_TASK_RUNNER_ARGUMENT_LENGTH) {
      throw new TaskRunnerLaunchProfileError(
        `Each launch argument must be at most ${MAX_TASK_RUNNER_ARGUMENT_LENGTH} characters.`,
      );
    }
    arguments_.push(token);
    if (arguments_.length > MAX_TASK_RUNNER_ARGUMENTS) {
      throw new TaskRunnerLaunchProfileError(
        `A launch profile can contain at most ${MAX_TASK_RUNNER_ARGUMENTS} extra arguments.`,
      );
    }
    token = '';
    tokenStarted = false;
  };

  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!;
    if (quote === 'single') {
      if (char === "'") quote = null;
      else token += char;
      continue;
    }
    if (quote === 'double') {
      if (char === '"') {
        quote = null;
      } else if (char === '\\') {
        const next = value[index + 1];
        if (next === '"' || next === '\\') {
          index += 1;
          token += next;
        } else {
          token += char;
        }
      } else {
        token += char;
      }
      continue;
    }
    if (/\s/u.test(char)) {
      finishToken();
    } else if (char === "'") {
      quote = 'single';
      tokenStarted = true;
    } else if (char === '"') {
      quote = 'double';
      tokenStarted = true;
    } else if (char === '\\') {
      const next = value[index + 1];
      if (
        next !== undefined &&
        (/\s/u.test(next) || next === "'" || next === '"' || next === '\\')
      ) {
        index += 1;
        token += next;
      } else {
        token += char;
      }
      tokenStarted = true;
    } else {
      token += char;
      tokenStarted = true;
    }
  }
  if (quote !== null) {
    throw new TaskRunnerLaunchProfileError('arguments_text contains an unclosed quote.');
  }
  finishToken();
  return arguments_;
}

/** Format structured arguments for editing; parsing the result returns the same values. */
export function formatTaskRunnerLaunchArguments(arguments_: readonly string[]): string {
  if (arguments_.length > MAX_TASK_RUNNER_ARGUMENTS) {
    throw new TaskRunnerLaunchProfileError(
      `A launch profile can contain at most ${MAX_TASK_RUNNER_ARGUMENTS} extra arguments.`,
    );
  }
  return arguments_
    .map((argument) => {
      if (argument.length > MAX_TASK_RUNNER_ARGUMENT_LENGTH) {
        throw new TaskRunnerLaunchProfileError(
          `Each launch argument must be at most ${MAX_TASK_RUNNER_ARGUMENT_LENGTH} characters.`,
        );
      }
      if (argument.length === 0) return "''";
      if (/^[A-Za-z0-9_@%+=:,./-]+$/u.test(argument)) return argument;
      return `'${argument.replace(/'/gu, `'\\''`)}'`;
    })
    .join(' ');
}

export function parseTaskRunnerLaunchProfile(input: {
  command: string | null;
  arguments_text: string;
}): TaskRunnerLaunchProfile {
  const command = input.command?.trim() || null;
  if (command && command.length > MAX_TASK_RUNNER_COMMAND_LENGTH) {
    throw new TaskRunnerLaunchProfileError(
      `command must be at most ${MAX_TASK_RUNNER_COMMAND_LENGTH} characters.`,
    );
  }
  if (
    command &&
    [...command].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  ) {
    throw new TaskRunnerLaunchProfileError('command cannot contain control characters.');
  }
  return {
    command,
    arguments: parseTaskRunnerLaunchArguments(input.arguments_text),
  };
}
