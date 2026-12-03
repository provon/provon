export interface SignInNotice {
  title: string;
  lines: readonly string[];
}

declare const __PROVON_SIGN_IN_NOTICE__: SignInNotice | null;

/** Build-time public text, never authentication configuration or secret material. */
export function parseSignInNotice(value?: string): SignInNotice | null {
  if (!value?.trim()) return null;
  let notice: unknown;
  try {
    notice = JSON.parse(value);
  } catch {
    throw new Error('Invalid PROVON_SIGN_IN_NOTICE: expected a JSON notice with title and lines');
  }
  if (!notice || typeof notice !== 'object' || Array.isArray(notice)) {
    throw new Error('Invalid PROVON_SIGN_IN_NOTICE: expected a notice object');
  }
  const { title, lines } = notice as Record<string, unknown>;
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    !Array.isArray(lines) ||
    lines.length === 0 ||
    lines.some((line: unknown) => typeof line !== 'string' || !line.trim())
  ) {
    throw new Error('Invalid PROVON_SIGN_IN_NOTICE: expected a nonempty title and text lines');
  }
  return { title: title.trim(), lines: lines.map((line: string) => line.trim()) };
}

export function configuredSignInNotice(): SignInNotice | null {
  return typeof __PROVON_SIGN_IN_NOTICE__ === 'undefined' ? null : __PROVON_SIGN_IN_NOTICE__;
}
