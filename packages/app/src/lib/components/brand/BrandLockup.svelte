<script lang="ts">
  import BrandMark from './BrandMark.svelte';
  import BrandWordmark from './BrandWordmark.svelte';

  // Horizontal Provon identity lockup (animated mark + pixel wordmark).
  // Shared by the auth mobile header and the utility auth card pages so brand
  // presentation stays consistent wherever the split-panel isn't shown.
  let { class: className = '' } = $props<{ class?: string }>();
</script>

<div class={`brand-lockup ${className}`}>
  <span class="brand-lockup-mark"><BrandMark /></span>
  <span class="brand-lockup-wordmark"><BrandWordmark /></span>
</div>

<style>
  .brand-lockup {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    color: var(--foreground);
  }

  .brand-lockup-mark {
    display: block;
    width: 28px;
    height: 28px;
    flex: 0 0 auto;
  }

  .brand-lockup-wordmark {
    display: block;
    width: 62px;
  }
</style>
