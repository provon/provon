<script lang="ts" module>
  export type EmptyStateIllustrationKind =
    | 'generic'
    | 'traces'
    | 'findings'
    | 'playground'
    | 'api-keys'
    | 'conversations'
    | 'search'
    | 'routing'
    | 'error';
</script>

<script lang="ts">
  let {
    kind = 'generic',
    class: className = '',
  }: { kind?: EmptyStateIllustrationKind; class?: string } = $props();
</script>

<svg
  viewBox="0 0 160 112"
  fill="none"
  class="h-24 w-36 {className}"
  aria-hidden="true"
  data-empty-state-illustration={kind}
>
  <rect x="22" y="17" width="116" height="78" rx="14" class="fill-muted/45 stroke-border" />
  <circle cx="34" cy="25" r="2" class="fill-primary/45" />
  <circle cx="42" cy="25" r="2" class="fill-muted-foreground/20" />

  {#if kind === 'traces'}
    <path d="M45 69H60L69 48H86L95 62H116" class="stroke-muted-foreground/55" />
    <circle cx="45" cy="69" r="4" class="fill-card stroke-muted-foreground/55" />
    <circle cx="69" cy="48" r="5" class="fill-primary/15 stroke-primary" />
    <circle cx="95" cy="62" r="4" class="fill-card stroke-muted-foreground/55" />
    <circle cx="116" cy="62" r="3" class="fill-primary" />
    <path d="M69 55V76M95 69V76" class="stroke-border" />
  {:else if kind === 'findings'}
    <circle cx="80" cy="62" r="21" class="fill-card stroke-border" />
    <circle cx="80" cy="62" r="13" class="stroke-muted-foreground/35" stroke-dasharray="3 4" />
    <path d="M80 41V47M80 77V83M59 62H65M95 62H101" class="stroke-border" />
    <path d="M73 62L78 67L88 56" class="stroke-primary" stroke-width="2" />
    <path d="M108 42L111 47L116 50L111 53L108 58L105 53L100 50L105 47Z" class="fill-primary/20 stroke-primary" />
  {:else if kind === 'playground'}
    <path
      d="M48 47C48 43.7 50.7 41 54 41H94C97.3 41 100 43.7 100 47V65C100 68.3 97.3 71 94 71H68L57 79V71H54C50.7 71 48 68.3 48 65Z"
      class="fill-card stroke-muted-foreground/45"
    />
    <path d="M60 52H84M60 60H76" class="stroke-border" />
    <path d="M111 44L113.5 49L118 51.5L113.5 54L111 59L108.5 54L104 51.5L108.5 49Z" class="fill-primary/20 stroke-primary" />
  {:else if kind === 'api-keys'}
    <circle cx="67" cy="57" r="12" class="fill-card stroke-primary" />
    <circle cx="67" cy="57" r="4" class="fill-primary/15 stroke-primary" />
    <path d="M78 63L99 76M91 71L96 66M97 75L102 70" class="stroke-muted-foreground/55" stroke-width="2" />
    <path d="M55 74H68" class="stroke-border" stroke-dasharray="3 4" />
  {:else if kind === 'conversations'}
    <path
      d="M43 45C43 41.7 45.7 39 49 39H88C91.3 39 94 41.7 94 45V58C94 61.3 91.3 64 88 64H62L52 71V64H49C45.7 64 43 61.3 43 58Z"
      class="fill-card stroke-muted-foreground/45"
    />
    <path
      d="M72 68C72 65.8 73.8 64 76 64H111C113.2 64 115 65.8 115 68V77C115 79.2 113.2 81 111 81H101L94 86V81H76C73.8 81 72 79.2 72 77Z"
      class="fill-muted/70 stroke-primary/65"
    />
    <path d="M55 50H82M55 57H73M83 71H105M83 76H98" class="stroke-border" />
  {:else if kind === 'search'}
    <circle cx="75" cy="57" r="16" class="fill-card stroke-muted-foreground/50" />
    <path d="M87 69L100 82" class="stroke-primary" stroke-width="2" />
    <path d="M69 57H81M75 51V63" class="stroke-border" />
  {:else if kind === 'routing'}
    <circle cx="56" cy="62" r="5" class="fill-primary/15 stroke-primary" />
    <path d="M42 62H51" class="stroke-primary" />
    <path d="M56 62L76 48" class="stroke-muted-foreground/55" />
    <path d="M56 62L76 76" class="stroke-muted-foreground/55" />
    <path d="M72 48L80 44V52Z" class="fill-muted-foreground/55" />
    <path d="M72 76L80 72V80Z" class="fill-muted-foreground/55" />
    <rect x="82" y="36" width="36" height="24" rx="5" class="fill-card stroke-border" />
    <rect x="82" y="64" width="36" height="24" rx="5" class="fill-card stroke-border" />
    <path d="M92 46H108M92 50H104" class="stroke-border" />
    <path d="M92 74H108M92 78H104" class="stroke-border" />
    <path d="M106 32L108.5 37L113 39.5L108.5 42L106 47L103.5 42L99 39.5L103.5 37Z" class="fill-primary/20 stroke-primary" />
  {:else if kind === 'error'}
    <path d="M80 39L105 80H55Z" class="fill-destructive/10 stroke-destructive/70" />
    <path d="M80 52V65" class="stroke-destructive" stroke-width="2" />
    <circle cx="80" cy="72" r="1.5" class="fill-destructive" />
  {:else}
    <rect x="51" y="45" width="58" height="34" rx="8" class="fill-card stroke-muted-foreground/45" />
    <path d="M62 56H98M62 64H88M62 72H80" class="stroke-border" />
    <path d="M111 40L113.5 45L118 47.5L113.5 50L111 55L108.5 50L104 47.5L108.5 45Z" class="fill-primary/20 stroke-primary" />
  {/if}
</svg>

<style>
  svg :global(path),
  svg :global(rect),
  svg :global(circle) {
    vector-effect: non-scaling-stroke;
  }

  svg :global(path) {
    stroke-linecap: round;
    stroke-linejoin: round;
  }
</style>
