<script lang="ts">
  import { Skeleton } from '$lib/components/ui/skeleton';

  let {
    hasSidebar = true,
    rows = 4,
    cols = 4,
  } = $props<{
    hasSidebar?: boolean;
    rows?: number;
    cols?: number;
  }>();
</script>

<div class="flex h-full min-h-0 flex-row bg-card animate-pulse">
  {#if hasSidebar}
    <!-- Sidebar Skeleton -->
    <div class="hidden w-[240px] shrink-0 flex-col gap-6 border-r border-border bg-muted/10 p-4 lg:flex">
      <Skeleton class="h-4 w-20" />
      <div class="space-y-4">
        {#each Array(3) as _}
          <div class="space-y-2">
            <Skeleton class="h-3 w-16" />
            <Skeleton class="h-8 w-full rounded-md" />
          </div>
        {/each}
      </div>
    </div>
  {/if}
  
  <!-- Table Grid Skeleton -->
  <div class="flex-1 p-6 space-y-6">
    <!-- Toolbar Skeleton -->
    <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between pb-2 border-b">
      <div class="flex flex-1 max-w-md gap-2">
        <Skeleton class="h-8 flex-1 rounded-md" />
        <Skeleton class="h-8 w-24 rounded-md" />
      </div>
      <Skeleton class="h-8 w-28 rounded-md" />
    </div>

    <!-- Table Skeleton -->
    <div class="border border-border rounded-lg shadow-none overflow-hidden bg-card">
      <div class="border-b border-border bg-muted/20 p-4 flex gap-4">
        {#each Array(cols) as _, i}
          <div class="flex-1" style:max-width={i === cols - 1 ? 'none' : '120px'}>
            <Skeleton class="h-4 w-2/3" />
          </div>
        {/each}
      </div>
      <div class="divide-y divide-border/60">
        {#each Array(rows) as _}
          <div class="p-4 flex gap-4 items-center">
            {#each Array(cols) as _, i}
              <div class="flex-1" style:max-width={i === cols - 1 ? 'none' : '120px'}>
                <Skeleton class="h-4 w-4/5" />
              </div>
            {/each}
          </div>
        {/each}
      </div>
    </div>
  </div>
</div>
