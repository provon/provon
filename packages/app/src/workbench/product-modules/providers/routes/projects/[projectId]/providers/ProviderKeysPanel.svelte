<script lang="ts">
  import { flip } from 'svelte/animate';
  import type { GatewayProviderOption } from '$lib/gateway/provider-catalog';
  import { cn } from '$lib/utils';
  import { Button } from '$lib/components/ui/button';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import { Input } from '$lib/components/ui/input';
  import SearchInput from '$lib/components/ui/search-input/SearchInput.svelte';
  import { Segmented } from '$lib/components/ui/segmented';
  import * as Select from '$lib/components/ui/select';
  import { Switch } from '$lib/components/ui/switch';
  import { Textarea } from '$lib/components/ui/textarea';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import CircleCheckBig from '@lucide/svelte/icons/circle-check-big';
  import GripVertical from '@lucide/svelte/icons/grip-vertical';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Plus from '@lucide/svelte/icons/plus';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import X from '@lucide/svelte/icons/x';
  import type { GatewayProviderEndpoint, GatewayProviderEndpointConfig, GatewayProviderFeature } from '@provon/gateway/providers/types';
  import { GATEWAY_PROVIDER_FEATURES } from '@provon/gateway/providers/types';
  import type { GatewayProviderKeyManagementRecord, GatewayProviderKeyModelBindingRecord } from '@provon/gateway/providers/keys';
  import {
    SHADOW_ITEM_MARKER_PROPERTY_NAME,
    dragHandle,
    dragHandleZone,
    type DndEvent,
  } from 'svelte-dnd-action';
  import { ApiClient } from '$lib/api/client';
  import {
    createGatewayProviderKey,
    deleteGatewayProviderKey,
    deleteGatewayProviderKeyModelBinding,
    reorderGatewayProviderKeys,
    probeGatewayProviderHealth,
    testGatewayProviderConnection,
    updateGatewayProviderKey,
    updateGatewayProviderKeyEnabled,
    upsertGatewayProviderKeyModelBinding,
  } from '$lib/api/gateway';
  import { toast } from 'svelte-sonner';
  import { invalidateAll } from '$app/navigation';
  import { targetBelongsToProviderGroup } from '$lib/gateway/provider-target-grouping';
  import {
    resolveCustomHealthProbeBaseUrl,
    resolveHealthProbeBaseUrl,
  } from '../../../../provider-health-probe';

  type ProviderKeyDndRecord = GatewayProviderKeyManagementRecord & {
    [SHADOW_ITEM_MARKER_PROPERTY_NAME]?: boolean;
  };
  type CustomAuthKind = 'bearer' | 'header' | 'none';
  type CustomEndpointMode = 'base-url' | 'exact-url';
  type ResponsesMode = 'disabled' | 'native' | 'bridge-chat-completions';

  const keyDndFlipDurationMs = 140;
  const keyDndZoneType = `provider-keys-${Math.random().toString(36).slice(2)}`;
  const customAuthOptions: ReadonlyArray<{ value: CustomAuthKind; label: string; hint: string }> = [
    { value: 'bearer', label: 'Bearer token', hint: 'Authorization: Bearer <key>' },
    { value: 'header', label: 'API key header', hint: 'Sent as a custom header.' },
    { value: 'none', label: 'No authentication', hint: 'No credential sent.' },
  ];
  const responsesModeOptions: ReadonlyArray<{ value: ResponsesMode; label: string; hint: string }> = [
    { value: 'disabled', label: 'Off', hint: 'Responses requests are rejected.' },
    { value: 'native', label: 'Native', hint: 'Upstream implements /responses.' },
    {
      value: 'bridge-chat-completions',
      label: 'Via Chat Completions',
      hint: 'Translated onto the chat endpoint.',
    },
  ];
  const customEndpointModeOptions: ReadonlyArray<{
    value: CustomEndpointMode;
    label: string;
  }> = [
    { value: 'base-url', label: 'Base URL' },
    { value: 'exact-url', label: 'Exact URLs' },
  ];

  const ENDPOINT_OPTIONS: ReadonlyArray<{ value: GatewayProviderEndpoint; label: string }> = [
    { value: 'chat-completions', label: 'Chat completions' },
    { value: 'responses', label: 'Responses' },
    { value: 'decisions', label: 'Decisions' },
    { value: 'messages', label: 'Messages' },
    { value: 'embeddings', label: 'Embeddings' },
    { value: 'rerank', label: 'Rerank' },
    { value: 'ocr', label: 'OCR' },
    { value: 'image-generations', label: 'Image generation' },
    { value: 'image-edits', label: 'Image edits' },
    { value: 'image-variations', label: 'Image variations' },
    { value: 'audio-transcriptions', label: 'Audio transcription' },
    { value: 'audio-speech', label: 'Audio speech (TTS)' },
    { value: 'moderations', label: 'Moderations' },
    { value: 'videos', label: 'Videos' },
    { value: 'video-extensions', label: 'Video extensions' },
    { value: 'video-edits', label: 'Video edits' },
  ];

  const FEATURE_OPTIONS: ReadonlyArray<{ value: GatewayProviderFeature; label: string }> =
    GATEWAY_PROVIDER_FEATURES.map((value) => ({
      value,
      label: value
        .split('-')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' '),
    }));

  const CONTEXT_WINDOW_PRESETS: ReadonlyArray<{ label: string; value: number }> = [
    { label: '4K', value: 4_096 },
    { label: '8K', value: 8_192 },
    { label: '16K', value: 16_384 },
    { label: '32K', value: 32_768 },
    { label: '48K', value: 49_152 },
    { label: '64K', value: 65_536 },
    { label: '96K', value: 98_304 },
    { label: '128K', value: 131_072 },
    { label: '200K', value: 200_000 },
    { label: '256K', value: 262_144 },
    { label: '512K', value: 524_288 },
    { label: '1M', value: 1_048_576 },
  ];

  const MAX_OUTPUT_PRESETS: ReadonlyArray<{ label: string; value: number }> = [
    { label: '1K', value: 1_024 },
    { label: '2K', value: 2_048 },
    { label: '4K', value: 4_096 },
    { label: '8K', value: 8_192 },
    { label: '16K', value: 16_384 },
    { label: '32K', value: 32_768 },
    { label: '64K', value: 65_536 },
    { label: '128K', value: 131_072 },
  ];

  type CapabilityDraft = {
    gatewayModelId: string;
    upstreamSameAsGateway: boolean;
    upstreamModelId: string;
    endpointTypes: GatewayProviderEndpoint[];
    features: GatewayProviderFeature[];
    contextWindow: string;
    maxOutputTokens: string;
  };

  let {
    keys,
    providerOption,
    projectId,
    readyKeyCount = 0,
    capabilityScope = 'chat',
    onChanged,
  } = $props<{
    keys: GatewayProviderKeyManagementRecord[];
    providerOption: GatewayProviderOption;
    projectId: string;
    readyKeyCount?: number;
    /** Decision providers expose one endpoint; only the model mapping remains configurable. */
    capabilityScope?: 'chat' | 'decision';
    /** Called after a mutation when the panel is embedded outside route data (Settings overlay). */
    onChanged?: () => void | Promise<void>;
  }>();

  const decisionCapability = $derived(capabilityScope === 'decision');

  const apiClient = $derived(new ApiClient().withProject(projectId));

  let query = $state('');
  let createKeyOpen = $state(false);
  let customEndpointMode = $state<CustomEndpointMode>('exact-url');
  let customDisplayName = $state('');
  let customProviderId = $state('');
  let customProviderIdEdited = $state(false);
  let customBaseUrl = $state('');
  let customChatCompletionsUrl = $state('');
  let customDecisionsUrl = $state('');
  let customResponsesUrl = $state('');
  let customAuthKind = $state<CustomAuthKind>('bearer');
  let customResponsesMode = $state<ResponsesMode>('disabled');
  let testingCustomProvider = $state(false);
  let customTestResult = $state<{ ok: boolean; message: string } | null>(null);
  let checkingHealth = $state(false);
  let healthResult = $state<{ ok: boolean; message: string } | null>(null);

  let inlineFilterModeByKeyId = $state<Record<string, 'all' | 'specific'>>({});
  let editingCapabilityByKeyId = $state<Record<string, string | 'new' | null>>({});
  let capabilityDraftByKeyId = $state<Record<string, CapabilityDraft>>({});
  let deleteKeyId = $state<string | null>(null);
  let deleteSubmitting = $state(false);
  let dndKeys = $state<ProviderKeyDndRecord[]>([]);
  let isKeyDndActive = $state(false);
  let orderedKeyIdsValue = $state('');
  let optimisticKeyOrderIds = $state<string[] | null>(null);
  let dirtyByKeyId = $state<Record<string, boolean>>({});
  let replacingSecretByKeyId = $state<Record<string, boolean>>({});
  let editorNonceByKeyId = $state<Record<string, number>>({});
  let responsesModeByKeyId = $state<Record<string, ResponsesMode>>({});

  const scopedKeys = $derived(
    keys.filter((key: GatewayProviderKeyManagementRecord) =>
      targetBelongsToProviderGroup(providerOption.value, key),
    ),
  );
  const orderedScopedKeys = $derived(resolveOrderedKeys(scopedKeys, optimisticKeyOrderIds));
  const visibleKeys = $derived(
    orderedScopedKeys.filter((key: GatewayProviderKeyManagementRecord) => keyMatchesQuery(key)),
  );
  const searchText = $derived(query.trim());
  const canDragReorderKeys = $derived(searchText.length === 0 && visibleKeys.length > 1);
  const renderedKeys: ProviderKeyDndRecord[] = $derived(
    isKeyDndActive ? dndKeys : visibleKeys,
  );
  const createsSystemOneProvider = $derived(providerOption.value === 'systemone');
  const createsCustomProvider = $derived(
    providerOption.value === 'openai-compatible' || createsSystemOneProvider,
  );
  const customDriverId = $derived(
    createsSystemOneProvider ? 'systemone' : 'openai-compatible',
  );
  const displayNamePlaceholder = $derived(
    createsCustomProvider ? 'Defaults to ID' : `${providerOption.label} key`,
  );
  const baseUrlPlaceholder = $derived(
    providerOption.baseUrlPlaceholder ?? 'Use provider default',
  );
  const canCreateKey = $derived(providerOption.providerKind !== 'custom');
  const healthProbeSupported = $derived(
    (providerOption.endpoints ?? []).includes('decisions'),
  );
  const keysCountLabel = $derived(
    keys.length === 0 ? 'No keys' : `${readyKeyCount}/${keys.length} ready`,
  );
  const customProviderIdPreview = $derived(
    `${customProviderId.trim() || 'custom-provider'}/your-model`,
  );
  const baseUrlChatPreview = $derived(
    `${(customBaseUrl.trim() || 'https://api.example.com/v1').replace(/\/+$/, '')}/chat/completions`,
  );
  const baseUrlSystemOnePreview = $derived(
    `${(customBaseUrl.trim() || 'https://api.example.com').replace(/\/+$/, '')}/v1/systemone`,
  );
  const customAuthHint = $derived(
    customAuthOptions.find((option) => option.value === customAuthKind)?.hint ?? '',
  );
  const customResponsesModeHint = $derived(
    responsesModeOptions.find((option) => option.value === customResponsesMode)?.hint ?? '',
  );
  const deleteKey = $derived(
    deleteKeyId
      ? scopedKeys.find((key: GatewayProviderKeyManagementRecord) => key.id === deleteKeyId) ?? null
      : null,
  );

  const headerOverridesJsonPlaceholder = '{"x-provider":"value"}';

  function keyRequiresSecret(key: GatewayProviderKeyManagementRecord): boolean {
    return key.authType === 'byok' && key.authScheme?.kind !== 'none';
  }

  function keyHasSecret(key: GatewayProviderKeyManagementRecord): boolean {
    if (!keyRequiresSecret(key)) return true;
    return key.credentials.some((credential) => credential.enabled && credential.hasSecret);
  }

  function keyStatus(key: GatewayProviderKeyManagementRecord): string | null {
    if (!key.enabled) return 'Disabled';
    if (!keyHasSecret(key)) return 'Needs key';
    return null;
  }

  function keySecretSummary(key: GatewayProviderKeyManagementRecord): string {
    if (!keyRequiresSecret(key)) return 'No key required';
    const primary = key.credentials[0];
    if (!primary) return 'No key';
    if (!primary.hasSecret) return 'Missing secret';
    return primary.maskedSecret ?? primary.label ?? 'Stored key';
  }

  function keyMaskedSecret(key: GatewayProviderKeyManagementRecord): string | null {
    if (!keyRequiresSecret(key)) return null;
    return key.credentials[0]?.maskedSecret ?? null;
  }

  function isReplacingSecret(key: GatewayProviderKeyManagementRecord): boolean {
    return replacingSecretByKeyId[key.id] === true;
  }

  function setReplacingSecret(key: GatewayProviderKeyManagementRecord, replacing: boolean): void {
    replacingSecretByKeyId = { ...replacingSecretByKeyId, [key.id]: replacing };
  }

  function keyEndpointSummary(key: GatewayProviderKeyManagementRecord): string {
    if (key.endpointConfig?.mode === 'exact-url') {
      return (
        key.endpointConfig.endpointUrls['chat-completions'] ??
        key.endpointConfig.endpointUrls.decisions ??
        Object.values(key.endpointConfig.endpointUrls)[0] ??
        'No endpoint'
      );
    }
    if (key.endpointConfig?.mode === 'base-url') return key.endpointConfig.baseUrl;
    return key.baseUrl ?? 'Provider default';
  }

  function responsesModeForConfig(
    config: GatewayProviderEndpointConfig | null,
  ): ResponsesMode {
    if (!config) return 'native';
    if (config.endpointBridges?.responses === 'chat-completions') {
      return 'bridge-chat-completions';
    }
    const native =
      config.mode === 'base-url'
        ? config.enabledEndpoints.includes('responses')
        : Boolean(config.endpointUrls.responses);
    return native ? 'native' : 'disabled';
  }

  function editableResponsesMode(key: GatewayProviderKeyManagementRecord): ResponsesMode {
    return responsesModeByKeyId[key.id] ?? responsesModeForConfig(key.endpointConfig);
  }

  function setResponsesMode(key: GatewayProviderKeyManagementRecord, mode: ResponsesMode): void {
    responsesModeByKeyId = { ...responsesModeByKeyId, [key.id]: mode };
    markDirty(key);
  }

  function endpointConfigWithResponsesMode(input: {
    config: GatewayProviderEndpointConfig;
    responsesMode: ResponsesMode;
    chatCompletionsUrl?: string;
    responsesUrl?: string;
  }): GatewayProviderEndpointConfig {
    const endpointBridges = { ...(input.config.endpointBridges ?? {}) };
    delete endpointBridges.responses;
    if (input.responsesMode === 'bridge-chat-completions') {
      endpointBridges.responses = 'chat-completions';
    }

    if (input.config.mode === 'base-url') {
      const { endpointBridges: _currentBridges, ...config } = input.config;
      const enabledEndpoints: GatewayProviderEndpoint[] = input.config.enabledEndpoints.filter(
        (endpoint) => endpoint !== 'responses',
      );
      if (input.responsesMode === 'native') enabledEndpoints.push('responses');
      return {
        ...config,
        enabledEndpoints,
        ...(Object.keys(endpointBridges).length > 0 ? { endpointBridges } : {}),
      };
    }

    const { endpointBridges: _currentBridges, ...config } = input.config;
    const endpointUrls = {
      ...input.config.endpointUrls,
      ...(input.chatCompletionsUrl
        ? { 'chat-completions': input.chatCompletionsUrl }
        : {}),
    };
    delete endpointUrls.responses;
    if (input.responsesMode === 'native') {
      const responsesUrl = input.responsesUrl?.trim();
      if (!responsesUrl) throw new Error('Responses URL is required for native mode');
      endpointUrls.responses = responsesUrl;
    }
    return {
      ...config,
      endpointUrls,
      ...(Object.keys(endpointBridges).length > 0 ? { endpointBridges } : {}),
    };
  }

  function editableCustomEndpointConfig(
    key: GatewayProviderKeyManagementRecord,
    endpointUrl: string,
    responsesMode: ResponsesMode,
    responsesUrl: string,
  ): GatewayProviderEndpointConfig {
    const config = key.endpointConfig;
    if (!config) throw new Error('Custom provider endpoint configuration is missing');
    if (key.driverId === 'systemone') {
      return config.mode === 'exact-url'
        ? {
            ...config,
            endpointUrls: { ...config.endpointUrls, decisions: endpointUrl },
          }
        : { ...config, baseUrl: endpointUrl };
    }
    return endpointConfigWithResponsesMode({
      config:
        config.mode === 'exact-url'
          ? {
              ...config,
              endpointUrls: {
                ...config.endpointUrls,
                'chat-completions': endpointUrl,
              },
            }
          : { ...config, baseUrl: endpointUrl },
      responsesMode,
      responsesUrl,
    });
  }

  function createCustomEndpointConfig(
    endpointUrl: string,
    responsesMode: ResponsesMode,
    responsesUrl: string,
  ): GatewayProviderEndpointConfig {
    if (createsSystemOneProvider) {
      return customEndpointMode === 'exact-url'
        ? {
            mode: 'exact-url',
            endpointUrls: { decisions: endpointUrl },
          }
        : {
            mode: 'base-url',
            baseUrl: endpointUrl,
            enabledEndpoints: ['decisions'],
          };
    }
    const config: GatewayProviderEndpointConfig =
      customEndpointMode === 'exact-url'
        ? {
            mode: 'exact-url',
            endpointUrls: { 'chat-completions': endpointUrl },
          }
        : {
            mode: 'base-url',
            baseUrl: endpointUrl,
            enabledEndpoints: ['chat-completions'],
          };
    return endpointConfigWithResponsesMode({ config, responsesMode, responsesUrl });
  }

  function keyModelSummary(key: GatewayProviderKeyManagementRecord): string {
    const activeCount = key.modelBindings.filter(
      (binding: GatewayProviderKeyModelBindingRecord) => binding.enabled,
    ).length;
    if (key.modelBindings.length === 0) return 'All models';
    if (activeCount === key.modelBindings.length) {
      return `Mapped · ${activeCount} ${activeCount === 1 ? 'model' : 'models'}`;
    }
    return `Mapped · ${activeCount}/${key.modelBindings.length} enabled`;
  }

  function filterMode(key: GatewayProviderKeyManagementRecord): 'all' | 'specific' {
    return inlineFilterModeByKeyId[key.id] ?? (key.modelBindings.some((binding) => binding.enabled) ? 'specific' : 'all');
  }

  function savedFilterCountText(key: GatewayProviderKeyManagementRecord): string {
    return `${key.modelBindings.length} saved ${key.modelBindings.length === 1 ? 'mapping' : 'mappings'}.`;
  }

  function editingCapabilityId(key: GatewayProviderKeyManagementRecord): string | 'new' | null {
    return editingCapabilityByKeyId[key.id] ?? null;
  }

  function editingCapability(
    key: GatewayProviderKeyManagementRecord,
  ): GatewayProviderKeyModelBindingRecord | null {
    const capabilityId = editingCapabilityId(key);
    if (!capabilityId || capabilityId === 'new') return null;
    return key.modelBindings.find((binding) => binding.id === capabilityId) ?? null;
  }

  function createCapabilityDraft(binding: GatewayProviderKeyModelBindingRecord | null): CapabilityDraft {
    return {
      gatewayModelId: binding?.gatewayModelId ?? '',
      upstreamSameAsGateway: !binding?.upstreamModelId,
      upstreamModelId: binding?.upstreamModelId ?? '',
      endpointTypes: binding?.endpointTypes.length ? [...binding.endpointTypes] : [],
      features: binding?.features.length ? [...binding.features] : [],
      contextWindow: binding?.contextWindow != null ? String(binding.contextWindow) : '',
      maxOutputTokens: binding?.maxOutputTokens != null ? String(binding.maxOutputTokens) : '',
    };
  }

  function capabilityDraft(key: GatewayProviderKeyManagementRecord): CapabilityDraft {
    return capabilityDraftByKeyId[key.id] ?? createCapabilityDraft(editingCapability(key));
  }

  function setCapabilityDraft(key: GatewayProviderKeyManagementRecord, patch: Partial<CapabilityDraft>): void {
    const draft = capabilityDraft(key);
    capabilityDraftByKeyId = { ...capabilityDraftByKeyId, [key.id]: { ...draft, ...patch } };
  }

  function setFilterMode(key: GatewayProviderKeyManagementRecord, mode: 'all' | 'specific'): void {
    if (filterMode(key) === mode) return;
    inlineFilterModeByKeyId = { ...inlineFilterModeByKeyId, [key.id]: mode };
    if (mode === 'all') {
      closeInlineCapability(key);
    }
    if (key.modelBindings.length > 0) markDirty(key);
  }

  function savedFilterMode(key: GatewayProviderKeyManagementRecord): 'all' | 'specific' {
    return key.modelBindings.some((binding) => binding.enabled) ? 'specific' : 'all';
  }

  function isDirty(key: GatewayProviderKeyManagementRecord): boolean {
    if (dirtyByKeyId[key.id]) return true;
    if (key.modelBindings.length === 0) return false;
    return filterMode(key) !== savedFilterMode(key);
  }

  function markDirty(key: GatewayProviderKeyManagementRecord): void {
    if (dirtyByKeyId[key.id]) return;
    dirtyByKeyId = { ...dirtyByKeyId, [key.id]: true };
  }

  function editorNonce(key: GatewayProviderKeyManagementRecord): number {
    return editorNonceByKeyId[key.id] ?? 0;
  }

  function discardKeyEdits(key: GatewayProviderKeyManagementRecord): void {
    const { [key.id]: _dirty, ...restDirty } = dirtyByKeyId;
    dirtyByKeyId = restDirty;
    const { [key.id]: _mode, ...restMode } = inlineFilterModeByKeyId;
    inlineFilterModeByKeyId = restMode;
    const { [key.id]: _responsesMode, ...restResponsesModes } = responsesModeByKeyId;
    responsesModeByKeyId = restResponsesModes;
    const { [key.id]: _replacingSecret, ...restReplacingSecrets } = replacingSecretByKeyId;
    replacingSecretByKeyId = restReplacingSecrets;
    closeInlineCapability(key);
    editorNonceByKeyId = { ...editorNonceByKeyId, [key.id]: editorNonce(key) + 1 };
  }

  function clearKeyDirty(key: GatewayProviderKeyManagementRecord): void {
    const { [key.id]: _dirty, ...rest } = dirtyByKeyId;
    dirtyByKeyId = rest;
  }

  function openInlineCapability(
    key: GatewayProviderKeyManagementRecord,
    capability: GatewayProviderKeyModelBindingRecord | null = null,
  ): void {
    inlineFilterModeByKeyId = { ...inlineFilterModeByKeyId, [key.id]: 'specific' };
    editingCapabilityByKeyId = { ...editingCapabilityByKeyId, [key.id]: capability?.id ?? 'new' };
    capabilityDraftByKeyId = {
      ...capabilityDraftByKeyId,
      [key.id]: createCapabilityDraft(capability),
    };
  }

  function closeInlineCapability(key: GatewayProviderKeyManagementRecord): void {
    editingCapabilityByKeyId = { ...editingCapabilityByKeyId, [key.id]: null };
    const { [key.id]: _old, ...restDrafts } = capabilityDraftByKeyId;
    capabilityDraftByKeyId = restDrafts;
  }

  function keyMatchesQuery(key: GatewayProviderKeyManagementRecord): boolean {
    const text = query.trim().toLowerCase();
    if (!text) return true;
    return `${key.displayName} ${key.provider} ${key.baseUrl ?? ''}`
      .toLowerCase()
      .includes(text);
  }

  function resolveOrderedKeys(
    sourceKeys: GatewayProviderKeyManagementRecord[],
    orderedIds: string[] | null,
  ): GatewayProviderKeyManagementRecord[] {
    if (!orderedIds) return sourceKeys;

    const keyById = new Map(sourceKeys.map((key: GatewayProviderKeyManagementRecord) => [key.id, key]));
    const seen = new Set<string>();
    const orderedKeys: GatewayProviderKeyManagementRecord[] = [];

    for (const keyId of orderedIds) {
      const key = keyById.get(keyId);
      if (!key || seen.has(keyId)) continue;
      orderedKeys.push(key);
      seen.add(keyId);
    }

    for (const key of sourceKeys) {
      if (seen.has(key.id)) continue;
      orderedKeys.push(key);
    }

    return orderedKeys;
  }

  function jsonText(value: Record<string, unknown> | Record<string, string> | null | undefined): string {
    if (!value || Object.keys(value).length === 0) return '';
    return JSON.stringify(value, null, 2);
  }

  function endpointLabel(endpoint: GatewayProviderEndpoint): string {
    const labels: Partial<Record<GatewayProviderEndpoint, string>> = {
      'chat-completions': 'Chat',
      responses: 'Responses',
      decisions: 'Decisions',
      embeddings: 'Embeddings',
      rerank: 'Rerank',
      ocr: 'OCR',
      'audio-speech': 'TTS',
      'audio-transcriptions': 'ASR',
      'image-generations': 'Images',
      'image-edits': 'Image edits',
      'image-variations': 'Variations',
      videos: 'Videos',
      'video-extensions': 'Video extend',
      'video-edits': 'Video edits',
    };
    return labels[endpoint] ?? endpoint;
  }

  function openCreateKeyDialog(): void {
    customEndpointMode = createsSystemOneProvider ? 'base-url' : 'exact-url';
    customDisplayName = '';
    customProviderId = '';
    customProviderIdEdited = false;
    customBaseUrl = '';
    customChatCompletionsUrl = '';
    customDecisionsUrl = '';
    customResponsesUrl = '';
    customAuthKind = 'bearer';
    customResponsesMode = 'disabled';
    customTestResult = null;
    healthResult = null;
    checkingHealth = false;
    createKeyOpen = true;
  }

  function providerIdFromName(name: string): string {
    const slug = name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .replace(/^[^a-z]+/, '')
      .slice(0, 63);
    return slug.length >= 2 ? slug : '';
  }

  function handleCustomNameInput(value: string): void {
    customDisplayName = value;
    customTestResult = null;
    if (!customProviderIdEdited) customProviderId = providerIdFromName(value);
  }

  function handleCustomProviderIdInput(value: string): void {
    customProviderIdEdited = true;
    customProviderId = value;
    customTestResult = null;
  }

  function customEndpointUrl(): string {
    if (customEndpointMode === 'base-url') return customBaseUrl;
    return createsSystemOneProvider ? customDecisionsUrl : customChatCompletionsUrl;
  }

  async function refreshAfterMutation(message?: string): Promise<void> {
    await invalidateAll();
    await onChanged?.();
    if (message) toast.success(message);
  }

  function formDataValue(form: HTMLFormElement, name: string): string {
    return new FormData(form).get(name)?.toString() ?? '';
  }

  function jsonObjectValue(form: HTMLFormElement, name: string): Record<string, unknown> {
    const text = formDataValue(form, name).trim();
    if (!text) return {};
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${name} must be a JSON object`);
    }
    return parsed as Record<string, unknown>;
  }

  async function handleCreateKeySubmit(event: SubmitEvent & { currentTarget: HTMLFormElement }): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget;
    const provider = createsCustomProvider
      ? formDataValue(form, 'providerId').trim().toLowerCase()
      : providerOption.value;
    const displayName =
      formDataValue(form, 'displayName').trim() ||
      (createsCustomProvider ? provider : displayNamePlaceholder);
    const endpointUrl = customEndpointUrl();
    try {
      await createGatewayProviderKey(apiClient, {
        provider,
        ...(createsCustomProvider
          ? {
              driverId: customDriverId,
              providerKind: 'custom',
              endpointConfig: createCustomEndpointConfig(
                endpointUrl,
                customResponsesMode,
                customResponsesUrl,
              ),
              authScheme:
                customAuthKind === 'header'
                  ? {
                      kind: 'header',
                      name: formDataValue(form, 'authHeaderName') || 'x-api-key',
                    }
                  : { kind: customAuthKind },
            }
          : {}),
        displayName,
        ...(formDataValue(form, 'apiKey') ? { apiKey: formDataValue(form, 'apiKey') } : {}),
        ...(!createsCustomProvider
          ? { baseUrl: formDataValue(form, 'baseUrl') || undefined }
          : {}),
        enabled: true,
        priority: scopedKeys.length,
      });
      createKeyOpen = false;
      await refreshAfterMutation('Provider key created');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not create provider key');
    }
  }

  async function handleTestCustomProvider(
    event: MouseEvent,
  ): Promise<void> {
    const form = (event.currentTarget as HTMLButtonElement | null)?.form;
    if (!form || !form.reportValidity()) return;
    testingCustomProvider = true;
    customTestResult = null;
    const provider = formDataValue(form, 'providerId').trim().toLowerCase();
    const displayName = formDataValue(form, 'displayName').trim() || provider;
    const endpointUrl = customEndpointUrl();
    const testModel = formDataValue(form, 'testModel').trim();
    if (!testModel) {
      testingCustomProvider = false;
      customTestResult = { ok: false, message: 'Enter a model id to test this endpoint.' };
      return;
    }
    try {
      const result = await testGatewayProviderConnection(apiClient, {
        provider,
        driverId: customDriverId,
        providerKind: 'custom',
        displayName,
        endpointConfig: createCustomEndpointConfig(
          endpointUrl,
          customResponsesMode,
          customResponsesUrl,
        ),
        authScheme:
          customAuthKind === 'header'
            ? {
                kind: 'header',
                name: formDataValue(form, 'authHeaderName') || 'x-api-key',
              }
            : { kind: customAuthKind },
        ...(formDataValue(form, 'apiKey') ? { apiKey: formDataValue(form, 'apiKey') } : {}),
        model: testModel,
      });
      const endpoint = result.endpoint
        ? `${result.endpoint.origin}${result.endpoint.pathname}`
        : 'endpoint';
      if (result.ok) {
        customTestResult = {
          ok: true,
          message: `Reached ${endpoint} in ${result.durationMs} ms.`,
        };
      } else if (result.errorCategory === 'model_not_found') {
        customTestResult = {
          ok: false,
          message: `Reached ${endpoint}, but model "${testModel}" is not available upstream.`,
        };
      } else {
        customTestResult = {
          ok: false,
          message: `${endpoint} returned ${result.status || 'a network error'}${result.error ? `: ${result.error}` : ''}`,
        };
      }
    } catch (error) {
      customTestResult = {
        ok: false,
        message: error instanceof Error ? error.message : 'Connection test failed',
      };
    } finally {
      testingCustomProvider = false;
    }
  }

  async function handleCheckHealth(event: MouseEvent): Promise<void> {
    const form = (event.currentTarget as HTMLButtonElement | null)?.form;
    if (!form) return;
    const baseUrl = createsCustomProvider
      ? resolveCustomHealthProbeBaseUrl(customEndpointMode, customEndpointUrl())
      : resolveHealthProbeBaseUrl(formDataValue(form, 'baseUrl'), baseUrlPlaceholder);
    if (!baseUrl) {
      healthResult = {
        ok: false,
        message: createsCustomProvider
          ? 'Enter the decision server URL.'
          : 'Enter the decision server base URL.',
      };
      return;
    }
    checkingHealth = true;
    healthResult = null;
    try {
      const result = await probeGatewayProviderHealth(apiClient, {
        provider: providerOption.value,
        baseUrl,
      });
      if (result.ok && result.health) {
        const parts = [result.health.model ? result.health.model : null];
        if (result.health.modalities?.length) parts.push(result.health.modalities.join(' + '));
        const detail = parts.filter(Boolean).join(' · ');
        healthResult = {
          ok: true,
          message: `Healthy in ${result.durationMs} ms${detail ? ` — ${detail}` : ''}.`,
        };
      } else if (result.ok) {
        healthResult = { ok: true, message: `Healthy in ${result.durationMs} ms.` };
      } else {
        healthResult = {
          ok: false,
          message: result.error || `Health endpoint returned ${result.status}.`,
        };
      }
    } catch (error) {
      healthResult = {
        ok: false,
        message: error instanceof Error ? error.message : 'Health check failed.',
      };
    } finally {
      checkingHealth = false;
    }
  }

  async function handleUpdateKeySubmit(event: SubmitEvent & { currentTarget: HTMLFormElement }): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget;
    const keyId = formDataValue(form, 'keyId');
    const apiKey = formDataValue(form, 'apiKey');
    const key = keys.find((entry: GatewayProviderKeyManagementRecord) => entry.id === keyId);
    if (!key) return;
    try {
      const timeoutText = formDataValue(form, 'timeoutMs');
      const endpointUrl = formDataValue(form, 'endpointUrl');
      const responsesMode = editableResponsesMode(key);
      const responsesEndpointUrl = formDataValue(form, 'responsesEndpointUrl');
      await updateGatewayProviderKey(apiClient, keyId, {
        displayName: formDataValue(form, 'displayName'),
        ...(apiKey ? { apiKey } : {}),
        ...(key.providerKind === 'custom' && key.endpointConfig
          ? {
              endpointConfig: editableCustomEndpointConfig(
                key,
                endpointUrl,
                responsesMode,
                responsesEndpointUrl,
              ),
            }
          : { baseUrl: formDataValue(form, 'baseUrl') || null }),
        priority: Number(formDataValue(form, 'priority')),
        enabled: formDataValue(form, 'enabled') === 'true',
        timeoutMs: timeoutText ? Number(timeoutText) : null,
        headerOverrides: jsonObjectValue(form, 'headerOverrides') as Record<string, string>,
      });
      const specificModelsOnly = formDataValue(form, 'filterMode') === 'specific';
      const staleBindings = key.modelBindings.filter(
        (binding: GatewayProviderKeyModelBindingRecord) =>
          binding.enabled !== specificModelsOnly,
      );
      await Promise.all(
        staleBindings.map((binding: GatewayProviderKeyModelBindingRecord) =>
          upsertGatewayProviderKeyModelBinding(apiClient, keyId, {
            bindingId: binding.id,
            gatewayModelId: binding.gatewayModelId,
            upstreamModelId: binding.upstreamModelId,
            endpointTypes: binding.endpointTypes,
            features: binding.features,
            enabled: specificModelsOnly,
            contextWindow: binding.contextWindow,
            maxOutputTokens: binding.maxOutputTokens,
          }),
        ),
      );
      clearKeyDirty(key);
      setReplacingSecret(key, false);
      await refreshAfterMutation('Provider key saved');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save provider key');
    }
  }

  async function handleSetKeyEnabled(key: GatewayProviderKeyManagementRecord): Promise<void> {
    try {
      await updateGatewayProviderKeyEnabled(apiClient, key.id, { enabled: !key.enabled });
      await refreshAfterMutation();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update key status');
    }
  }

  async function handleDeleteKey(): Promise<void> {
    if (!deleteKey) return;
    deleteSubmitting = true;
    try {
      await deleteGatewayProviderKey(apiClient, deleteKey.id);
      deleteKeyId = null;
      await refreshAfterMutation('Provider key removed');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not remove provider key');
    } finally {
      deleteSubmitting = false;
    }
  }

  async function handleReorderKeys(): Promise<void> {
    if (!orderedKeyIdsValue) return;
    const orderedKeyIds = orderedKeyIdsValue.split(',').filter(Boolean);
    if (orderedKeyIds.length === 0) return;
    try {
      await reorderGatewayProviderKeys(apiClient, { orderedKeyIds });
      await refreshAfterMutation();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not reorder keys');
      optimisticKeyOrderIds = null;
    }
  }

  async function handleDeleteCapability(key: GatewayProviderKeyManagementRecord, bindingId: string): Promise<void> {
    try {
      await deleteGatewayProviderKeyModelBinding(apiClient, key.id, bindingId);
      await refreshAfterMutation('Model mapping removed');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not remove model mapping');
    }
  }

  async function handleUpsertCapabilitySubmit(event: SubmitEvent & { currentTarget: HTMLFormElement }): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget;
    const keyId = formDataValue(form, 'keyId');
    const bindingId = formDataValue(form, 'bindingId') || undefined;
    const key = scopedKeys.find((item: GatewayProviderKeyManagementRecord) => item.id === keyId) ?? null;
    const draft = key ? capabilityDraft(key) : null;
    if (!key || !draft) {
      toast.error('Could not save model mapping');
      return;
    }
    const gatewayModelId = draft.gatewayModelId.trim();
    if (!gatewayModelId) {
      toast.error('Model is required');
      return;
    }
    await upsertGatewayProviderKeyModelBinding(apiClient, keyId, {
      bindingId,
      gatewayModelId,
      upstreamModelId: draft.upstreamSameAsGateway ? undefined : draft.upstreamModelId.trim() || undefined,
      endpointTypes: decisionCapability
        ? ['decisions']
        : draft.endpointTypes.length > 0
          ? draft.endpointTypes
          : undefined,
      features: decisionCapability
        ? undefined
        : draft.features.length > 0
          ? draft.features
          : undefined,
      contextWindow: decisionCapability
        ? null
        : draft.contextWindow
          ? Number(draft.contextWindow)
          : null,
      maxOutputTokens: decisionCapability
        ? null
        : draft.maxOutputTokens
          ? Number(draft.maxOutputTokens)
          : null,
      enabled: formDataValue(form, 'enabled') !== 'false',
    });
    closeInlineCapabilityForKeyId(keyId);
    await refreshAfterMutation('Model mapping saved');
  }

  function closeInlineCapabilityForKeyId(keyId: string): void {
    editingCapabilityByKeyId = { ...editingCapabilityByKeyId, [keyId]: null };
    const { [keyId]: _old, ...restDrafts } = capabilityDraftByKeyId;
    capabilityDraftByKeyId = restDrafts;
  }

  function stopKeyDragHandleClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
  }

  function keyOrderFromDndItems(items: ProviderKeyDndRecord[]): string[] {
    const keyIds = new Set(orderedScopedKeys.map((key: GatewayProviderKeyManagementRecord) => key.id));
    const seen = new Set<string>();
    const orderedIds: string[] = [];

    for (const item of items) {
      if (item[SHADOW_ITEM_MARKER_PROPERTY_NAME] || !keyIds.has(item.id) || seen.has(item.id)) {
        continue;
      }
      orderedIds.push(item.id);
      seen.add(item.id);
    }

    for (const key of orderedScopedKeys) {
      if (seen.has(key.id)) continue;
      orderedIds.push(key.id);
    }

    return orderedIds;
  }

  function handleKeyDndConsider(event: CustomEvent<DndEvent<ProviderKeyDndRecord>>): void {
    if (!canDragReorderKeys) return;
    dndKeys = event.detail.items;
    isKeyDndActive = true;
  }

  function handleKeyDndFinalize(event: CustomEvent<DndEvent<ProviderKeyDndRecord>>): void {
    if (!canDragReorderKeys) {
      isKeyDndActive = false;
      return;
    }

    const currentOrder = orderedScopedKeys.map((key: GatewayProviderKeyManagementRecord) => key.id);
    const nextOrder = keyOrderFromDndItems(event.detail.items);
    optimisticKeyOrderIds = nextOrder;
    dndKeys = orderedScopedKeys;
    isKeyDndActive = false;

    if (nextOrder.join(',') === currentOrder.join(',')) return;
    orderedKeyIdsValue = nextOrder.join(',');
    queueMicrotask(() => handleReorderKeys());
  }

  function handleDeleteOpenChange(open: boolean): void {
    if (!open && !deleteSubmitting) deleteKeyId = null;
  }
</script>

<section id="keys" class="space-y-3">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="flex min-w-0 items-baseline gap-2">
      <h2 class="text-title font-medium">
        {decisionCapability ? 'Decision keys' : 'Provider keys'}
      </h2>
      <span class="text-caption tabular-nums text-muted-foreground">{keysCountLabel}</span>
    </div>
    {#if canCreateKey}
      <Button
        type="button"
        class="h-8 gap-1.5 rounded-full px-4 text-label font-medium shadow-none"
        onclick={openCreateKeyDialog}
      >
        <Plus class="size-4" />
        {createsCustomProvider ? 'Add provider' : 'Add key'}
      </Button>
    {/if}
  </div>

  {#if scopedKeys.length > 0}
    <div class="max-w-md">
      <SearchInput bind:value={query} placeholder="Search keys" size="sm" />
    </div>
  {/if}
  {#if searchText && scopedKeys.length > 1}
    <p class="text-caption text-muted-foreground">Clear search to reorder keys.</p>
  {/if}

  {#if createKeyOpen}
    <section class="overflow-hidden rounded-2xl border border-border/60 bg-card">
      <header class="flex items-center justify-between gap-3 border-b border-border/40 px-4 py-3">
        <p class="min-w-0 truncate text-body font-medium">
          {createsCustomProvider ? 'New custom provider' : `New ${providerOption.label} key`}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          class="size-6 shrink-0 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
          aria-label="Discard"
          onclick={() => (createKeyOpen = false)}
        >
          <X class="size-3.5" />
        </Button>
      </header>
      <form method="POST" onsubmit={handleCreateKeySubmit} class="divide-y">
        <input type="hidden" name="enabled" value="true" />
        <input type="hidden" name="priority" value={scopedKeys.length} />
        <input type="hidden" name="provider" value={providerOption.value} />

        {#if createsCustomProvider}
          <div class="space-y-3 px-4 py-3.5" role="group" aria-labelledby="provider-create-identity">
            <p
              id="provider-create-identity"
              class="text-caption font-semibold text-muted-foreground"
            >
              Identity
            </p>
            <div class="grid gap-3 sm:grid-cols-2">
              <div class="space-y-1.5">
                <label class="block text-label font-medium" for="provider-key-create-id">
                  ID
                </label>
                <Input
                  id="provider-key-create-id"
                  name="providerId"
                  value={customProviderId}
                  required
                  pattern={'[a-z][a-z0-9-]{1,62}'}
                  class="h-8 font-mono text-label"
                  placeholder="custom-provider"
                  oninput={(event) => handleCustomProviderIdInput(event.currentTarget.value)}
                />
                <p class="text-caption text-muted-foreground">
                  Model ids become <span class="font-mono">{customProviderIdPreview}</span>. Permanent.
                </p>
              </div>
              <div class="space-y-1.5">
                <label class="block text-label font-medium" for="provider-key-create-name">
                  Name <span class="font-normal text-muted-foreground">· optional</span>
                </label>
                <Input
                  id="provider-key-create-name"
                  name="displayName"
                  value={customDisplayName}
                  class="h-8 text-label"
                  placeholder={displayNamePlaceholder}
                  oninput={(event) => handleCustomNameInput(event.currentTarget.value)}
                />
              </div>
            </div>
          </div>

          <div class="space-y-3 px-4 py-3.5" role="group" aria-labelledby="provider-create-endpoint">
            <div class="flex items-center justify-between gap-3">
              <p
                id="provider-create-endpoint"
                class="text-caption font-semibold text-muted-foreground"
              >
                Endpoint
              </p>
              <Segmented
                bind:value={customEndpointMode}
                options={customEndpointModeOptions}
                ariaLabel="Endpoint URL style"
                onValueChange={() => {
                  customTestResult = null;
                  healthResult = null;
                }}
              />
            </div>
            {#if customEndpointMode === 'base-url'}
              <div class="space-y-1.5">
                <label class="block text-label font-medium" for="provider-key-create-base-url">
                  Base URL
                </label>
                <Input
                  id="provider-key-create-base-url"
                  name="endpointUrl"
                  bind:value={customBaseUrl}
                  required
                  class="h-8 font-mono text-label"
                  placeholder={createsSystemOneProvider
                    ? 'https://api.example.com'
                    : 'https://api.example.com/v1'}
                  oninput={() => {
                    customTestResult = null;
                    healthResult = null;
                  }}
                />
                <p class="text-caption text-muted-foreground">
                  {#if createsSystemOneProvider}
                    Decision requests go to
                    <span class="font-mono">{baseUrlSystemOnePreview}</span>
                  {:else}
                    Chat requests go to <span class="font-mono">{baseUrlChatPreview}</span>
                  {/if}
                </p>
              </div>
            {:else}
              <div class="space-y-1.5">
                <label class="block text-label font-medium" for="provider-key-create-chat-completions-url">
                  {createsSystemOneProvider ? 'SystemOne URL' : 'Chat completions URL'}
                </label>
                <Input
                  id="provider-key-create-chat-completions-url"
                  name="endpointUrl"
                  value={createsSystemOneProvider ? customDecisionsUrl : customChatCompletionsUrl}
                  required
                  class="h-8 font-mono text-label"
                  placeholder={createsSystemOneProvider
                    ? 'https://api.example.com/v1/systemone'
                    : 'https://api.example.com/v1/chat/completions'}
                  oninput={(event) => {
                    if (createsSystemOneProvider) customDecisionsUrl = event.currentTarget.value;
                    else customChatCompletionsUrl = event.currentTarget.value;
                    customTestResult = null;
                    healthResult = null;
                  }}
                />
                <p class="text-caption text-muted-foreground">Called exactly as written.</p>
              </div>
            {/if}
            {#if healthProbeSupported}
              <div class="flex flex-wrap items-center gap-2 pt-0.5">
                <Button
                  type="button"
                  variant="outline"
                  class="h-7 rounded-full px-3 text-caption font-medium shadow-none"
                  onclick={handleCheckHealth}
                  disabled={checkingHealth}
                  aria-busy={checkingHealth}
                >
                  Check health
                </Button>
                {#if healthResult}
                  <span
                    class="min-w-0 text-caption {healthResult.ok
                      ? 'text-success'
                      : 'text-destructive'}"
                  >
                    {healthResult.message}
                  </span>
                {/if}
              </div>
            {/if}
            {#if !createsSystemOneProvider}
              <div class="grid gap-3 sm:grid-cols-2">
                <div class="space-y-1.5">
                  <label class="block text-label font-medium" for="provider-key-create-responses-mode">
                    Responses API
                  </label>
                  <Select.Root
                    type="single"
                    value={customResponsesMode}
                    onValueChange={(value: string) => {
                      customResponsesMode = value as ResponsesMode;
                      customTestResult = null;
                    }}
                  >
                    <Select.Trigger
                      id="provider-key-create-responses-mode"
                      class="!h-8 w-full justify-between text-label shadow-none"
                    >
                      {responsesModeOptions.find((option) => option.value === customResponsesMode)?.label}
                    </Select.Trigger>
                    <Select.Content class="rounded-md border-border">
                      {#each responsesModeOptions as option}
                        <Select.Item value={option.value} class="text-label">{option.label}</Select.Item>
                      {/each}
                    </Select.Content>
                  </Select.Root>
                  <p class="text-caption text-muted-foreground">{customResponsesModeHint}</p>
                </div>
                {#if customEndpointMode === 'exact-url' && customResponsesMode === 'native'}
                  <div class="space-y-1.5">
                    <label class="block text-label font-medium" for="provider-key-create-responses-endpoint">
                      Responses URL
                    </label>
                    <Input
                      id="provider-key-create-responses-endpoint"
                      name="responsesEndpointUrl"
                      bind:value={customResponsesUrl}
                      required
                      class="h-8 font-mono text-label"
                      placeholder="https://api.example.com/v1/responses"
                      oninput={() => (customTestResult = null)}
                    />
                  </div>
                {/if}
              </div>
            {/if}
          </div>

          <div class="space-y-3 px-4 py-3.5" role="group" aria-labelledby="provider-create-auth-group">
            <p
              id="provider-create-auth-group"
              class="text-caption font-semibold text-muted-foreground"
            >
              Authentication
            </p>
            <div class="grid gap-3 sm:grid-cols-2">
              <div class="space-y-1.5">
                <label class="block text-label font-medium" for="provider-key-create-auth">Method</label>
                <Select.Root
                  type="single"
                  value={customAuthKind}
                  onValueChange={(value: string) => {
                    customAuthKind = value as CustomAuthKind;
                    customTestResult = null;
                  }}
                >
                  <Select.Trigger id="provider-key-create-auth" class="!h-8 w-full justify-between text-label shadow-none">
                    {customAuthOptions.find((option) => option.value === customAuthKind)?.label}
                  </Select.Trigger>
                  <Select.Content class="rounded-md border-border">
                    {#each customAuthOptions as option}
                      <Select.Item value={option.value} class="text-label">{option.label}</Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
                <p class="text-caption text-muted-foreground">{customAuthHint}</p>
              </div>
              {#if customAuthKind === 'header'}
                <div class="space-y-1.5">
                  <label class="block text-label font-medium" for="provider-key-create-auth-header">
                    Header name
                  </label>
                  <Input
                    id="provider-key-create-auth-header"
                    name="authHeaderName"
                    required
                    class="h-8 font-mono text-label"
                    placeholder="x-api-key"
                    oninput={() => (customTestResult = null)}
                  />
                </div>
              {/if}
              {#if customAuthKind !== 'none'}
                <div class="space-y-1.5">
                  <label class="block text-label font-medium" for="provider-key-create-secret">API key</label>
                  <Input
                    id="provider-key-create-secret"
                    name="apiKey"
                    type="password"
                    required
                    class="h-8 font-mono text-label"
                    placeholder="sk-..."
                    oninput={() => (customTestResult = null)}
                  />
                  <p class="text-caption text-muted-foreground">Encrypted at rest.</p>
                </div>
              {/if}
            </div>
          </div>

          <div class="space-y-3 px-4 py-3.5" role="group" aria-labelledby="provider-create-verify">
            <p
              id="provider-create-verify"
              class="text-caption font-semibold text-muted-foreground"
            >
              Verify
            </p>
            <div class="space-y-1.5">
              <label class="block text-label font-medium" for="provider-key-create-test-model">
                Test model <span class="font-normal text-muted-foreground">· optional</span>
              </label>
              <div class="flex gap-2">
                <Input
                  id="provider-key-create-test-model"
                  name="testModel"
                  class="h-8 min-w-0 flex-1 font-mono text-label"
                  placeholder="your-model"
                  oninput={() => (customTestResult = null)}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={testingCustomProvider}
                  class="h-8 shrink-0 rounded-md text-label font-medium shadow-none"
                  onclick={handleTestCustomProvider}
                >
                  {testingCustomProvider ? 'Testing...' : 'Test connection'}
                </Button>
              </div>
              <p class="text-caption text-muted-foreground">Sends one request. Nothing is saved.</p>
            </div>
            {#if customTestResult}
              <p
                class={cn(
                  'flex items-start gap-1.5 rounded-md border px-2.5 py-2 text-caption',
                  customTestResult.ok
                    ? 'border-success/30 bg-success-muted text-success-muted-foreground'
                    : 'border-destructive/20 bg-destructive/10 text-destructive',
                )}
                role="status"
              >
                {#if customTestResult.ok}
                  <CircleCheckBig class="mt-px size-3.5 shrink-0" />
                {:else}
                  <TriangleAlert class="mt-px size-3.5 shrink-0" />
                {/if}
                <span class="min-w-0 break-words">{customTestResult.message}</span>
              </p>
            {/if}
          </div>
        {:else}
          <div class="space-y-3 px-4 py-3.5">
            <div class="grid gap-3 sm:grid-cols-2">
              <div class="space-y-1.5">
                <label class="block text-label font-medium" for="provider-key-create-secret">API key</label>
                <Input
                  id="provider-key-create-secret"
                  name="apiKey"
                  type="password"
                  required
                  class="h-8 font-mono text-label"
                  placeholder="sk-..."
                />
                <p class="text-caption text-muted-foreground">Encrypted at rest.</p>
              </div>
              <div class="space-y-1.5">
                <label class="block text-label font-medium" for="provider-key-create-name">
                  Name <span class="font-normal text-muted-foreground">· optional</span>
                </label>
                <Input
                  id="provider-key-create-name"
                  name="displayName"
                  class="h-8 text-label"
                  placeholder={displayNamePlaceholder}
                />
              </div>
            </div>
            <div class="space-y-1.5">
              <label class="block text-label font-medium" for="provider-key-create-endpoint">
                Endpoint override <span class="font-normal text-muted-foreground">· optional</span>
              </label>
              <Input
                id="provider-key-create-endpoint"
                name="baseUrl"
                class="h-8 font-mono text-label"
                placeholder={baseUrlPlaceholder}
                oninput={() => (healthResult = null)}
              />
              <p class="text-caption text-muted-foreground">
                Empty uses the default {providerOption.label} endpoint.
              </p>
              {#if healthProbeSupported}
                <div class="flex flex-wrap items-center gap-2 pt-0.5">
                  <Button
                    type="button"
                    variant="outline"
                    class="h-7 rounded-full px-3 text-caption font-medium shadow-none"
                    onclick={handleCheckHealth}
                    disabled={checkingHealth}
                    aria-busy={checkingHealth}
                  >
                    Check health
                  </Button>
                  {#if healthResult}
                    <span
                      class="min-w-0 text-caption {healthResult.ok
                        ? 'text-success'
                        : 'text-destructive'}"
                    >
                      {healthResult.message}
                    </span>
                  {/if}
                </div>
              {/if}
            </div>
          </div>
        {/if}

        <div class="flex justify-end gap-2 px-4 py-3">
          <Button type="button" variant="outline" class="h-8 rounded-full text-label font-medium shadow-none" onclick={() => (createKeyOpen = false)}>
            Cancel
          </Button>
          <Button type="submit" class="h-8 px-4 text-label font-medium">
            {createsCustomProvider ? 'Create provider' : 'Create key'}
          </Button>
        </div>
      </form>
    </section>
  {/if}

  {#if scopedKeys.length === 0}
    <div class="py-8 text-center">
      <p class="text-subhead font-medium">No provider keys</p>
      <p class="mt-1 text-label text-muted-foreground">
        {decisionCapability
          ? 'Add a key to route decision requests through this endpoint.'
          : 'Add a key. Routing will use enabled rows in order.'}
      </p>
    </div>
  {:else if visibleKeys.length === 0}
    <div class="py-8 text-center text-subhead text-muted-foreground">
      No keys match "{query}".
    </div>
  {:else}
    <input type="hidden" value={orderedKeyIdsValue} />
    <div
      use:dragHandleZone={{
        items: renderedKeys,
        flipDurationMs: keyDndFlipDurationMs,
        type: keyDndZoneType,
        morphDisabled: true,
        dropFromOthersDisabled: true,
        zoneTabIndex: -1,
        zoneItemTabIndex: -1,
        delayTouchStart: true,
        useCursorForDetection: true,
        dragDisabled: !canDragReorderKeys,
        dropTargetStyle: {},
        dropTargetClasses: [],
      }}
      onconsider={handleKeyDndConsider}
      onfinalize={handleKeyDndFinalize}
      class="space-y-2"
    >
      {#each renderedKeys as key, index (key.id)}
        <div
          data-key-id={key.id}
          data-is-dnd-shadow-item-hint={key[SHADOW_ITEM_MARKER_PROPERTY_NAME] || undefined}
          animate:flip={{ duration: keyDndFlipDurationMs }}
          class={cn(
            'overflow-hidden rounded-2xl border border-border/60 transition-colors hover:bg-card',
            key[SHADOW_ITEM_MARKER_PROPERTY_NAME] && 'p-2',
            !key[SHADOW_ITEM_MARKER_PROPERTY_NAME] && isKeyDndActive && 'shadow-sm'
          )}
        >
          {#if key[SHADOW_ITEM_MARKER_PROPERTY_NAME]}
            <div class="h-[52px] rounded-xl border border-dashed border-border/80 bg-muted/40"></div>
          {:else}
            {@const status = keyStatus(key)}
            <details class="group transition-[background-color,box-shadow,opacity] duration-150">
            <summary class="grid cursor-pointer list-none grid-cols-[64px_minmax(0,1fr)_72px] items-center gap-2 px-3 py-3 sm:grid-cols-[74px_minmax(0,1fr)_96px] [&::-webkit-details-marker]:hidden">
              <span class="flex items-center gap-1.5 text-label text-muted-foreground">
                <button
                  type="button"
                  use:dragHandle
                  disabled={!canDragReorderKeys}
                  aria-label={`Drag ${key.displayName} key`}
                  title={canDragReorderKeys ? 'Drag to reorder' : 'Clear search to reorder'}
                  class={cn(
                    'flex size-7 shrink-0 touch-none items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
                    canDragReorderKeys ? 'cursor-grab active:cursor-grabbing' : 'cursor-default opacity-40'
                  )}
                  onclick={stopKeyDragHandleClick}
                >
                  <GripVertical class="size-4" />
                </button>
                <span class="flex size-5 items-center justify-center rounded bg-muted font-mono text-caption">{index + 1}</span>
              </span>
              <span class="min-w-0">
                <span class="flex min-w-0 flex-wrap items-center gap-2">
                  <span class="truncate text-subhead font-medium">{key.displayName}</span>
                  {#if status}
                    <span class="inline-flex shrink-0 items-center gap-1 text-caption {status === 'Needs key' ? 'text-warning' : 'text-muted-foreground'}">
                      <span class="size-1.5 rounded-full {status === 'Needs key' ? 'bg-warning' : 'bg-muted-foreground/40'}"></span>
                      {status}
                    </span>
                  {/if}
                </span>
                <span class="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
                  <span class={cn('truncate', keyMaskedSecret(key) && 'font-mono')}>{keySecretSummary(key)}</span>
                  <span aria-hidden="true">·</span>
                  <span class="truncate font-mono" title={keyEndpointSummary(key)}>{keyEndpointSummary(key)}</span>
                  <span aria-hidden="true">·</span>
                  <span class="truncate">{keyModelSummary(key)}</span>
                </span>
              </span>
              <span class="flex items-center justify-end gap-1">
                <form method="POST" onsubmit={(event) => { event.preventDefault(); void handleSetKeyEnabled(key); }}>
                  <input type="hidden" name="keyId" value={key.id} />
                  <input type="hidden" name="enabled" value={key.enabled ? 'false' : 'true'} />
                  <Button type="submit" variant="ghost" class="h-7 rounded-full px-2 shadow-none hover:bg-sidebar-accent" title={key.enabled ? 'Disable key' : 'Enable key'} onclick={(event) => event.stopPropagation()}>
                    <Switch checked={key.enabled} size="sm" class="pointer-events-none" />
                  </Button>
                </form>
                <ChevronDown class="size-3.5 text-muted-foreground transition-transform group-open:rotate-180" />
              </span>
            </summary>

          <div class="bg-muted/40 px-3 py-4">
            {#key editorNonce(key)}
            <div class="space-y-4">
              <form method="POST" id="provider-key-update-{key.id}" onsubmit={handleUpdateKeySubmit} class="hidden">
                <input type="hidden" name="keyId" value={key.id} />
                <input type="hidden" name="provider" value={key.provider} />
                <input type="hidden" name="enabled" value={key.enabled ? 'true' : 'false'} />
                <input type="hidden" name="priority" value={key.priority} />
                <input type="hidden" name="filterMode" value={filterMode(key)} />
              </form>

              <div class="space-y-3">
                <div class="grid gap-3 sm:grid-cols-2">
                  <div class="space-y-1.5">
                    <label class="text-caption font-medium text-muted-foreground" for="provider-key-name-{key.id}">Name</label>
                    <Input id="provider-key-name-{key.id}" form="provider-key-update-{key.id}" name="displayName" value={key.displayName} class="h-8 text-label" oninput={() => markDirty(key)} />
                  </div>
                  <div class="space-y-1.5">
                    <div class="flex items-center justify-between gap-2">
                      <span id="provider-key-secret-label-{key.id}" class="text-caption font-medium text-muted-foreground">API key</span>
                      {#if keyRequiresSecret(key) && keyHasSecret(key)}
                        <button
                          type="button"
                          class="text-caption text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
                          onclick={() => setReplacingSecret(key, !isReplacingSecret(key))}
                        >
                          {isReplacingSecret(key) ? 'Cancel' : 'Replace'}
                        </button>
                      {/if}
                    </div>
                    {#if !keyRequiresSecret(key)}
                      <p class="flex h-8 items-center text-label text-muted-foreground">No key required.</p>
                    {:else if keyHasSecret(key) && !isReplacingSecret(key)}
                      <div class="flex h-8 items-center rounded-md border border-input bg-card px-2.5">
                        <code class="truncate font-mono text-label text-muted-foreground" title={keyMaskedSecret(key) ?? 'Stored key'}>
                          {keyMaskedSecret(key) ?? 'Stored key'}
                        </code>
                      </div>
                    {:else}
                      <Input id="provider-key-secret-{key.id}" form="provider-key-update-{key.id}" name="apiKey" type="password" class="h-8 font-mono text-label" placeholder="sk-..." aria-labelledby="provider-key-secret-label-{key.id}" oninput={() => markDirty(key)} />
                      <p class="text-caption text-muted-foreground">
                        {keyHasSecret(key) ? 'Saving replaces the stored key.' : 'Add a key to activate this row.'}
                      </p>
                    {/if}
                  </div>
                </div>
                <div class="grid gap-3 sm:grid-cols-2">
                  <div class="space-y-1.5">
                    <label class="text-caption font-medium text-muted-foreground" for="provider-key-endpoint-{key.id}">
                      {key.providerKind === 'custom'
                        ? key.driverId === 'systemone'
                          ? 'SystemOne endpoint'
                          : 'Endpoint'
                        : 'Endpoint override'}
                    </label>
                    <Input
                      id="provider-key-endpoint-{key.id}"
                      form="provider-key-update-{key.id}"
                      name={key.providerKind === 'custom' ? 'endpointUrl' : 'baseUrl'}
                      value={keyEndpointSummary(key)}
                      class="h-8 font-mono text-label"
                      placeholder="Provider default"
                      oninput={() => markDirty(key)}
                    />
                  </div>
                  {#if key.providerKind === 'custom' && key.driverId !== 'systemone'}
                    <div class="space-y-1.5">
                      <label class="text-caption font-medium text-muted-foreground" for="provider-key-responses-mode-{key.id}">Responses API</label>
                      <Select.Root
                        type="single"
                        value={editableResponsesMode(key)}
                        onValueChange={(value: string) =>
                          setResponsesMode(key, value as ResponsesMode)}
                      >
                        <Select.Trigger id="provider-key-responses-mode-{key.id}" class="!h-8 w-full justify-between text-label shadow-none">
                          {responsesModeOptions.find((option) => option.value === editableResponsesMode(key))?.label}
                        </Select.Trigger>
                        <Select.Content class="rounded-md border-border">
                          {#each responsesModeOptions as option}
                            <Select.Item value={option.value} class="text-label">{option.label}</Select.Item>
                          {/each}
                        </Select.Content>
                      </Select.Root>
                    </div>
                    {#if key.endpointConfig?.mode === 'exact-url' && editableResponsesMode(key) === 'native'}
                      <div class="space-y-1.5">
                        <label class="text-caption font-medium text-muted-foreground" for="provider-key-responses-endpoint-{key.id}">Responses URL</label>
                        <Input
                          id="provider-key-responses-endpoint-{key.id}"
                          form="provider-key-update-{key.id}"
                          name="responsesEndpointUrl"
                          value={key.endpointConfig.endpointUrls.responses ?? ''}
                          class="h-8 font-mono text-label"
                          placeholder="Required for Native"
                          oninput={() => markDirty(key)}
                        />
                      </div>
                    {/if}
                  {/if}
                </div>
              </div>

              <div class="space-y-3 pt-4">
                <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div class="min-w-0">
                    <p class="text-body font-medium">Models</p>
                    <p class="mt-0.5 text-caption text-muted-foreground">
                      {decisionCapability
                        ? filterMode(key) === 'all'
                          ? 'Route every decision model exposed by this endpoint.'
                          : 'Route only the decision models mapped below through this key.'
                        : filterMode(key) === 'all'
                          ? 'Route models through this key without an explicit mapping.'
                          : 'Route only the models mapped below through this key.'}
                    </p>
                    </div>
                  <div role="tablist" aria-label="Model mapping mode" class="inline-flex h-8 shrink-0 items-center rounded-md border bg-muted/40 p-0.5 text-label">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filterMode(key) === 'all' ? 'true' : 'false'}
                      class={cn('flex h-7 items-center rounded px-3 font-medium transition-colors hover:text-foreground', filterMode(key) === 'all' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground')}
                      onclick={() => setFilterMode(key, 'all')}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filterMode(key) === 'specific' ? 'true' : 'false'}
                      class={cn('flex h-7 items-center rounded px-3 font-medium transition-colors hover:text-foreground', filterMode(key) === 'specific' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground')}
                      onclick={() => setFilterMode(key, 'specific')}
                    >
                      Specific
                    </button>
                  </div>
                </div>
                {#if filterMode(key) === 'specific'}
                  <div class="flex items-center justify-between gap-3">
                    <p class="text-caption text-muted-foreground">
                      {key.modelBindings.length === 0 ? 'No model mappings yet.' : savedFilterCountText(key)}
                    </p>
                    <Button type="button" variant="outline" class="h-7 rounded-full px-2 text-label font-medium shadow-none" onclick={() => openInlineCapability(key)}>
                      <Plus class="mr-1.5 size-3.5" />
                      Add
                    </Button>
                  </div>
                  {#if key.modelBindings.length > 0}
                    <div class="divide-y overflow-hidden rounded-lg border bg-card">
                      {#each key.modelBindings as capability (capability.id)}
                        <div class="group/filter flex items-center gap-3 px-3 py-2.5">
                          <span class="min-w-0 flex-1">
                            <span class="block truncate font-mono text-body font-medium">{capability.gatewayModelId}</span>
                            <span class="mt-0.5 block truncate text-caption text-muted-foreground">
                              → {capability.upstreamModelId}
                              {#if !decisionCapability}
                                {capability.endpointTypes.length > 0 ? ` · ${capability.endpointTypes.map(endpointLabel).join(', ')}` : ' · All endpoints'}
                              {/if}
                            </span>
                          </span>
                          {#if !capability.enabled}
                            <span class="inline-flex shrink-0 items-center gap-1 text-caption text-muted-foreground">
                              <span class="size-1.5 rounded-full bg-muted-foreground/40"></span>
                              Disabled
                            </span>
                          {/if}
                          <Button type="button" variant="ghost" size="icon-sm" class="size-7 rounded-md text-muted-foreground opacity-70 hover:bg-sidebar-accent hover:text-foreground hover:opacity-100 focus-visible:opacity-100 md:opacity-0 md:group-hover/filter:opacity-100" title="Edit model mapping" onclick={() => openInlineCapability(key, capability)}>
                            <Pencil class="size-3.5" />
                          </Button>
                          <form method="POST" onsubmit={(event) => { event.preventDefault(); void handleDeleteCapability(key, capability.id); }}>
                            <input type="hidden" name="keyId" value={key.id} />
                            <input type="hidden" name="bindingId" value={capability.id} />
                            <Button type="submit" variant="ghost" size="icon-sm" class="size-7 rounded-md text-muted-foreground opacity-70 hover:bg-destructive/10 hover:text-destructive hover:opacity-100 focus-visible:opacity-100 md:opacity-0 md:group-hover/filter:opacity-100" title="Remove model mapping">
                              <Trash2 class="size-3.5" />
                            </Button>
                          </form>
                        </div>
                      {/each}
                    </div>
                  {/if}
                  {#if editingCapabilityId(key)}
                    {@const draft = capabilityDraft(key)}
                    <form
                      method="POST"
                      onsubmit={handleUpsertCapabilitySubmit}
                      class="space-y-3 rounded-md border bg-muted/20 p-3"
                    >
                      <input type="hidden" name="keyId" value={key.id} />
                      {#if editingCapability(key)}
                        <input type="hidden" name="bindingId" value={editingCapability(key)?.id} />
                      {/if}
                      <input type="hidden" name="enabled" value={editingCapability(key)?.enabled === false ? 'false' : 'true'} />

                      <div class="grid gap-3 sm:grid-cols-2">
                        <div class="space-y-1.5">
                          <label class="text-caption font-medium text-muted-foreground" for="cap-gateway-model-{key.id}">Model</label>
                          {#if providerOption.models?.length > 0}
                            <Select.Root
                              type="single"
                              value={draft.gatewayModelId}
                              onValueChange={(value) => setCapabilityDraft(key, { gatewayModelId: value })}
                            >
                              <Select.Trigger id="cap-gateway-model-{key.id}" class="h-8 w-full justify-between text-label">
                                <span class="truncate font-mono {draft.gatewayModelId ? '' : 'text-muted-foreground'}">
                                  {draft.gatewayModelId || 'Select a model'}
                                </span>
                              </Select.Trigger>
                              <Select.Content class="max-h-56">
                                {#each providerOption.models as model (model.id)}
                                  <Select.Item value={model.id}>
                                    <span class="block truncate font-medium">{model.label}</span>
                                    <span class="block truncate font-mono text-micro text-muted-foreground">{model.id}</span>
                                  </Select.Item>
                                {/each}
                              </Select.Content>
                            </Select.Root>
                          {:else}
                            <Input
                              id="cap-gateway-model-{key.id}"
                              bind:value={draft.gatewayModelId}
                              class="h-8 font-mono text-label"
                              placeholder="Type a model ID"
                            />
                          {/if}
                        </div>

                        <div class="space-y-1.5">
                          <div class="flex items-center justify-between">
                            <label class="text-caption font-medium text-muted-foreground" for="cap-upstream-model-{key.id}">Upstream model</label>
                            <label class="flex items-center gap-1.5 text-caption text-muted-foreground cursor-pointer select-none">
                              <Switch
                                checked={draft.upstreamSameAsGateway}
                                size="sm"
                                onCheckedChange={(checked) => setCapabilityDraft(key, { upstreamSameAsGateway: Boolean(checked) })}
                              />
                              Same as gateway
                            </label>
                          </div>
                          {#if draft.upstreamSameAsGateway}
                            <div class="flex h-8 items-center rounded-md border bg-muted/40 px-2.5 font-mono text-label text-muted-foreground">
                              {draft.gatewayModelId || '—'}
                            </div>
                          {:else}
                            <Input
                              id="cap-upstream-model-{key.id}"
                              bind:value={draft.upstreamModelId}
                              class="h-8 font-mono text-label"
                              placeholder="Upstream model ID"
                            />
                          {/if}
                        </div>
                      </div>

                      {#if !decisionCapability}
                        <div class="grid gap-3 sm:grid-cols-2">
                          <div class="space-y-1.5">
                            <label class="text-caption font-medium text-muted-foreground" for="cap-endpoint-types-{key.id}">Endpoint types</label>
                            <Select.Root
                              type="multiple"
                              value={draft.endpointTypes}
                              onValueChange={(value) => setCapabilityDraft(key, { endpointTypes: value as GatewayProviderEndpoint[] })}
                            >
                              <Select.Trigger id="cap-endpoint-types-{key.id}" class="h-8 w-full justify-between text-label">
                                <span class="truncate {draft.endpointTypes.length ? '' : 'text-muted-foreground'}">
                                  {#if draft.endpointTypes.length === 0}
                                    All endpoints
                                  {:else if draft.endpointTypes.length <= 2}
                                    {draft.endpointTypes.map(endpointLabel).join(', ')}
                                  {:else}
                                    {draft.endpointTypes.length} endpoints selected
                                  {/if}
                                </span>
                              </Select.Trigger>
                              <Select.Content class="max-h-56">
                                {#each ENDPOINT_OPTIONS as option (option.value)}
                                  <Select.Item value={option.value}>
                                    <span class="min-w-0 flex-1 truncate">{option.label}</span>
                                    <span class="ml-auto pr-6 font-mono text-micro text-muted-foreground">{option.value}</span>
                                  </Select.Item>
                                {/each}
                              </Select.Content>
                            </Select.Root>
                          </div>

                          <div class="space-y-1.5">
                            <label class="text-caption font-medium text-muted-foreground" for="cap-features-{key.id}">Features</label>
                            <Select.Root
                              type="multiple"
                              value={draft.features}
                              onValueChange={(value) => setCapabilityDraft(key, { features: value as GatewayProviderFeature[] })}
                            >
                              <Select.Trigger id="cap-features-{key.id}" class="h-8 w-full justify-between text-label">
                                <span class="truncate {draft.features.length ? '' : 'text-muted-foreground'}">
                                  {#if draft.features.length === 0}
                                    No features
                                  {:else if draft.features.length <= 2}
                                    {draft.features.join(', ')}
                                  {:else}
                                    {draft.features.length} features selected
                                  {/if}
                                </span>
                              </Select.Trigger>
                              <Select.Content class="max-h-56">
                                {#each FEATURE_OPTIONS as option (option.value)}
                                  <Select.Item value={option.value}>
                                    <span class="min-w-0 flex-1 truncate">{option.label}</span>
                                    <span class="ml-auto pr-6 font-mono text-micro text-muted-foreground">{option.value}</span>
                                  </Select.Item>
                                {/each}
                              </Select.Content>
                            </Select.Root>
                          </div>
                        </div>

                        <div class="grid gap-3 sm:grid-cols-2">
                          <div class="space-y-1.5">
                            <label class="text-caption font-medium text-muted-foreground" for="cap-context-window-{key.id}">Context window</label>
                            <Input
                              id="cap-context-window-{key.id}"
                              bind:value={draft.contextWindow}
                              type="number"
                              min="1"
                              class="h-8 text-label"
                              placeholder="Unspecified"
                            />
                            <div class="flex flex-wrap gap-1">
                              {#each CONTEXT_WINDOW_PRESETS as preset (preset.label)}
                                <button
                                  type="button"
                                  class="h-5 rounded-md border px-1.5 text-micro font-medium transition-colors {draft.contextWindow === String(preset.value) ? 'border-primary/30 bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:bg-muted/60 hover:text-foreground'}"
                                  onclick={() => setCapabilityDraft(key, { contextWindow: String(preset.value) })}
                                >
                                  {preset.label}
                                </button>
                              {/each}
                            </div>
                          </div>
                          <div class="space-y-1.5">
                            <label class="text-caption font-medium text-muted-foreground" for="cap-max-output-{key.id}">Max output tokens</label>
                            <Input
                              id="cap-max-output-{key.id}"
                              bind:value={draft.maxOutputTokens}
                              type="number"
                              min="1"
                              class="h-8 text-label"
                              placeholder="Unspecified"
                            />
                            <div class="flex flex-wrap gap-1">
                              {#each MAX_OUTPUT_PRESETS as preset (preset.label)}
                                <button
                                  type="button"
                                  class="h-5 rounded-md border px-1.5 text-micro font-medium transition-colors {draft.maxOutputTokens === String(preset.value) ? 'border-primary/30 bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:bg-muted/60 hover:text-foreground'}"
                                  onclick={() => setCapabilityDraft(key, { maxOutputTokens: String(preset.value) })}
                                >
                                  {preset.label}
                                </button>
                              {/each}
                            </div>
                          </div>
                        </div>
                      {/if}

                      <div class="flex justify-end gap-2">
                        <Button type="button" variant="outline" class="h-8 rounded-full text-label font-medium shadow-none" onclick={() => closeInlineCapability(key)}>
                          Cancel
                        </Button>
                        <Button type="submit" class="h-8 px-4 text-label font-medium">
                          {editingCapabilityId(key) === 'new' ? 'Add model' : 'Save changes'}
                        </Button>
                      </div>
                    </form>
                  {/if}
                {/if}
              </div>

              <details class="group/advanced pt-3">
                <summary class="flex cursor-pointer list-none items-center justify-between gap-3 py-1 text-label font-medium [&::-webkit-details-marker]:hidden">
                  <span>Advanced</span>
                  <ChevronDown class="size-3.5 text-muted-foreground transition-transform group-open/advanced:rotate-180" />
                </summary>
                <div class="mt-3 divide-y rounded-md border">
                  <div class="grid gap-3 p-3 sm:grid-cols-[minmax(0,240px)_minmax(0,1fr)] sm:items-start">
                    <div>
                      <label class="text-label font-medium" for="provider-key-timeout-{key.id}">Request timeout</label>
                      <p class="mt-0.5 text-caption text-muted-foreground">Stop this key attempt after the specified duration.</p>
                    </div>
                    <div class="relative w-full sm:max-w-56">
                      <Input id="provider-key-timeout-{key.id}" form="provider-key-update-{key.id}" name="timeoutMs" type="number" min="1" value={key.timeoutMs ?? ''} class="h-8 pr-9 text-label" placeholder="No timeout" oninput={() => markDirty(key)} />
                      <span class="pointer-events-none absolute inset-y-0 right-2 flex items-center text-caption text-muted-foreground">ms</span>
                    </div>
                  </div>
                  <div class="grid gap-3 p-3 sm:grid-cols-[minmax(0,240px)_minmax(0,1fr)] sm:items-start">
                    <div>
                      <label class="text-label font-medium" for="provider-key-headers-{key.id}">Header overrides</label>
                      <p class="mt-0.5 text-caption text-muted-foreground">Extra headers sent only when this key is selected.</p>
                    </div>
                    <Textarea id="provider-key-headers-{key.id}" form="provider-key-update-{key.id}" name="headerOverrides" rows={3} value={jsonText(key.headerOverrides)} class="min-h-20 font-mono text-label" placeholder={headerOverridesJsonPlaceholder} oninput={() => markDirty(key)} />
                  </div>
                </div>
              </details>

              <div class="flex flex-col-reverse gap-2 pt-3 sm:flex-row sm:items-center sm:justify-between">
                <Button type="button" variant="outline" class="h-8 rounded-full border-destructive/20 px-3 text-label font-medium text-destructive shadow-none hover:bg-destructive/10 hover:text-destructive" onclick={() => (deleteKeyId = key.id)}>
                  <Trash2 class="mr-1.5 size-3.5" />
                  Remove key
                </Button>
                <div class="flex items-center gap-2">
                  {#if isDirty(key)}
                    <Button type="button" variant="ghost" class="h-8 rounded-full px-3 text-label font-medium text-muted-foreground shadow-none hover:text-foreground" onclick={() => discardKeyEdits(key)}>
                      Discard
                    </Button>
                  {/if}
                  <Button type="submit" form="provider-key-update-{key.id}" disabled={!isDirty(key)} class="h-8 px-4 text-label font-medium disabled:cursor-not-allowed disabled:opacity-50">
                    Save
                  </Button>
                </div>
              </div>
            </div>
            {/key}
          </div>
            </details>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</section>

<AlertDialog.Root open={deleteKey !== null} onOpenChange={handleDeleteOpenChange}>
  <AlertDialog.Content class="rounded-md border-border">
    {#if deleteKey}
      <AlertDialog.Header>
        <AlertDialog.Title>Delete {deleteKey.displayName}?</AlertDialog.Title>
        <AlertDialog.Description>
          This removes the key, its secret, and its explicit model mappings.
        </AlertDialog.Description>
      </AlertDialog.Header>
      <AlertDialog.Footer>
        <AlertDialog.Cancel>Keep key</AlertDialog.Cancel>
        <form
          method="POST"
          onsubmit={(event) => { event.preventDefault(); void handleDeleteKey(); }}
        >
          <input type="hidden" name="keyId" value={deleteKey.id} />
          <Button type="submit" variant="destructive" class="h-8 rounded-full text-label font-medium shadow-none" disabled={deleteSubmitting}>
            {deleteSubmitting ? 'Deleting...' : 'Delete key'}
          </Button>
        </form>
      </AlertDialog.Footer>
    {/if}
  </AlertDialog.Content>
</AlertDialog.Root>
