<script lang="ts">
  import { isIconAsset, type IconSource } from './icon-source';

  let { icon, class: className = '' }: { icon: IconSource; class?: string } = $props();
</script>

{#if isIconAsset(icon)}
  {#if icon.mode === 'mask'}
    <span
      aria-hidden="true"
      class={`inline-block shrink-0 bg-current ${className}`}
      style={`mask: url(${icon.href}) center / contain no-repeat; -webkit-mask: url(${icon.href}) center / contain no-repeat;`}
    ></span>
  {:else}
    <img src={icon.href} alt="" aria-hidden="true" class={`shrink-0 object-contain ${className}`} />
  {/if}
{:else}
  {@const IconComponent = icon}
  <IconComponent class={className} />
{/if}
