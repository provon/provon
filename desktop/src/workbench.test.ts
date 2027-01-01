import { describe, expect, it } from 'vitest';
import { production } from './remote-config.js';
import { internalWorkbenchPath, navigation } from './workbench.js';

const { workbench } = production;

describe('workbench page helpers', () => {
  it('accepts only same-origin paths for post-sign-in navigation', () => {
    expect(internalWorkbenchPath('/projects/demo/traces?tab=1#top', workbench)).toBe(
      '/projects/demo/traces?tab=1#top',
    );
    expect(internalWorkbenchPath('/onboarding?step=connect&project=guided', workbench)).toBe(
      '/onboarding?step=connect&project=guided',
    );
    expect(internalWorkbenchPath('https://elsewhere.test/projects/demo', workbench)).toBeNull();
    expect(internalWorkbenchPath('//elsewhere.test/projects/demo', workbench)).toBeNull();
    expect(internalWorkbenchPath('/\\elsewhere.test', workbench)).toBeNull();
    expect(internalWorkbenchPath('projects/demo', workbench)).toBeNull();
    expect(internalWorkbenchPath(undefined, workbench)).toBeNull();
  });

  it('keeps only the hosted Workbench inside the window', () => {
    expect(navigation(`${workbench}/projects/demo`, workbench)).toBe('inside');
    expect(navigation(`${workbench}/login`, workbench)).toBe('inside');
    expect(navigation('https://provon.dev/privacy', workbench)).toBe('outside');
    expect(navigation('https://accounts.google.com/o/oauth2/auth', workbench)).toBe('outside');
    expect(navigation('file:///tmp/test', workbench)).toBe('block');
    expect(navigation('http://127.0.0.1/evil', workbench)).toBe('block');
  });
});
