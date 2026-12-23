import { describe, expect, it } from 'vitest';
import {
  buildDesktopOpenAppUrl,
  findProvonProtocolUrl,
  isProvonProtocolUrl,
} from './protocol-links.js';

describe('desktop protocol links', () => {
  it('builds the hosted open-app success URL from the configured Workbench', () => {
    expect(buildDesktopOpenAppUrl('https://app.provon.dev')).toBe(
      'https://app.provon.dev/open-app?source=login&app_brand=provon',
    );
    expect(buildDesktopOpenAppUrl('http://127.0.0.1:5173')).toBe(
      'http://127.0.0.1:5173/open-app?source=login&app_brand=provon',
    );
  });

  it('recognizes only provon protocol URLs', () => {
    expect(isProvonProtocolUrl('provon://open-app')).toBe(true);
    expect(isProvonProtocolUrl('https://app.provon.dev/open-app')).toBe(false);
    expect(isProvonProtocolUrl('not a url')).toBe(false);
  });

  it('finds the protocol URL among second-instance arguments', () => {
    expect(
      findProvonProtocolUrl([
        '/Applications/Provon.app/Contents/MacOS/Provon',
        '--x',
        'provon://open-app',
      ]),
    ).toBe('provon://open-app');
    expect(
      findProvonProtocolUrl(['/Applications/Provon.app/Contents/MacOS/Provon']),
    ).toBeUndefined();
  });
});
