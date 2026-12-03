import { describe, expect, it } from 'vitest';
import { formatCliError, getCliExitCode } from './cli-errors.js';

describe('CLI error handling', () => {
  it.each(['commander.help', 'commander.helpDisplayed', 'commander.version'])(
    'maps %s to success',
    (code) => {
      expect(getCliExitCode({ code })).toBe(0);
    },
  );

  it.each([
    'commander.excessArguments',
    'commander.invalidArgument',
    'commander.invalidOptionArgument',
    'commander.missingArgument',
    'commander.missingMandatoryOptionValue',
    'commander.unknownCommand',
    'commander.unknownOption',
  ])('maps %s to a usage error', (code) => {
    expect(getCliExitCode({ code })).toBe(2);
  });

  it('leaves non-commander errors unmapped', () => {
    expect(getCliExitCode(new Error('boom'))).toBeUndefined();
    expect(getCliExitCode(null)).toBeUndefined();
  });

  it('formats runtime errors with the command name prefix', () => {
    expect(formatCliError(new Error('boom'))).toBe('provon: boom\n');
    expect(formatCliError(null)).toBe('provon: null\n');
  });
});
