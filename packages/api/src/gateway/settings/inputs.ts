import {
  optionalNullableStringField,
  optionalStringListField,
  requiredBooleanField,
} from '../../session/request-parsing.js';

export function gatewaySettingsUpdateInput(body: Record<string, unknown>): {
  enabled: boolean;
  config: unknown;
  secret?: string | null;
  removeProviders?: string[];
} {
  const input: {
    enabled: boolean;
    config: unknown;
    secret?: string | null;
    removeProviders?: string[];
  } = {
    enabled: requiredBooleanField(body, 'enabled'),
    config: body.config,
  };
  const secret = optionalNullableStringField(body, 'secret');
  if (secret !== undefined) input.secret = secret;
  const removeProviders = optionalStringListField(body, 'removeProviders');
  if (removeProviders !== undefined) input.removeProviders = removeProviders;
  return input;
}
