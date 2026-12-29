import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$app/environment', () => ({ browser: false }));
vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/projects/demo'), params: {}, data: {} },
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn() }));
vi.mock('$lib/desktop-host', () => ({ getDesktopHost: () => null }));
vi.mock('$lib/api/browser-client', () => ({ apiClient: {} }));

import ProjectQuickstart from './ProjectQuickstart.svelte';

describe('ProjectQuickstart setup card', () => {
  it('renders the dismissible setup card while the project is not activated', () => {
    const { body } = render(ProjectQuickstart, {
      props: {
        projectId: 'project_1',
        projectActivatedAt: null,
        apiBaseUrl: 'http://localhost',
        maskedApiKey: null,
        userId: 'user_1',
      },
    });

    expect(body).toContain('Finish setup');
    expect(body).toContain('Open project setup');
    expect(body).toContain('Dismiss setup');
  });

  it('renders nothing once the project is activated', () => {
    const { body } = render(ProjectQuickstart, {
      props: {
        projectId: 'project_1',
        projectActivatedAt: 1_700_000_000_000,
        apiBaseUrl: 'http://localhost',
        maskedApiKey: null,
        userId: 'user_1',
      },
    });

    expect(body).not.toContain('Finish setup');
  });
});
