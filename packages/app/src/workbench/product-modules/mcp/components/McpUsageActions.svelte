<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import FlaskConical from '@lucide/svelte/icons/flask-conical';
  import McpUsageGuide from './McpUsageGuide.svelte';
  import {
    buildMcpToolExamplePrompts,
    type McpUsageTool,
  } from '../mcp-tool-examples';

  let {
    projectSlug,
    mcpLabel,
    mcpConfigName,
    tools,
    ready,
    blockedTitle,
    blockedDescription,
  }: {
    projectSlug: string;
    mcpLabel: string;
    mcpConfigName: string;
    tools: McpUsageTool[];
    ready: boolean;
    blockedTitle: string;
    blockedDescription: string;
  } = $props();

  const examplePrompts = $derived(buildMcpToolExamplePrompts(mcpLabel, tools));
  const playgroundHref = $derived.by(() => {
    const search = new URLSearchParams();
    search.set('tools', tools.map((tool) => tool.name).join(','));
    const prompt = examplePrompts[0];
    if (prompt) search.set('prompt', prompt);
    return workspaceProjectRoutes.playground(projectSlug, { search });
  });
</script>

<div class="flex shrink-0 flex-nowrap items-center gap-1">
  <Button
    href={playgroundHref}
    variant="ghost"
    size="icon"
    class="text-muted-foreground hover:text-foreground"
    aria-label="Try in Playground"
    title="Try in Playground"
    disabled={!ready || tools.length === 0}
  >
    <FlaskConical class="size-4" />
  </Button>
  <McpUsageGuide
    {projectSlug}
    {mcpLabel}
    {mcpConfigName}
    {ready}
    {blockedTitle}
    {blockedDescription}
  />
</div>
