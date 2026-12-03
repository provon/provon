import { describe, expect, it } from 'vitest';
import { load } from './page';

describe('project root page', () => {
  it('redirects the canonical project slug to Home', async () => {
    try {
      await load({
        parent: async () => ({ projectSlug: 'bw01-project' }),
      } as never);
      expect.fail('expected redirect');
    } catch (error) {
      expect(error).toMatchObject({
        status: 303,
        location: '/projects/bw01-project/dashboard',
      });
    }
  });
});
