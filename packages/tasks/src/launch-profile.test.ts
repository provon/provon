import { describe, expect, it } from 'vitest';
import {
  MAX_TASK_RUNNER_ARGUMENTS,
  TaskRunnerLaunchProfileError,
  defaultTaskRunnerLaunchProfile,
  formatTaskRunnerLaunchArguments,
  parseTaskRunnerLaunchArguments,
  parseTaskRunnerLaunchProfile,
} from './launch-profile.js';

describe('task runner launch arguments', () => {
  it('parses whitespace, quotes, empty arguments and escapes', () => {
    expect(
      parseTaskRunnerLaunchArguments(
        `  --flag value 'two words' "three words" '' "a\\"b" plain\\ value  `,
      ),
    ).toEqual(['--flag', 'value', 'two words', 'three words', '', 'a"b', 'plain value']);
  });

  it('round-trips structured values without invoking a shell', () => {
    const arguments_ = [
      '--name',
      'two words',
      '',
      `quote'and"`,
      'line\nfeed',
      '$HOME',
      'C:\\Program Files\\Provon\\agent.exe',
      'trail\\',
    ];
    expect(parseTaskRunnerLaunchArguments(formatTaskRunnerLaunchArguments(arguments_))).toEqual(
      arguments_,
    );
    expect(formatTaskRunnerLaunchArguments([])).toBe('');
  });

  it('rejects incomplete quotes and preserves non-escape backslashes', () => {
    for (const input of [`'open`, '"open']) {
      expect(() => parseTaskRunnerLaunchArguments(input)).toThrow(TaskRunnerLaunchProfileError);
    }
    expect(parseTaskRunnerLaunchArguments('--config "C:\\Program Files\\x" trail\\')).toEqual([
      '--config',
      'C:\\Program Files\\x',
      'trail\\',
    ]);
  });

  it('enforces argument count and text limits', () => {
    const input = Array.from({ length: MAX_TASK_RUNNER_ARGUMENTS + 1 }, () => 'x').join(' ');
    expect(() => parseTaskRunnerLaunchArguments(input)).toThrow(/at most/u);
    expect(() => parseTaskRunnerLaunchArguments('x'.repeat(4_097))).toThrow(/at most/u);
  });

  it('normalizes automatic command discovery and never shares default argument arrays', () => {
    expect(parseTaskRunnerLaunchProfile({ command: '  ', arguments_text: ' --verbose ' })).toEqual({
      command: null,
      arguments: ['--verbose'],
    });
    const first = defaultTaskRunnerLaunchProfile();
    const second = defaultTaskRunnerLaunchProfile();
    first.arguments.push('--changed');
    expect(second).toEqual({ command: null, arguments: [] });
  });
});
