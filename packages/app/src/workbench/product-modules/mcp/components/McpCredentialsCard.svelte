<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import { cn } from '$lib/utils';
  import Activity from '@lucide/svelte/icons/activity';
  import Ban from '@lucide/svelte/icons/ban';
  import CirclePause from '@lucide/svelte/icons/circle-pause';
  import CirclePlay from '@lucide/svelte/icons/circle-play';
  import CirclePlus from '@lucide/svelte/icons/circle-plus';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import MoreHorizontal from '@lucide/svelte/icons/more-horizontal';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import McpDetailCard from './McpDetailCard.svelte';
  import { useMcpConnectionController } from './mcp-connection-context';
  import { mcpCredentialRoleLabel } from '../mcp-view-model';

  const controller = useMcpConnectionController();
</script>

<McpDetailCard
  id="credentials"
  title="Credentials"
  meta={`${controller.enabledCredentialCount}/${controller.data.credentials.length} enabled`}
>
  {#snippet actions()}
    {#if controller.canManage}
      <Button
        variant="ghost"
        class="h-7 gap-1.5 rounded-full px-2.5 text-label font-medium text-muted-foreground shadow-none hover:text-foreground"
        onclick={controller.openCredential}
      >
        <CirclePlus class="size-3.5" />
        Add credential
      </Button>
    {/if}
  {/snippet}

  {#if controller.data.credentials.length === 0}
    <p class="rounded-2xl border border-dashed border-border/60 px-4 py-6 text-label text-muted-foreground">
      No credentials yet. Add one to authenticate outbound calls.
    </p>
  {:else}
    <div class="grid gap-2">
      {#each controller.data.credentials as credential (credential.id)}
        <div class="flex items-center gap-3 rounded-2xl border border-border/60 p-2.5 pl-3 transition-colors hover:bg-card">
          <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <KeyRound class="size-4" />
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <span class="truncate text-subhead font-medium">{credential.label}</span>
              <span class="inline-flex shrink-0 items-center gap-1.5 text-caption text-muted-foreground">
                <span
                  class={cn(
                    'size-1.5 rounded-full',
                    credential.enabled ? 'bg-success' : 'bg-muted-foreground/40',
                  )}
                ></span>
                {credential.enabled ? 'Active' : 'Paused'}
              </span>
            </div>
            <p class="mt-0.5 truncate text-label text-muted-foreground">
              {mcpCredentialRoleLabel(credential.role)}
              {#if controller.testingCredentialId === credential.id}
                · Testing…
              {:else if controller.promotingCredentialId === credential.id}
                · Promoting…
              {/if}
            </p>
          </div>

          {#if controller.canManage}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                {#snippet child({ props })}
                  <button
                    {...props}
                    type="button"
                    class="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground"
                    aria-label={`More actions for ${credential.label}`}
                  >
                    <MoreHorizontal class="size-4" />
                  </button>
                {/snippet}
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end" class="z-(--z-popover) w-48">
                <DropdownMenu.Item
                  class="cursor-pointer gap-2 text-label"
                  disabled={controller.testingCredentialId === credential.id}
                  onclick={() => controller.handleTestCredential(credential)}
                >
                  <Activity class="size-3.5" />
                  {controller.testingCredentialId === credential.id ? 'Testing…' : 'Test connection'}
                </DropdownMenu.Item>
                {#if credential.role !== 'primary'}
                  <DropdownMenu.Item
                    class="cursor-pointer gap-2 text-label"
                    disabled={controller.promotingCredentialId === credential.id}
                    onclick={() => controller.handlePromoteCredential(credential)}
                  >
                    <ShieldCheck class="size-3.5" />
                    {controller.promotingCredentialId === credential.id
                      ? 'Promoting…'
                      : 'Make primary'}
                  </DropdownMenu.Item>
                {/if}
                {#if credential.enabled}
                  <DropdownMenu.Item
                    class="cursor-pointer gap-2 text-label"
                    onclick={() => controller.handlePauseCredential(credential)}
                  >
                    <CirclePause class="size-3.5" />
                    Pause
                  </DropdownMenu.Item>
                {:else}
                  <DropdownMenu.Item
                    class="cursor-pointer gap-2 text-label"
                    onclick={() => controller.handleResumeCredential(credential)}
                  >
                    <CirclePlay class="size-3.5" />
                    Resume
                  </DropdownMenu.Item>
                {/if}
                <DropdownMenu.Separator />
                <DropdownMenu.Item
                  variant="destructive"
                  class="cursor-pointer gap-2 text-label text-destructive"
                  onclick={() => controller.requestDeleteCredential(credential)}
                >
                  <Ban class="size-3.5" />
                  Revoke
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</McpDetailCard>
