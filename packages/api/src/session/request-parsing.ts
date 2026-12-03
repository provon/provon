import type { Context } from 'hono';
import { MEMBERSHIP_ROLES, type MembershipRole } from '@provon/auth/access/roles';
import { WorkspaceValidationError } from '@provon/tenancy/workspace-store';
import { readJsonObject as readJsonObjectPayload } from '../http/request/payload.js';

const WORKSPACE_ROUTE_ROLE_SET = new Set<MembershipRole>(MEMBERSHIP_ROLES);

/**
 * Workspace routes model validation failures as domain errors
 * (`WorkspaceValidationError`) funnelled through `workspaceErrorResponse`, so
 * the field helpers below **throw** rather than returning a `Response`. Body
 * reading itself still returns a `Response`, delegating to the shared
 * `http/request/payload.js` reader so every route emits the same error shape.
 */
export async function readJsonObject(c: Context): Promise<Record<string, unknown> | Response> {
  return readJsonObjectPayload(c.req.raw);
}

export async function readFormData(c: Context): Promise<FormData | Response> {
  const formData = await c.req.formData().catch(() => null);
  if (!formData) {
    return c.json(
      { error: { code: 'INVALID_FORM_DATA', message: 'Request body must be valid form data' } },
      400,
    );
  }
  return formData;
}

export function inputObject(body: Record<string, unknown>): Record<string, unknown> {
  const input = body['input'];
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  return body;
}

export function stringField(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  return typeof value === 'string' ? value : '';
}

export function nullableStringField(body: Record<string, unknown>, field: string): string | null {
  const value = body[field];
  return typeof value === 'string' ? value : null;
}

export function numberField(body: Record<string, unknown>, field: string): number {
  const value = body[field];
  return typeof value === 'number' ? value : Number(value);
}

export function requiredStringField(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== 'string' || !value.trim()) {
    throw new WorkspaceValidationError(`${field} is required`);
  }
  return value.trim();
}

export function requiredBooleanField(body: Record<string, unknown>, field: string): boolean {
  if (!(field in body)) throw new WorkspaceValidationError(`${field} is required`);
  return booleanValue(body[field], field);
}

export function optionalBooleanField(
  body: Record<string, unknown>,
  field: string,
): boolean | undefined {
  return field in body ? booleanValue(body[field], field) : undefined;
}

export function booleanValue(value: unknown, field: string): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new WorkspaceValidationError(`${field} must be a boolean`);
}

export function numericValue(value: unknown): number | null {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

export function optionalNullableStringField(
  body: Record<string, unknown>,
  field: string,
): string | null | undefined {
  if (!(field in body)) return undefined;
  const value = body[field];
  if (value === null) return null;
  if (typeof value === 'string') return value;
  throw new WorkspaceValidationError(`${field} must be a string`);
}

export function optionalStringListField(
  body: Record<string, unknown>,
  field: string,
): string[] | undefined {
  if (!(field in body)) return undefined;
  const value = body[field];
  if (Array.isArray(value)) {
    return [...new Set(value.filter((entry): entry is string => typeof entry === 'string'))];
  }
  if (typeof value === 'string') {
    return [
      ...new Set(
        value
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean),
      ),
    ];
  }
  throw new WorkspaceValidationError(`${field} must be a string array`);
}

export function requiredParam(value: string, field: string): string {
  if (!value.trim()) throw new WorkspaceValidationError(`${field} is required`);
  return value;
}

export function roleField(body: Record<string, unknown>, field: string): MembershipRole {
  const role = requiredStringField(body, field);
  if (WORKSPACE_ROUTE_ROLE_SET.has(role as MembershipRole)) return role as MembershipRole;
  throw new WorkspaceValidationError(`${field} is invalid`);
}
