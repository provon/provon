export const DESKTOP_PROTOCOL = 'provon';
export const DESKTOP_OPEN_APP_PATH = '/open-app';
export const DESKTOP_OPEN_APP_DEEP_LINK = `${DESKTOP_PROTOCOL}://open-app`;

/** Hosted success page shown to the system browser after the loopback exchange. */
export function buildDesktopOpenAppUrl(workbench: string): string {
  const url = new URL(DESKTOP_OPEN_APP_PATH, workbench);
  url.searchParams.set('source', 'login');
  url.searchParams.set('app_brand', 'provon');
  return url.toString();
}

export function isProvonProtocolUrl(value: string): boolean {
  try {
    return new URL(value).protocol === `${DESKTOP_PROTOCOL}:`;
  } catch {
    return false;
  }
}

/** Extracts a `provon://` deep link forwarded as a second-instance argument. */
export function findProvonProtocolUrl(argv: readonly string[]): string | undefined {
  return argv.find((value) => isProvonProtocolUrl(value));
}
