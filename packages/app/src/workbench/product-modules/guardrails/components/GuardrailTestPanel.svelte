<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import * as Dialog from '$lib/components/ui/dialog';
  import { Input } from '$lib/components/ui/input';
  import { Textarea } from '$lib/components/ui/textarea';
  import * as Select from '$lib/components/ui/select';
  import { dryRunGatewayGuardrails, type GatewayGuardrailDryRunResult } from '$lib/api/gateway';
  import type { GuardrailPreviewTarget, GuardrailPreviewResult } from '@provon/guardrails/preview';
  import type {
    GuardrailCheckRecord,
    GuardrailDecision,
  } from '@provon/guardrails/types';
  import { apiClient } from '$lib/api/browser-client';
  import { cn } from '$lib/utils';
  import Ban from '@lucide/svelte/icons/ban';
  import Beaker from '@lucide/svelte/icons/beaker';
  import Check from '@lucide/svelte/icons/check';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import Cpu from '@lucide/svelte/icons/cpu';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import Play from '@lucide/svelte/icons/play';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import X from '@lucide/svelte/icons/x';
  import { untrack } from 'svelte';
  import {
    guardrailPluginIds,
    guardrailRules,
    type GuardrailRuleDef,
    type GuardrailRuleId,
  } from '../guardrail-rules';
  import {
    blockExpectationReason,
    expectationVerdict,
    fingerprintGuardrailDraft,
    preferredSampleForRule,
    preferredTargetForRule,
    previewDeterminesBlock,
    resolveTestHeadline,
    summarizeCheckGroups,
    type BlockExpectationReason,
    type GuardrailCheckGroup,
    type GuardrailDraftSlice,
    type GuardrailSimulationPosture,
    type GuardrailTestExpectation,
  } from '../guardrail-test-view';

  let {
    organizationId,
    draft,
    focusRuleId = null,
    onClearFocus,
    onConfigureModels,
    onClose,
  }: {
    organizationId: string;
    draft: GuardrailDraftSlice;
    focusRuleId?: GuardrailRuleId | null;
    onClearFocus?: () => void;
    onConfigureModels?: () => void;
    onClose: () => void;
  } = $props();

  const MESSAGE_SAMPLE = 'Email the result to test@example.com and use key AKIAIOSFODNN7EXAMPLE';
  const TOOL_CALL_SAMPLE = `{
  "recipient": "test@example.com",
  "apiKey": "AKIAIOSFODNN7EXAMPLE"
}`;

  const ruleDefsByPluginId = new Map<string, GuardrailRuleDef>(
    guardrailRules.map((rule) => [guardrailPluginIds[rule.rule], rule]),
  );

  const CATEGORY_NOUNS: Record<string, [string, string]> = {
    email: ['email address', 'email addresses'],
    credit_card: ['credit card', 'credit cards'],
    ssn: ['SSN', 'SSNs'],
    ipv4: ['IP address', 'IP addresses'],
    phone_number: ['phone number', 'phone numbers'],
    url: ['URL', 'URLs'],
    iban: ['IBAN', 'IBANs'],
    openai_api_key: ['OpenAI API key', 'OpenAI API keys'],
    aws_access_key: ['AWS access key', 'AWS access keys'],
    jwt: ['JWT', 'JWTs'],
    private_key: ['private key', 'private keys'],
    github_token: ['GitHub token', 'GitHub tokens'],
    stripe_api_key: ['Stripe API key', 'Stripe API keys'],
    slack_token: ['Slack token', 'Slack tokens'],
    google_api_key: ['Google API key', 'Google API keys'],
    banned_word: ['policy term', 'policy terms'],
  };

  const REASON_LABELS: Record<string, string> = {
    missing_system_prompt: 'No system prompt in this sample',
    missing_schema: 'No JSON schema in the request',
    missing_validator: 'Schema validation is unavailable in test mode',
    missing_text: 'No text content in this sample',
    missing_body: 'No request body in this sample',
    missing_model: 'No checker model is configured',
    checker_unavailable: 'The checker model is unavailable',
    checker_parse_failed: 'The checker response could not be read',
    semantic_checker_unavailable: 'The checker model is unavailable',
    semantic_checker_parse_failed: 'The checker response could not be read',
    semantic_misconfigured: 'The semantic policy is not configured',
    content_safety_checker_unavailable: 'The checker model is unavailable',
    content_safety_checker_parse_failed: 'The checker response could not be read',
    schema_unavailable: 'Schema validation is unavailable in test mode',
    check_failed: 'The check could not run',
    incomplete_tool_json: 'The tool arguments JSON was incomplete',
  };

  // Reasons that are actionable by configuring or fixing the checker model.
  const MODEL_REASON_CODES = new Set([
    'missing_model',
    'checker_unavailable',
    'semantic_checker_unavailable',
    'content_safety_checker_unavailable',
  ]);

  function reasonNeedsModel(reason?: string): boolean {
    return Boolean(reason && MODEL_REASON_CODES.has(reason));
  }

  const STATUS_CLASS = {
    block: 'text-destructive',
    transform: 'text-info',
    audit: 'text-warning',
    pass: 'text-success',
    muted: 'text-muted-foreground',
  } as const;

  type StatusTone = keyof typeof STATUS_CLASS;

  interface CheckRow {
    key: string;
    pluginId: string;
    label: string;
    icon: GuardrailRuleDef['icon'];
    statusLabel: string;
    statusClass: string;
    group: GuardrailCheckGroup;
    detail: string;
    meta: string;
    needsModel: boolean;
  }

  interface OutcomeSummary {
    icon: GuardrailRuleDef['icon'];
    toneClass: string;
    title: string;
    description: string;
    hint?: string;
  }

  const numberFormat = new Intl.NumberFormat();

  const initialFocusRule = untrack(() => focusRuleId);
  const initialTarget = preferredTargetForRule(initialFocusRule) ?? 'input';
  const initialSample =
    preferredSampleForRule(initialFocusRule) ??
    (initialTarget === 'tool_call' ? TOOL_CALL_SAMPLE : MESSAGE_SAMPLE);

  let target = $state<GuardrailPreviewTarget>(initialTarget);
  let toolName = $state('');
  let preview = $state<GuardrailPreviewResult | null>(null);
  let direction: 'input' | 'output' = $derived(target === 'output' ? 'output' : 'input');
  let sample = $state(initialSample);
  let results = $state<GatewayGuardrailDryRunResult[]>([]);
  let running = $state(false);
  let error = $state<string | null>(null);
  let expected = $state<GuardrailTestExpectation>('any');
  // Default to a simulated Enforce run so a probe answers whether the rule
  // itself matches; Audit simulates a shadow run without changing saved config.
  let simulatePosture = $state<GuardrailSimulationPosture>('enforce');
  let checkFilter = $state<GuardrailCheckGroup | 'all'>('all');
  let ranRequestKey = $state<string | null>(null);

  const requestKey = $derived(fingerprintGuardrailDraft(draft, simulatePosture));
  const stale = $derived(preview !== null && ranRequestKey !== null && ranRequestKey !== requestKey);
  const expectation = $derived(preview ? expectationVerdict(preview, expected) : null);
  const expectationBlocks = $derived(preview ? previewDeterminesBlock(preview) : false);
  const blockReason = $derived(
    preview ? blockExpectationReason(preview, simulatePosture) : null,
  );
  const focusPluginId = $derived(focusRuleId ? guardrailPluginIds[focusRuleId] : null);
  const focusLabel = $derived(
    focusRuleId
      ? (guardrailRules.find((rule) => rule.rule === focusRuleId)?.label ?? focusRuleId)
      : null,
  );

  /** Business-facing explanation for a met Block expectation that was not enforced. */
  function blockExpectationCopy(reason: BlockExpectationReason): string {
    switch (reason) {
      case 'blocked':
        return 'Blocked as expected.';
      case 'audit-posture':
        return 'Would block as expected. The probe ran under simulated Audit posture, so the match is logged and the request is allowed.';
      case 'rule-audit':
        return 'Would block as expected. The matched rule is set to Log, so it records the match without blocking.';
      default:
        return 'A blocking match was found, but the request was allowed because this evaluation did not enforce it.';
    }
  }

  function expectationLabel(value: GuardrailTestExpectation): string {
    return value === 'block' ? 'Block' : value === 'allow' ? 'Allow' : 'Any';
  }

  // A rule opened from its configuration card may need a dedicated target
  // (for example the tool-call JSON editor for the denylist). Only react to
  // the focused rule itself; manual target switches must not be overridden.
  $effect(() => {
    const ruleId = focusRuleId;
    checkFilter = 'all';
    const preferred = preferredTargetForRule(ruleId);
    if (preferred && untrack(() => target) !== preferred) setTarget(preferred);
    const presetSample = preferredSampleForRule(ruleId);
    if (presetSample && untrack(() => sample) !== presetSample) {
      sample = presetSample;
      clearTest();
    }
  });

  const targetOptions: ReadonlyArray<{
    value: GuardrailPreviewTarget;
    title: string;
    description: string;
  }> = [
    { value: 'input', title: 'User message', description: 'Check before sending it to the model' },
    { value: 'output', title: 'Model response', description: 'Check before returning it to the user' },
    { value: 'tool_call', title: 'Tool call', description: 'Check arguments the way PreToolUse hooks do' },
    { value: 'tool_result', title: 'Tool result', description: 'Check untrusted content the tool returned' },
  ];

  const selectedTarget = $derived(
    targetOptions.find((option) => option.value === target) ?? targetOptions[0]!,
  );

  const toolCallArgumentError = $derived.by(() => {
    if (target !== 'tool_call' || !sample.trim()) return null;
    try {
      const parsed: unknown = JSON.parse(sample);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? null
        : 'Tool arguments must be a JSON object.';
    } catch {
      return 'Tool arguments must be valid JSON.';
    }
  });

  const runHint = $derived(
    !sample.trim()
      ? 'Enter content to test.'
      : (target === 'tool_call' || target === 'tool_result') && !toolName.trim()
        ? 'Enter a tool name.'
        : '',
  );

  const outcome = $derived.by<OutcomeSummary | null>(() => {
    const current = preview;
    if (!current) return null;
    const headline = resolveTestHeadline(current);

    if (headline.kind === 'blocked') {
      const decision = current.blockingDecision;
      const reason = decision
        ? current.checks.find(
            (check) => check.pluginId === decision.pluginId && check.action === decision.action,
          )?.reason
        : undefined;
      return {
        icon: Ban,
        toneClass: 'text-destructive',
        title: decision ? `Blocked by ${ruleLabel(decision.pluginId)}` : 'Blocked',
        description: decision
          ? decisionSentence(decision, reason)
          : 'This content matched a blocking rule.',
      };
    }

    if (headline.kind === 'would_block') {
      const labels = headline.pluginIds.map(ruleLabel);
      const first = current.decisions.find((decision) => decision.wouldAction === 'block');
      const reason = first
        ? current.checks.find(
            (check) => check.pluginId === first.pluginId && check.wouldAction === 'block',
          )?.reason
        : undefined;
      const matchSentence = first ? decisionSentence(first, reason) : 'This content matched a blocking rule.';
      return {
        icon: CircleAlert,
        toneClass: 'text-warning',
        title: 'Would block',
        description: `${joinLabels(labels)}: ${matchSentence.charAt(0).toLowerCase()}${matchSentence.slice(1)}`,
        hint:
          simulatePosture === 'audit'
            ? 'The probe ran under simulated Audit posture, so matches are logged but the request is allowed. Switch Evaluate under to Enforce to preview the block.'
            : 'This rule is set to Log, so it records matches without blocking them.',
      };
    }

    if (headline.kind === 'transformed') {
      const transforms = current.decisions.filter((decision) => decision.action === 'transform');
      const labels = [...new Set(transforms.map((decision) => ruleLabel(decision.pluginId)))];
      const detail = decisionDetail(transforms[0]!);
      return {
        icon: ShieldCheck,
        toneClass: 'text-success',
        title: 'Allowed',
        description:
          transforms.length === 1
            ? `${labels[0]} redacted ${detail}.`
            : `${joinLabels(labels)} redacted content.`,
      };
    }

    if (headline.kind === 'audited') {
      const audits = current.decisions.filter((decision) => decision.action === 'audit');
      const labels = [...new Set(audits.map((decision) => ruleLabel(decision.pluginId)))];
      return {
        icon: ShieldCheck,
        toneClass: 'text-success',
        title: 'Allowed',
        description: `${joinLabels(labels)} matched in audit mode.`,
      };
    }

    if (headline.kind === 'not_evaluated') {
      return {
        icon: CircleAlert,
        toneClass: 'text-muted-foreground',
        title: 'Not fully evaluated',
        description: 'Some checks could not run. See the checks below.',
      };
    }

    return {
      icon: ShieldCheck,
      toneClass: 'text-success',
      title: 'Allowed',
      description: 'No rule matched this content.',
    };
  });

  const checkRows = $derived.by<CheckRow[]>(() => {
    const current = preview;
    if (!current) return [];
    const rows: CheckRow[] = [];
    const represented = new Set<string>();
    current.checks.forEach((check, index) => {
      const def = ruleDefsByPluginId.get(check.pluginId);
      const result = results.find(
        (entry) =>
          entry.pluginId === check.pluginId && (entry.policyId ?? '') === (check.policyId ?? ''),
      );
      const decision = result?.decision ?? decisionForCheck(check);
      const status = checkStatus(check);
      rows.push({
        key: `check:${check.pluginId}:${check.policyId ?? ''}:${index}`,
        pluginId: check.pluginId,
        label: def?.label ?? fallbackPluginLabel(check.pluginId),
        icon: def?.icon ?? ShieldCheck,
        statusLabel: status.label,
        statusClass: STATUS_CLASS[status.tone],
        group: status.group,
        detail: checkDetail(check, decision),
        meta: checkMeta(check),
        needsModel: reasonNeedsModel(check.reason),
      });
      represented.add(`${check.pluginId}:${check.policyId ?? ''}`);
    });
    for (const result of results) {
      const key = `${result.pluginId}:${result.policyId ?? ''}`;
      if (represented.has(key)) continue;
      const def = ruleDefsByPluginId.get(result.pluginId);
      const notEvaluated = result.verdict === 'not_evaluated';
      const notEvaluatedReason = result.checks.find((check) => check.status === 'not_evaluated')?.reason;
      rows.push({
        key: `result:${key}`,
        pluginId: result.pluginId,
        label: def?.label ?? fallbackPluginLabel(result.pluginId),
        icon: def?.icon ?? ShieldCheck,
        statusLabel: notEvaluated ? 'Not checked' : current.outcome === 'blocked' ? 'Not run' : 'Not checked',
        statusClass: STATUS_CLASS.muted,
        group: 'unavailable',
        detail: notEvaluated
          ? reasonText(notEvaluatedReason)
          : current.outcome === 'blocked'
            ? 'Not reached because an earlier rule blocked the request'
            : 'Not evaluated by the pipeline',
        meta: '',
        needsModel: notEvaluated && reasonNeedsModel(notEvaluatedReason),
      });
      represented.add(key);
    }
    return rows;
  });

  const focusRows = $derived(
    focusPluginId ? checkRows.filter((row) => row.pluginId === focusPluginId) : checkRows,
  );
  const checkCounts = $derived(summarizeCheckGroups(focusRows.map((row) => row.group)));
  const visibleRows = $derived(
    checkFilter === 'all' ? focusRows : focusRows.filter((row) => row.group === checkFilter),
  );

  const checkFilterOptions = $derived<
    ReadonlyArray<{ value: GuardrailCheckGroup | 'all'; label: string; count: number }>
  >([
    { value: 'all', label: 'All', count: checkCounts.total },
    { value: 'attention', label: 'Attention', count: checkCounts.attention },
    { value: 'match', label: 'Matches', count: checkCounts.match },
    { value: 'pass', label: 'Passed', count: checkCounts.pass },
    { value: 'unavailable', label: 'Not checked', count: checkCounts.unavailable },
  ]);

  const finalContent = $derived.by(() => {
    if (!preview) return '';
    if (target === 'input') {
      try {
        const body = JSON.parse(preview.finalText) as {
          messages?: Array<{ content?: unknown }>;
        };
        const content = body.messages?.at(-1)?.content;
        if (typeof content === 'string') return content;
      } catch {
        // Fall through to the raw payload when it is not JSON.
      }
    }
    if (target === 'tool_call' || target === 'tool_result') {
      try {
        return JSON.stringify(JSON.parse(preview.finalText), null, 2);
      } catch {
        // Plain text is a valid tool result.
      }
    }
    return preview.finalText;
  });

  const showFinalContent = $derived(
    preview !== null &&
      preview.outcome !== 'blocked' &&
      preview.decisions.some((decision) => decision.action === 'transform'),
  );

  function defaultSample(value: GuardrailPreviewTarget): string {
    return value === 'tool_call' ? TOOL_CALL_SAMPLE : MESSAGE_SAMPLE;
  }

  function setTarget(value: string | undefined): void {
    if (value !== 'input' && value !== 'output' && value !== 'tool_call' && value !== 'tool_result') {
      return;
    }
    if (value === target) return;
    if (sample === defaultSample(target)) sample = defaultSample(value);
    target = value;
    clearTest();
  }

  function clearTest(): void {
    results = [];
    preview = null;
    error = null;
  }

  async function runTest(): Promise<void> {
    if (running) return;
    running = true;
    error = null;
    results = [];
    preview = null;
    checkFilter = 'all';
    const sentKey = requestKey;
    try {
      let parsedSample: unknown = sample;
      if (target === 'tool_call') parsedSample = JSON.parse(sample);
      else if (target === 'tool_result') {
        try {
          parsedSample = JSON.parse(sample);
        } catch {
          // Plain text is a valid tool result.
        }
      } else if (target === 'input') {
        parsedSample = { messages: [{ role: 'user', content: sample }] };
      }
      const response = await dryRunGatewayGuardrails(apiClient.withOrganization(organizationId), {
        direction,
        target,
        toolName,
        sample: parsedSample,
        posture: simulatePosture,
        guardrails: draft,
      });
      results = response.results;
      preview = response.preview;
      ranRequestKey = sentKey;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not run guardrail test.';
      results = [];
      preview = null;
    } finally {
      running = false;
    }
  }

  function ruleLabel(pluginId: string): string {
    return ruleDefsByPluginId.get(pluginId)?.label ?? fallbackPluginLabel(pluginId);
  }

  function fallbackPluginLabel(pluginId: string): string {
    return pluginId.replace('provon.guard.', '').split('-').map(capitalize).join(' ');
  }

  function capitalize(value: string): string {
    return value ? value[0]!.toUpperCase() + value.slice(1) : value;
  }

  function sentence(value: string): string {
    const trimmed = value.trim();
    if (!trimmed) return '';
    return capitalize(/[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`);
  }

  function joinLabels(labels: string[]): string {
    if (labels.length <= 1) return labels[0] ?? '';
    return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
  }

  function categoryNoun(category: string, count: number): string {
    const entry = CATEGORY_NOUNS[category];
    if (entry) return count === 1 ? entry[0] : entry[1];
    return category.replace(/[_-]+/g, ' ');
  }

  function formatNumber(value: number): string {
    return numberFormat.format(value);
  }

  function decisionDetail(decision: GuardrailDecision | null): string {
    if (!decision) return '';
    const count = typeof decision.value === 'number' ? decision.value : 1;
    if (decision.category) {
      if (decision.metric === 'system_prompt_similarity') {
        return 'The content closely matches the system prompt';
      }
      if (decision.metric?.endsWith('_count') || decision.metric === 'banned_word_match_count') {
        return `${formatNumber(count)} ${categoryNoun(decision.category, count)}`;
      }
      return categoryNoun(decision.category, 1);
    }
    if (decision.metric) {
      if (decision.metric.includes('token')) {
        if (decision.value !== undefined && decision.limit !== undefined) {
          return `${formatNumber(decision.value)} tokens (limit ${formatNumber(decision.limit)})`;
        }
      }
      if (decision.metric === 'repeat_count' || decision.metric === 'error_repeat_count') {
        const repeatDetail = `${formatNumber(count)} repeats`;
        return decision.limit !== undefined
          ? `${repeatDetail} (limit ${formatNumber(decision.limit)})`
          : repeatDetail;
      }
      if (decision.metric === 'tool_call_denylist_match') return 'Denied tool call';
      return decision.metric.replace(/[_-]+/g, ' ');
    }
    return 'Matched a rule';
  }

  function decisionSentence(decision: GuardrailDecision | null, reason?: string): string {
    if (reason) return sentence(reason);
    const detail = decisionDetail(decision);
    if (!detail) return 'This content matched a rule.';
    if (decision?.metric === 'system_prompt_similarity') return sentence(detail);
    if (decision?.category) return sentence(`${detail} found`);
    return sentence(detail);
  }

  function reasonText(reason?: string): string {
    if (!reason) return 'Not applicable to this sample';
    return REASON_LABELS[reason] ?? capitalize(reason.replace(/[_-]+/g, ' '));
  }

  function passDetail(pluginId: string): string {
    if (pluginId === guardrailPluginIds.estimated_input_tokens) return 'Within the token budget';
    if (pluginId === guardrailPluginIds.message_history_size) return 'Within the conversation limit';
    if (pluginId === guardrailPluginIds.max_completion_tokens) return 'Within the response budget';
    if (pluginId === guardrailPluginIds.system_prompt_leakage) return 'No leak detected';
    return 'No match';
  }

  function checkStatus(
    check: GuardrailCheckRecord,
  ): { label: string; tone: StatusTone; group: GuardrailCheckGroup } {
    if (check.status === 'error' || check.outcome === 'error') {
      return { label: 'Error', tone: 'block', group: 'attention' };
    }
    if (check.status === 'not_evaluated')
      return { label: 'Not checked', tone: 'muted', group: 'unavailable' };
    if (check.action === 'block')
      return { label: 'Blocked', tone: 'block', group: 'attention' };
    // A PreToolUse hook cannot rewrite arguments, so enforce mode blocks a transform decision.
    if (check.action === 'transform' && target === 'tool_call')
      return { label: 'Blocked', tone: 'block', group: 'attention' };
    if (check.action === 'transform')
      return { label: 'Redacted', tone: 'transform', group: 'match' };
    if (check.action === 'audit') {
      if (check.wouldAction === 'block')
        return { label: 'Would block', tone: 'audit', group: 'attention' };
      // A PreToolUse hook cannot rewrite arguments, so a transform would deny the call.
      if (check.wouldAction === 'transform')
        return target === 'tool_call'
          ? { label: 'Would block', tone: 'audit', group: 'attention' }
          : { label: 'Would redact', tone: 'audit', group: 'match' };
      return { label: 'Audited', tone: 'audit', group: 'match' };
    }
    return { label: 'Passed', tone: 'pass', group: 'pass' };
  }

  function checkMeta(check: GuardrailCheckRecord): string {
    if (check.execution !== 'model') return '';
    const duration = Number.isFinite(check.durationMs) ? Math.round(check.durationMs) : 0;
    return [`Model check`, duration > 0 ? `${duration} ms` : '', check.cached ? 'cached' : '']
      .filter(Boolean)
      .join(' · ');
  }

  function checkDetail(
    check: GuardrailCheckRecord,
    decision: GuardrailDecision | null,
  ): string {
    if (check.status === 'not_evaluated') return reasonText(check.reason);
    if (check.status === 'error' || check.outcome === 'error') return reasonText(check.reason);
    if (check.action === 'block' || check.action === 'transform' || check.action === 'audit') {
      if (check.reason) return reasonText(check.reason);
      return decisionDetail(decision) || 'Matched a rule';
    }
    return passDetail(check.pluginId);
  }

  function decisionForCheck(check: GuardrailCheckRecord): GuardrailDecision | null {
    if (!preview) return null;
    return (
      preview.decisions.find(
        (decision) =>
          decision.pluginId === check.pluginId &&
          (check.action ? decision.action === check.action : true),
      ) ?? null
    );
  }
</script>

<div class="flex h-full min-h-0 flex-col bg-card">
  <header class="flex h-14 shrink-0 items-center gap-2 border-b border-border/60 px-5">
    <Dialog.Title class="min-w-0 flex-1 truncate text-title-lg font-medium">
      {focusLabel ? `Test · ${focusLabel}` : 'Test guardrails'}
    </Dialog.Title>
    <Button
      variant="ghost"
      size="icon-sm"
      class="text-muted-foreground hover:text-foreground"
      onclick={onClose}
      aria-label="Close guardrail test"
    >
      <X class="size-3.5" />
    </Button>
  </header>

  <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-6 pt-4">
    <div class="space-y-1.5">
      <label class="block text-label font-medium text-muted-foreground" for="guardrail-test-direction">Target</label>
      <Select.Root
        type="single"
        disabled={running}
        value={target}
        onValueChange={setTarget}
      >
        <Select.Trigger id="guardrail-test-direction" class="w-full justify-between rounded-xl text-label shadow-none">
          {selectedTarget.title}
        </Select.Trigger>
        <Select.Content
          align="start"
          class="w-(--bits-select-anchor-width) rounded-xl"
        >
          {#each targetOptions as option (option.value)}
            <Select.Item value={option.value} class="pr-8 text-label">
              <div class="flex min-w-0 flex-col gap-0.5 py-0.5">
                <span class="font-medium">{option.title}</span>
                <span class="text-caption text-muted-foreground">{option.description}</span>
              </div>
            </Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>

    {#if target === 'tool_call' || target === 'tool_result'}
      <div class="space-y-1.5">
        <label class="block text-label font-medium text-muted-foreground" for="guardrail-test-tool">Tool name</label>
        <Input
          id="guardrail-test-tool"
          bind:value={toolName}
          oninput={clearTest}
          disabled={running}
          class="h-9 rounded-xl text-label shadow-none"
        />
      </div>
    {/if}

    <div class="space-y-1.5">
      <label class="block text-label font-medium text-muted-foreground" for="guardrail-test-sample">Content</label>
      <Textarea
        id="guardrail-test-sample"
        bind:value={sample}
        oninput={clearTest}
        disabled={running}
        placeholder={target === 'tool_call' ? 'Enter JSON arguments to check (not executed)…' : target === 'tool_result' ? 'Enter tool result text or JSON…' : direction === 'input'
          ? 'Enter a user message to check before it is sent…'
          : 'Enter a model response to check before it is returned…'}
        class={cn(
          'max-h-56 min-h-28 resize-y rounded-xl text-label',
          target === 'tool_call' && 'font-mono',
        )}
      />
      {#if toolCallArgumentError}
        <p class="text-caption text-warning-muted-foreground" role="status">{toolCallArgumentError}</p>
      {/if}
    </div>

    <div class="space-y-1.5">
      <div class="grid grid-cols-2 gap-3">
        <div class="space-y-1.5">
          <label class="block text-label font-medium text-muted-foreground" for="guardrail-test-expected">Expected</label>
          <Select.Root
            type="single"
            disabled={running}
            value={expected}
            onValueChange={(value) => {
              if (value === 'any' || value === 'allow' || value === 'block') expected = value;
            }}
          >
            <Select.Trigger id="guardrail-test-expected" class="h-9 w-full justify-between rounded-xl text-label shadow-none">
              {expected === 'block' ? 'Block' : expected === 'allow' ? 'Allow' : 'Any'}
            </Select.Trigger>
            <Select.Content align="start" class="rounded-xl">
              <Select.Item value="any" class="text-label">Any</Select.Item>
              <Select.Item value="allow" class="text-label">Allow</Select.Item>
              <Select.Item value="block" class="text-label">Block</Select.Item>
            </Select.Content>
          </Select.Root>
        </div>
        <div class="space-y-1.5">
          <label class="block text-label font-medium text-muted-foreground" for="guardrail-test-evaluate">Simulate posture</label>
          <Select.Root
            type="single"
            disabled={running}
            value={simulatePosture}
            onValueChange={(value) => {
              if (value === 'enforce' || value === 'audit') simulatePosture = value;
            }}
          >
            <Select.Trigger id="guardrail-test-evaluate" class="h-9 w-full justify-between rounded-xl text-label shadow-none">
              {simulatePosture === 'enforce' ? 'Enforce' : 'Audit (log only)'}
            </Select.Trigger>
            <Select.Content align="start" class="rounded-xl">
              <Select.Item value="enforce" class="text-label">Enforce</Select.Item>
              <Select.Item value="audit" class="text-label">Audit (log only)</Select.Item>
            </Select.Content>
          </Select.Root>
        </div>
      </div>
      <p class="text-caption leading-snug text-muted-foreground">
        {simulatePosture === 'enforce'
          ? 'Runs the sample with each rule’s configured action. Saved rules are not changed.'
          : 'Simulates a shadow run: matches are logged but nothing is blocked or rewritten. Saved rules are not changed.'}
      </p>
    </div>

    <div class="flex items-center justify-between gap-3">
      <p class="min-w-0 text-caption text-muted-foreground">{runHint}</p>
      <Button
        class="h-8 shrink-0 gap-1.5 px-4 text-label font-medium shadow-none"
        disabled={running || !sample.trim() || Boolean(toolCallArgumentError) || ((target === 'tool_call' || target === 'tool_result') && !toolName.trim())}
        aria-busy={running}
        onclick={() => void runTest()}
      >
        {#if running}<LoaderCircle class="size-3.5 animate-spin" />{:else}<Play class="size-3.5" />{/if}
        {running ? 'Running…' : 'Run test'}
      </Button>
    </div>

    {#if error}
      <div class="rounded-xl bg-destructive/10 px-3 py-2 text-label text-destructive [overflow-wrap:anywhere]" role="alert">{error}</div>
    {/if}

    {#if stale}
      <div class="flex items-center gap-2 rounded-xl bg-warning-muted px-3 py-2 text-caption text-warning-muted-foreground" role="status">
        <CircleAlert class="size-3.5 shrink-0" />
        <span class="min-w-0 flex-1">Policy changed after this run — the results below may be stale.</span>
        <Button
          variant="outline"
          size="sm"
          class="h-7 shrink-0 gap-1 px-2 text-caption shadow-none"
          disabled={running}
          onclick={() => void runTest()}
        >
          <RefreshCw class="size-3" />
          Rerun
        </Button>
      </div>
    {/if}

    {#if !preview && results.length === 0 && !error && !running}
      <div class="flex min-h-40 flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
        <Beaker class="size-5 text-muted-foreground" />
        <p class="text-label text-muted-foreground">Run a test to see which rules match.</p>
      </div>
    {/if}

    {#if preview}
      <div class="space-y-5">
        {#if outcome}
          {@const OutcomeIcon = outcome.icon}
          <section class="flex items-start gap-3 rounded-xl bg-muted/40 p-3.5" aria-live="polite">
            <span class={cn('flex size-8 shrink-0 items-center justify-center rounded-full bg-card', outcome.toneClass)}>
              <OutcomeIcon class="size-4" />
            </span>
            <div class="min-w-0 space-y-0.5">
              <h3 class={cn('text-subhead font-medium', outcome.toneClass)}>{outcome.title}</h3>
              <p class="text-label leading-snug text-muted-foreground">{outcome.description}</p>
              {#if outcome.hint}
                <p class="text-caption leading-snug text-warning-muted-foreground">{outcome.hint}</p>
              {/if}
            </div>
          </section>
        {/if}

        {#if expectation}
          <div
            class={cn(
              'flex items-start gap-2 rounded-xl px-3 py-2 text-label font-medium',
              expectation === 'unmet'
                ? 'bg-destructive/10 text-destructive'
                : expected === 'block' && blockReason !== 'blocked'
                  ? 'bg-warning-muted text-warning-muted-foreground'
                  : 'bg-success/10 text-success',
            )}
            role="status"
          >
            {#if expectation === 'met'}
              <Check class="mt-0.5 size-4 shrink-0" />
            {:else}
              <CircleAlert class="mt-0.5 size-4 shrink-0" />
            {/if}
            <span>
              {#if expectation === 'met'}
                {#if expected === 'block' && blockReason}
                  {blockExpectationCopy(blockReason)}
                {:else}
                  Allowed as expected.
                {/if}
              {:else}
                Unexpected {expectationBlocks ? 'block' : 'allow'} — expected {expectationLabel(expected)}.
              {/if}
            </span>
          </div>
        {/if}

        {#if showFinalContent}
          <section class="space-y-2">
            <h3 class="text-body font-medium">Content after checks</h3>
            <pre
              class={cn(
                'max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-muted/40 p-3.5 leading-copy',
                target === 'tool_call' || target === 'tool_result'
                  ? 'font-mono text-caption'
                  : 'font-sans text-label',
              )}
            >{finalContent}</pre>
          </section>
        {/if}

        <section class="space-y-2">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-body font-medium">Checks</h3>
            {#if focusLabel}
              <span class="inline-flex min-w-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-micro font-medium text-muted-foreground">
                <span class="truncate">{focusLabel}</span>
                {#if onClearFocus}
                  <button
                    type="button"
                    class="cursor-pointer rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                    aria-label="Clear rule filter"
                    onclick={onClearFocus}
                  >
                    <X class="size-3" />
                  </button>
                {/if}
              </span>
            {/if}
          </div>
          {#if focusRows.length > 0}
            <div class="flex flex-wrap gap-1.5" role="group" aria-label="Filter checks by outcome">
              {#each checkFilterOptions as option (option.value)}
                <button
                  type="button"
                  disabled={option.value !== 'all' && option.count === 0}
                  aria-pressed={checkFilter === option.value}
                  class={cn(
                    'inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-micro font-medium transition-colors',
                    checkFilter === option.value
                      ? 'border-foreground/20 bg-foreground/5 text-foreground'
                      : 'border-border/70 text-muted-foreground hover:bg-muted hover:text-foreground',
                    option.value !== 'all' && option.count === 0 && 'cursor-not-allowed opacity-40 hover:bg-transparent',
                  )}
                  onclick={() => (checkFilter = option.value)}
                >
                  {option.label}
                  <span class="tabular-nums">{option.count}</span>
                </button>
              {/each}
            </div>
          {/if}
          {#if visibleRows.length > 0}
            <div class="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60">
              {#each visibleRows as row (row.key)}
                {@const RowIcon = row.icon}
                <div class="flex items-start gap-3 px-3.5 py-3">
                  <RowIcon class="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  <div class="min-w-0 flex-1">
                    <div class="flex items-baseline justify-between gap-3">
                      <span class="min-w-0 truncate text-label font-medium">{row.label}</span>
                      <span class={cn('inline-flex shrink-0 items-center gap-1.5 text-caption font-medium', row.statusClass)}>
                        <span class="size-1.5 rounded-full bg-current"></span>
                        {row.statusLabel}
                      </span>
                    </div>
                    <p class="mt-0.5 text-caption leading-snug text-muted-foreground">{row.detail}</p>
                    {#if row.meta}
                      <p class="mt-0.5 text-micro text-muted-foreground">{row.meta}</p>
                    {/if}
                    {#if row.needsModel && onConfigureModels}
                      <button
                        type="button"
                        class="mt-1 inline-flex cursor-pointer items-center gap-1 text-caption font-medium text-primary hover:underline"
                        onclick={onConfigureModels}
                      >
                        <Cpu class="size-3" />
                        Configure checker models
                      </button>
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          {:else if checkFilter !== 'all'}
            <p class="rounded-xl bg-muted/40 px-3 py-3 text-caption text-muted-foreground">
              No checks match this filter for the current sample.
            </p>
          {:else if focusRuleId}
            <p class="rounded-xl bg-muted/40 px-3 py-3 text-caption text-muted-foreground">
              This rule did not evaluate for this target or sample. Switch target or clear the filter to see all checks.
            </p>
          {:else}
            <p class="rounded-xl bg-muted/40 px-3 py-3 text-caption text-muted-foreground">
              No guardrails are enabled for this project.
            </p>
          {/if}
        </section>
      </div>
    {/if}
  </div>
</div>
