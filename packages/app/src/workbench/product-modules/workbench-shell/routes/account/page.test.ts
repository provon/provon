import { describe, expect, it } from 'vitest';
import { load } from './page';

describe('account root page', () => {
  it('redirects to account settings after the parent verifies the session', async () => {
    const parent = async () => ({ session: { user: { id: 'user-1' } } });

    try {
      await load({ parent } as never);
      expect.fail('expected redirect');
    } catch (error) {
      expect(error).toMatchObject({ status: 303, location: '/settings/account/profile' });
    }
  });
});
