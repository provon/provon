<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Textarea } from '$lib/components/ui/textarea';
  import * as Select from '$lib/components/ui/select';
  import { dryRunGatewayGuardrails, type GatewayGuardrailDryRunResult } from '$lib/api/gateway';
  import type { GuardrailPreviewTarget, GuardrailPreviewResult } from '@provon/guardrails/preview';
  import type { GuardrailCheckRecord, GuardrailDecision } from '@provon/guardrails/types';
  import {
    guardrailPluginIds,
    guardrailRules,
    type GuardrailRuleDef,
  } from '../guardrail-rules';
  import { apiClient } from '$lib/api/browser-client';
  import { cn } from '$lib/utils';
  import Ban from '@lucide/svelte/icons/ban';
  import Beaker from '@lucide/svelte/icons/beaker';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import Play from '@lucide/svelte/icons/play';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import X from '@lucide/svelte/icons/x';

  let {
    projectId,
    draft,
    onClose,
  }: {
    projectId: string;
    draft: { mode: unknown; rules: unknown };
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
    label: string;
    icon: GuardrailRuleDef['icon'];
    statusLabel: string;
    statusClass: string;
    detail: string;
  }

  interface OutcomeSummary {
    icon: GuardrailRuleDef['icon'];
    toneClass: string;
    title: string;
    description: string;
  }

  const numberFormat = new Intl.NumberFormat();

  let target = $state<GuardrailPreviewTarget>('input');
  let toolName = $state('');
  let preview = $state<GuardrailPreviewResult | null>(null);
  let direction: 'input' | 'output' = $derived(target === 'output' ? 'output' : 'input');
  let sample = $state(MESSAGE_SAMPLE);
  let results = $state<GatewayGuardrailDryRunResult[]>([]);
  let running = $state(false);
  let error = $state<string | null>(null);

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
    if (current.outcome === 'blocked') {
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
    if (current.outcome === 'allowed') {
      const transforms = current.decisions.filter((decision) => decision.action === 'transform');
      if (transforms.length > 0) {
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
      const audits = current.decisions.filter((decision) => decision.action === 'audit');
      if (audits.length > 0) {
        const labels = [...new Set(audits.map((decision) => ruleLabel(decision.pluginId)))];
        return {
          icon: ShieldCheck,
          toneClass: 'text-success',
          title: 'Allowed',
          description: `${joinLabels(labels)} matched in audit mode.`,
        };
      }
      return {
        icon: ShieldCheck,
        toneClass: 'text-success',
        title: 'Allowed',
        description: 'No rule matched this content.',
      };
    }
    return {
      icon: CircleAlert,
      toneClass: 'text-muted-foreground',
      title: 'Not fully evaluated',
      description: 'Some checks could not run. See the checks below.',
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
        label: def?.label ?? fallbackPluginLabel(check.pluginId),
        icon: def?.icon ?? ShieldCheck,
        statusLabel: status.label,
        statusClass: STATUS_CLASS[status.tone],
        detail: checkDetail(check, decision),
      });
      represented.add(`${check.pluginId}:${check.policyId ?? ''}`);
    });
    for (const result of results) {
      const key = `${result.pluginId}:${result.policyId ?? ''}`;
      if (represented.has(key)) continue;
      const def = ruleDefsByPluginId.get(result.pluginId);
      const notEvaluated = result.verdict === 'not_evaluated';
      rows.push({
        key: `result:${key}`,
        label: def?.label ?? fallbackPluginLabel(result.pluginId),
        icon: def?.icon ?? ShieldCheck,
        statusLabel: notEvaluated ? 'Not checked' : current.outcome === 'blocked' ? 'Not run' : 'Not checked',
        statusClass: STATUS_CLASS.muted,
        detail: notEvaluated
          ? reasonText(result.checks.find((check) => check.status === 'not_evaluated')?.reason)
          : current.outcome === 'blocked'
            ? 'Not reached because an earlier rule blocked the request'
            : 'Not evaluated by the pipeline',
      });
      represented.add(key);
    }
    return rows;
  });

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
      const response = await dryRunGatewayGuardrails(apiClient.withProject(projectId), {
        direction,
        target,
        toolName,
        sample: parsedSample,
        guardrails: draft,
      });
      results = response.results;
      preview = response.preview;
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

  function checkStatus(check: GuardrailCheckRecord): { label: string; tone: StatusTone } {
    if (check.status === 'error' || check.outcome === 'error') {
      return { label: 'Error', tone: 'block' };
    }
    if (check.status === 'not_evaluated') return { label: 'Not checked', tone: 'muted' };
    if (check.action === 'block') return { label: 'Blocked', tone: 'block' };
    // A PreToolUse hook cannot rewrite arguments, so enforce mode blocks a transform decision.
    if (check.action === 'transform' && target === 'tool_call')
      return { label: 'Blocked', tone: 'block' };
    if (check.action === 'transform') return { label: 'Redacted', tone: 'transform' };
    if (check.action === 'audit') {
      if (check.wouldAction === 'block') return { label: 'Would block', tone: 'audit' };
      if (check.wouldAction === 'transform') return { label: 'Would redact', tone: 'audit' };
      return { label: 'Audited', tone: 'audit' };
    }
    return { label: 'Passed', tone: 'pass' };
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
  <header class="flex h-14 shrink-0 items-center gap-2 px-5">
    <h2 class="min-w-0 flex-1 truncate text-title-lg font-medium">Test guardrails</h2>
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

  <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-6 pt-2">
    <div class="space-y-1.5">
      <label class="text-label font-medium text-muted-foreground" for="guardrail-test-direction">Target</label>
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
        <label class="text-label font-medium text-muted-foreground" for="guardrail-test-tool">Tool name</label>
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
      <label class="text-label font-medium text-muted-foreground" for="guardrail-test-sample">Content</label>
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
      <div class="rounded-xl bg-destructive/10 px-3 py-2 text-label text-destructive" role="alert">{error}</div>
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
            </div>
          </section>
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
          <h3 class="text-body font-medium">Checks</h3>
          {#if checkRows.length > 0}
            <div class="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60">
              {#each checkRows as row (row.key)}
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
                  </div>
                </div>
              {/each}
            </div>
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
