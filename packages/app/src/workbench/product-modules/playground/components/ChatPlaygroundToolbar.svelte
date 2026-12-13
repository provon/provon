<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import { Textarea } from '$lib/components/ui/textarea';
  import { Slider } from '$lib/components/ui/slider';
  import * as Popover from '$lib/components/ui/popover';
  import { workbenchHostCapabilities } from '$workbench/host';
  import PlaygroundToolbar from './PlaygroundToolbar.svelte';
  import PlaygroundModeSwitch from './PlaygroundModeSwitch.svelte';
  import PlaygroundToolsPopover from './PlaygroundToolsPopover.svelte';
  import AddModelPopover from './AddModelPopover.svelte';
  import {
    DEFAULT_TEMPERATURE,
    DEFAULT_TOP_P,
    type ChatPlaygroundState,
  } from '../client/chat-playground-state.svelte';
  import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
  import MessageSquareText from '@lucide/svelte/icons/message-square-text';
  import Eraser from '@lucide/svelte/icons/eraser';

  /**
   * The chat playground's composition of the shared comparison toolbar.
   *
   * The system prompt, sampling parameters and MCP tool selection are always
   * shared across columns, so this bar has no per-column link toggles.
   */
  interface Props {
    play: ChatPlaygroundState;
    projectSlug: string;
    mcpHref: string;
    onRunAll: () => void;
    onAddModel: (model: string) => void;
    onModeChange?: (mode: 'chat' | 'decision') => void;
  }

  let { play, projectSlug, mcpHref, onRunAll, onAddModel, onModeChange }: Props = $props();

  const systemPromptSummary = $derived(
    play.columns[0]?.request.system_prompt?.trim()
      ? truncate(play.columns[0].request.system_prompt.trim(), 42)
      : 'None',
  );

  const paramsSummary = $derived(
    `temp ${(play.columns[0]?.request.params.temperature ?? DEFAULT_TEMPERATURE).toFixed(2)} · top_p ${(
      play.columns[0]?.request.params.top_p ?? DEFAULT_TOP_P
    ).toFixed(2)}`,
  );

  function truncate(value: string, max: number): string {
    return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
  }

</script>

<PlaygroundToolbar
  runCount={play.columns.length}
  runningCount={play.runningColumnIds.size}
  runAllHidden={play.columns.length === 0}
  onRunAll={onRunAll}
  onStopAll={() => play.stopAll()}
>
  {#snippet leading()}
    <PlaygroundModeSwitch {projectSlug} mode="chat" {onModeChange} />
  {/snippet}

  {#snippet children()}
    <!-- Shared system prompt -->
    <Popover.Root>
      <Popover.Trigger>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="ghost"
            size="sm"
            class="h-8 shrink-0 gap-1.5 px-2.5 text-muted-foreground hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground"
          >
            <MessageSquareText class="size-3.5" />
            <span class="font-medium">System</span>
            <span class="max-w-40 truncate rounded-sm bg-muted px-1.5 text-caption text-foreground">
              {systemPromptSummary}
            </span>
          </Button>
        {/snippet}
      </Popover.Trigger>
      <Popover.Content align="start" sideOffset={6} class="w-80 p-3">
        <div class="space-y-2">
          <Label class="text-caption font-medium text-muted-foreground">
            Shared system prompt (applies to all models)
          </Label>
          <Textarea
            value={play.columns[0]?.request.system_prompt ?? ''}
            placeholder="You are a helpful assistant..."
            class="min-h-24 resize-none text-body"
            oninput={(e) => play.setSystemPrompt((e.target as HTMLTextAreaElement).value)}
          />
        </div>
      </Popover.Content>
    </Popover.Root>

    <!-- Shared sampling parameters -->
    <Popover.Root>
      <Popover.Trigger>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="ghost"
            size="sm"
            class="h-8 shrink-0 gap-1.5 px-2.5 text-muted-foreground hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground"
          >
            <SlidersHorizontal class="size-3.5" />
            <span class="font-medium">Params</span>
            <span class="rounded-sm bg-muted px-1.5 font-mono text-caption tabular-nums text-foreground">
              {paramsSummary}
            </span>
          </Button>
        {/snippet}
      </Popover.Trigger>
      <Popover.Content align="start" sideOffset={6} class="w-72 space-y-4 p-3">
        <div class="space-y-1.5">
          <div class="flex items-center justify-between">
            <span class="text-caption font-medium text-muted-foreground">Temperature</span>
            <span class="font-mono text-caption tabular-nums text-foreground">
              {(play.columns[0]?.request.params.temperature ?? DEFAULT_TEMPERATURE).toFixed(2)}
            </span>
          </div>
          <Slider
            type="multiple"
            value={[play.columns[0]?.request.params.temperature ?? DEFAULT_TEMPERATURE]}
            min={0}
            max={2}
            step={0.01}
            onValueChange={(v: number[]) => play.setTemperature(v[0] ?? DEFAULT_TEMPERATURE)}
          />
        </div>
        <div class="space-y-1.5">
          <div class="flex items-center justify-between">
            <span class="text-caption font-medium text-muted-foreground">Top P</span>
            <span class="font-mono text-caption tabular-nums text-foreground">
              {(play.columns[0]?.request.params.top_p ?? DEFAULT_TOP_P).toFixed(2)}
            </span>
          </div>
          <Slider
            type="multiple"
            value={[play.columns[0]?.request.params.top_p ?? DEFAULT_TOP_P]}
            min={0}
            max={1}
            step={0.01}
            onValueChange={(v: number[]) => play.setTopP(v[0] ?? DEFAULT_TOP_P)}
          />
        </div>
        <div class="space-y-1.5">
          <Label class="text-caption font-medium text-muted-foreground" for="instant-max-tokens">
            Max tokens
          </Label>
          <Input
            id="instant-max-tokens"
            type="number"
            min={1}
            placeholder="Unlimited"
            value={
              play.columns[0]?.request.params.max_tokens !== null &&
              play.columns[0]?.request.params.max_tokens !== undefined
                ? String(play.columns[0].request.params.max_tokens)
                : ''
            }
            class="h-8 text-label"
            onchange={(e) => {
              const val = (e.target as HTMLInputElement).value.trim();
              play.setMaxTokens(val === '' ? null : Number(val));
            }}
          />
        </div>
      </Popover.Content>
    </Popover.Root>

    <!-- Canvas-scoped MCP tool selection, shared by every column. Hidden with
         the MCP capability; the module and route remain available. -->
    {#if workbenchHostCapabilities.mcp}
      <PlaygroundToolsPopover
        groups={play.toolGroups}
        enabledCount={play.enabledToolCount}
        gatewayEnabled={play.gatewayEnabled}
        {mcpHref}
        disabled={play.columns.length === 0}
        onToggleTool={(toolName) => play.toggleTool(toolName)}
        onEnableNames={(toolNames) => play.setEnabledToolNames(toolNames)}
      />
    {/if}
  {/snippet}

  {#snippet actions()}
    <Button
      variant="ghost"
      size="icon"
      class="text-muted-foreground shadow-none hover:bg-muted/60 hover:text-foreground"
      disabled={!play.hasConversation}
      title="Clear conversation"
      aria-label="Clear conversation"
      onclick={() => play.clearConversation()}
    >
      <Eraser class="size-3.5" strokeWidth={1.8} />
    </Button>

    {#if play.canAddColumn && play.columns.length > 0}
      <AddModelPopover modelOptions={play.modelOptions} onAdd={onAddModel} />
    {/if}
  {/snippet}
</PlaygroundToolbar>
