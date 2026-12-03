import { nullableStringField, stringField } from '../session/request-parsing.js';

export function workspaceInitializationInput(body: Record<string, unknown>): {
  organizationName: string;
  projectName: string;
} {
  return {
    organizationName: stringField(body, 'organizationName'),
    projectName: stringField(body, 'projectName'),
  };
}

export function workspaceProvisionInput(body: Record<string, unknown>): {
  organizationName?: string;
  projectName?: string;
} {
  return {
    organizationName: nullableStringField(body, 'organizationName') ?? undefined,
    projectName: nullableStringField(body, 'projectName') ?? undefined,
  };
}
