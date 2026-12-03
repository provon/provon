import { describe, expect, it } from 'vitest';
import {
  managedProviderModelIds,
  createManagedProviderProject,
  isManagedModelReference,
} from './managed-project.js';
import {
  managedProjectCredentials,
  managedProjectSnapshot,
} from './__fixtures__/managed-model-targets.js';

function create(
  snapshot: unknown = managedProjectSnapshot(),
  credentials = managedProjectCredentials,
) {
  return createManagedProviderProject({ snapshot, credentials });
}

describe('createManagedProviderProject', () => {
  it('projects conservative caps and shared features across the vendor chain', () => {
    const project = create();
    expect(project.modelCaps('provon/deepseek-flash')).toEqual({
      id: 'provon/deepseek-flash',
      inputCapTokens: 32768,
      outputCapTokens: 4096,
      features: ['streaming'],
    });
    expect(project.modelCaps('PROVON/DeepSeek-Flash')?.id).toBe('provon/deepseek-flash');
    expect(project.modelCaps('provon/unknown')).toBeNull();
  });

  it('resolves vendor credentials only by snapshot secret reference', () => {
    const project = create();
    expect(project.resolveCredential('cf-ai-secret')).toEqual({ apiKey: 'cf-token' });
    expect(project.resolveCredential('missing')).toBeNull();
  });

  it('lists only managed model aliases even when the snapshot contains project Auto settings', () => {
    expect(managedProviderModelIds(create())).toEqual(['provon/deepseek-flash']);
    const snapshot = managedProjectSnapshot();
    snapshot.config.autoRouter = { enabled: true };
    expect(managedProviderModelIds(create(snapshot))).toEqual(['provon/deepseek-flash']);
  });

  it('fails startup when a credential binding is missing', () => {
    expect(() =>
      create(managedProjectSnapshot(), { 'cf-ai-secret': { apiKey: 'x' } } as never),
    ).toThrow('Missing credential binding: deepseek-official-secret');
  });

  it.each([
    [
      'plugins',
      (s: ReturnType<typeof managedProjectSnapshot>) =>
        (s.plugins = [{ id: 'provon.cache.exact' }] as never),
    ],
    [
      'trace persistence',
      (s: ReturnType<typeof managedProjectSnapshot>) =>
        (s.observability = { traceCapture: { mode: 'all' } } as never),
    ],
  ])('rejects business configuration: %s', (_name, mutate) => {
    const snapshot = managedProjectSnapshot();
    mutate(snapshot);
    expect(() => create(snapshot)).toThrow('must not contain business usage policies');
  });

  it('rejects targets that recurse into the platform provider', () => {
    const snapshot = managedProjectSnapshot();
    const targets = [...snapshot.targets];
    targets[1] = { ...snapshot.targets[1]!, provider: 'provon' };
    expect(() => create({ ...snapshot, targets })).toThrow(
      'cannot recurse into the platform provider',
    );
  });

  it('rejects secret headers outside credential bindings', () => {
    const snapshot = managedProjectSnapshot();
    const targets = [...snapshot.targets];
    targets[0] = { ...snapshot.targets[0]!, headerOverrides: { Authorization: 'x' } };
    expect(() => create({ ...snapshot, targets })).toThrow('belongs in credential bindings');
  });

  it('requires verified caps on every enabled binding', () => {
    const snapshot = managedProjectSnapshot();
    snapshot.targets[0]!.modelBindings[0] = {
      ...snapshot.targets[0]!.modelBindings[0]!,
      maxOutputTokens: null,
    };
    expect(() => create(snapshot)).toThrow('requires valid contextWindow and maxOutputTokens');
  });

  it.each(['deepseek-flash', 'provon/*', 'provon/a,provon/b'])(
    'rejects a policy pattern that is not an exact provon alias: %s',
    (pattern) => {
      const snapshot = managedProjectSnapshot();
      snapshot.config.modelPolicies![0] = {
        ...snapshot.config.modelPolicies![0]!,
        modelPattern: pattern,
      };
      expect(() => create(snapshot)).toThrow();
    },
  );

  it('rejects substitutions and a primary model that differs from the alias', () => {
    const substituting = managedProjectSnapshot();
    substituting.config.modelPolicies![0] = {
      ...substituting.config.modelPolicies![0]!,
      substitutions: [{ provider: 'deepseek', gatewayModelId: 'provon/other' }],
    } as never;
    expect(() => create(substituting)).toThrow('do not substitute');

    const renamed = managedProjectSnapshot();
    renamed.config.modelPolicies![0]!.primary = {
      provider: 'deepseek',
      targetId: 'deepseek-official',
      gatewayModelId: 'provon/other',
    };
    expect(() => create(renamed)).toThrow('must equal its public alias');
  });

  it('rejects a route without an enabled target or binding for the alias', () => {
    const disabled = managedProjectSnapshot();
    const disabledTargets = [...disabled.targets];
    disabledTargets[1] = { ...disabled.targets[1]!, enabled: false };
    expect(() => create({ ...disabled, targets: disabledTargets })).toThrow(
      'unknown or disabled target cloudflare/cf-ai',
    );

    const unbound = managedProjectSnapshot();
    unbound.targets[1]!.modelBindings[0] = {
      ...unbound.targets[1]!.modelBindings[0]!,
      enabled: false,
    };
    expect(() => create(unbound)).toThrow('has no enabled provon/deepseek-flash binding');
  });
});

describe('isManagedModelReference', () => {
  it('matches only the provon namespace', () => {
    expect(isManagedModelReference(' Provon/deepseek-flash ')).toBe(true);
    expect(isManagedModelReference('deepseek/deepseek-chat')).toBe(false);
    expect(isManagedModelReference(undefined)).toBe(false);
  });
});
