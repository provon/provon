export interface EmailVerificationCommand {
  execute(input: { tokenHash: string; now: number }): Promise<{ userId: string; email: string }>;
}
