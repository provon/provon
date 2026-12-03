import type { ApiClient } from '$lib/api/client';
import { ApiError } from '$lib/api/errors';
import { getObservedUser } from '$lib/api/traces';
import { normalizeObservedUserRouteId } from '$lib/observability/observed-user-route';
import type { UserSummary } from '$lib/api/observability-read-model';

export interface UserDetailData {
  user: UserSummary | null;
}

export async function loadUserDetail(client: ApiClient, userId: string): Promise<UserDetailData> {
  const routeUserId = normalizeObservedUserRouteId(userId) ?? userId;
  try {
    return { user: await getObservedUser(client, routeUserId) };
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) return { user: null };
    throw cause;
  }
}
