import { Hono } from 'hono';
import type { AccountSettingsStore } from '@provon/auth/users/account-settings';
import type { SessionRouteServices } from '../session/route-options.js';
import { sessionRoute } from '../session/session-route.js';
import { readJsonObject, inputObject } from '../session/request-parsing.js';

export interface AccountRouteServices extends SessionRouteServices {
  accountSettings: AccountSettingsStore;
}

export function createAccountRoutes(services: AccountRouteServices): Hono {
  const app = new Hono();

  app.get('/v1/account', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(await services.accountSettings.getSettings(user.id)),
    ),
  );

  app.patch('/v1/account', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      return c.json(await services.accountSettings.updateSettings(user.id, inputObject(body)));
    }),
  );

  app.post('/v1/account/session-revocations', async (c) =>
    sessionRoute(c, services, async (user) => {
      await services.accountSettings.revokeSessions(user.id, Date.now() + 1);
      return c.json({ revoked: true });
    }),
  );

  return app;
}
