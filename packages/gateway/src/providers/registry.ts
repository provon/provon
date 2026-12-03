/**
 * Runtime provider registry: manifests plus the driver that carries each
 * provider's translator.
 *
 * Only the request path may import this module. Metadata-only consumers must use
 * `./manifest-registry.ts`, otherwise they pull every translator — including the
 * private Provon backend translator — into read-only catalog code.
 */
import { presetGatewayProviderDrivers } from './drivers.js';
import { openAICompatibleTranslator } from './openai-compatible/translator.js';
import { createProvonProviderManifest } from './provon/manifest.js';
import {
  createGatewayProviderManifestRegistry,
  type GatewayProviderManifestRegistry,
} from './manifest-registry.js';
import type { GatewayProviderDriver } from './types.js';

export interface GatewayProviderRegistry extends GatewayProviderManifestRegistry {
  readonly drivers: readonly GatewayProviderDriver[];
  driver(provider: string): GatewayProviderDriver | null;
}

export function createGatewayProviderRegistry(
  drivers: readonly GatewayProviderDriver[],
): GatewayProviderRegistry {
  const driversByProvider = new Map<string, GatewayProviderDriver>(
    drivers.map((driver) => [driver.manifest.provider, driver]),
  );
  const registry = createGatewayProviderManifestRegistry(drivers.map((driver) => driver.manifest));

  return {
    ...registry,
    drivers,
    driver(provider) {
      return driversByProvider.get(registry.normalize(provider)) ?? null;
    },
  };
}

export const defaultGatewayProviderRegistry = createGatewayProviderRegistry(
  presetGatewayProviderDrivers,
);

export function listGatewayProviderDrivers(): readonly GatewayProviderDriver[] {
  return defaultGatewayProviderRegistry.drivers;
}

/**
 * The registry used by a deployment's request and management paths. The
 * managed provider manifest/driver exists only when the deployment is
 * configured to serve managed models; otherwise it is invisible everywhere
 * (catalog, capability matrix, provider pages).
 */
export function createDeploymentProviderRegistry(options?: {
  /** Public managed model ids; undefined or an empty list hides the managed provider. */
  managedModels?: readonly string[];
}): GatewayProviderRegistry {
  const officialManifest =
    options?.managedModels && options.managedModels.length
      ? createProvonProviderManifest(options.managedModels)
      : null;
  const drivers = officialManifest
    ? [
        ...presetGatewayProviderDrivers,
        {
          id: officialManifest.provider,
          manifest: officialManifest,
          // The official entry never executes vendor calls itself; official
          // models resolve to vendor targets, and the identity translator keeps
          // the entry usable if the registry is queried as a driver.
          adapter: openAICompatibleTranslator,
        },
      ]
    : presetGatewayProviderDrivers;
  return createGatewayProviderRegistry(drivers);
}
