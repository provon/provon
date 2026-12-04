import { CliCommandInputError } from './cli-errors.js';

/**
 * Resolves a secret from an inline flag or stdin. Keeping this in one place
 * gives every command the same conflict and empty-input errors instead of
 * exposing secrets in shell history for each new credential surface.
 */
export async function resolveSecretInput(input: {
  inline: string | undefined;
  fromStdin: boolean | undefined;
  readStdin: () => Promise<Uint8Array>;
  label: string;
  codePrefix: string;
}): Promise<string> {
  if (input.inline !== undefined && input.fromStdin === true) {
    throw new CliCommandInputError(
      `${input.codePrefix}.conflicting_secret_input`,
      `Provide either ${input.label} or the stdin flag, not both.`,
    );
  }
  if (input.fromStdin === true) {
    const secret = new TextDecoder().decode(await input.readStdin()).trim();
    if (!secret) {
      throw new CliCommandInputError(
        `${input.codePrefix}.missing_secret`,
        'stdin did not contain a secret.',
      );
    }
    return secret;
  }
  if (!input.inline) {
    throw new CliCommandInputError(
      `${input.codePrefix}.missing_secret`,
      `Provide ${input.label} or the stdin flag.`,
    );
  }
  return input.inline;
}
