import type { MembershipRole } from './roles.js';

export type Permission =
  | 'organization:read'
  | 'organization:update'
  | 'organization:delete'
  | 'organization:members:read'
  | 'organization:members:write'
  | 'organization:projects:create'
  | 'project:read'
  | 'project:update'
  | 'project:delete'
  | 'project:members:read'
  | 'project:members:write'
  | 'project:apiKeys:write'
  | 'project:mcp:manage'
  | 'project:models:manage'
  | 'project:data:read'
  | 'project:data:write';

export const ROLE_PERMISSIONS: Record<MembershipRole, readonly Permission[]> = {
  OWNER: [
    'organization:read',
    'organization:update',
    'organization:delete',
    'organization:members:read',
    'organization:members:write',
    'organization:projects:create',
    'project:read',
    'project:update',
    'project:delete',
    'project:members:read',
    'project:members:write',
    'project:apiKeys:write',
    'project:mcp:manage',
    'project:models:manage',
    'project:data:read',
    'project:data:write',
  ],
  ADMIN: [
    'organization:read',
    'organization:update',
    'organization:members:read',
    'organization:members:write',
    'organization:projects:create',
    'project:read',
    'project:update',
    'project:delete',
    'project:members:read',
    'project:members:write',
    'project:apiKeys:write',
    'project:mcp:manage',
    'project:models:manage',
    'project:data:read',
    'project:data:write',
  ],
  MEMBER: [
    'organization:read',
    'organization:members:read',
    'organization:projects:create',
    'project:read',
    'project:update',
    'project:members:read',
    'project:data:read',
    'project:data:write',
  ],
  VIEWER: [
    'organization:read',
    'organization:members:read',
    'project:read',
    'project:members:read',
    'project:data:read',
  ],
};

export function hasPermission(role: MembershipRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
