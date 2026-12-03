import type { PasswordHashRecord } from '../credentials/password.js';

/**
 * Account-state consequences of a completed password reset.
 *
 * These are security policy, not persistence detail: whether completing a reset
 * proves control of the mailbox, and whether it invalidates sessions issued
 * earlier. They were previously implicit in the adapter's SQL, which made them
 * invisible to the domain and untestable without a database. The domain decides
 * them; the adapter only applies them.
 */
export interface PasswordResetEffects {
  /**
   * Mark the account's email verified when it is not already. Completing a
   * reset requires opening a link sent to that mailbox, which is the same proof
   * email verification asks for.
   */
  markEmailVerified: boolean;
  /**
   * Invalidate access issued at or before this timestamp, or `null` to leave
   * existing sessions alone. Set on reset so that a credential change revokes
   * sessions an attacker may already hold. The adapter must never move an
   * account's existing threshold backwards.
   */
  invalidateAccessIssuedBefore: number | null;
}

export interface PasswordResetCommand {
  execute(
    input: PasswordHashRecord & {
      tokenHash: string;
      now: number;
      effects: PasswordResetEffects;
    },
  ): Promise<{ userId: string; email: string }>;
}
