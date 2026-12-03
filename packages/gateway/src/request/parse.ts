import { extractRequestMetadataFromBody, type GatewayBodyMetadata } from './metadata.js';
import { realtimeModelFromBody } from '../openai-api/realtime.js';
import {
  gatewayRequestCapabilityRequirementsFromBody,
  type GatewayRequestCapabilityRequirements,
} from '../providers/capabilities.js';
import {
  defaultGatewayProviderRegistry,
  type GatewayProviderRegistry,
} from '../providers/registry.js';
import { parseJsonRecord } from '../http/json.js';
import type { GatewayModelReference } from './types.js';

export interface GatewayParsedRequest {
  bodyText: string;
  body: Record<string, unknown> | null;
  metadata: GatewayBodyMetadata;
  requirements: GatewayRequestCapabilityRequirements;
  modelReferences: GatewayModelReference[];
}

export function parseGatewayRequest(input: {
  bodyText: string;
  path: string;
  requestUrl?: string;
  providerRegistry?: GatewayProviderRegistry;
  knownProviderIds?: readonly string[];
}): GatewayParsedRequest {
  const body = parseJsonRecord(input.bodyText);
  const providerRegistry = input.providerRegistry ?? defaultGatewayProviderRegistry;
  return {
    bodyText: input.bodyText,
    body,
    metadata: extractRequestMetadataFromBody(body),
    requirements: gatewayRequestCapabilityRequirementsFromBody({
      path: input.path,
      body,
    }),
    modelReferences: parseModelReferences(
      input.bodyText,
      body,
      input.requestUrl,
      providerRegistry,
      input.knownProviderIds,
    ),
  };
}

export function parseModelReferences(
  bodyText: string,
  body: Record<string, unknown> | null = parseJsonRecord(bodyText),
  requestUrl?: string,
  providerRegistry: GatewayProviderRegistry = defaultGatewayProviderRegistry,
  knownProviderIds: readonly string[] = [],
): GatewayModelReference[] {
  const model =
    stringModelFromQuery(requestUrl) ??
    stringModelFromBody(body) ??
    stringModelFromFormBody(bodyText);
  if (!model) {
    return [
      {
        raw: '',
        model: '',
        order: 0,
      },
    ];
  }

  return model
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((raw, order) => ({
      ...parseModelReference(raw, providerRegistry, knownProviderIds),
      order,
    }));
}

function parseModelReference(
  raw: string,
  providerRegistry: GatewayProviderRegistry,
  knownProviderIds: readonly string[],
): Omit<GatewayModelReference, 'order'> {
  const parts = raw.split('/').filter(Boolean);
  const first = parts[0] ? providerRegistry.normalize(parts[0]) : null;
  const last = parts.length > 1 ? providerRegistry.normalize(parts[parts.length - 1]!) : null;
  const known = new Set(knownProviderIds.map((provider) => providerRegistry.normalize(provider)));

  if (first && parts.length > 1 && (providerRegistry.isKnownProvider(first) || known.has(first))) {
    return { raw, provider: first, model: parts.slice(1).join('/') };
  }

  if (last && parts.length > 1 && (providerRegistry.isKnownProvider(last) || known.has(last))) {
    return { raw, provider: last, model: parts.slice(0, -1).join('/') };
  }

  return { raw, model: raw };
}

function stringModelFromBody(body: Record<string, unknown> | null): string | null {
  return realtimeModelFromBody(body);
}

function stringModelFromFormBody(bodyText: string): string | null {
  if (!bodyText.includes('model')) return null;
  const urlEncodedModel = new URLSearchParams(bodyText).get('model');
  if (urlEncodedModel?.trim()) return urlEncodedModel;
  const multipartMatch = bodyText.match(/name="model"(?:\r?\n[^\r\n]*)?\r?\n\r?\n([^\r\n]+)/i);
  return multipartMatch?.[1]?.trim() || null;
}

function stringModelFromQuery(requestUrl: string | undefined): string | null {
  if (!requestUrl) return null;
  try {
    const model = new URL(requestUrl).searchParams.get('model');
    return model?.trim() || null;
  } catch {
    return null;
  }
}
