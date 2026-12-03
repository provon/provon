<script lang="ts">
  // The pixel "PROVON" wordmark, extracted so the auth split panel, the mobile
  // brand header, and the utility card pages all render one source of truth.
  // Scales fluidly: width comes from the parent, height follows the 35:7 ratio.
  let { class: className = '' } = $props<{ class?: string }>();
</script>

<svg class={`brand-wordmark ${className}`} viewBox="0 0 35 7" aria-hidden="true" focusable="false">
  <path d="M0 0h1v1h-1z M1 0h1v1h-1z M2 0h1v1h-1z M3 0h1v1h-1z M0 1h1v1h-1z M4 1h1v1h-1z M0 2h1v1h-1z M4 2h1v1h-1z M0 3h1v1h-1z M1 3h1v1h-1z M2 3h1v1h-1z M3 3h1v1h-1z M0 4h1v1h-1z M0 5h1v1h-1z M0 6h1v1h-1z" />
  <path d="M6 0h1v1h-1z M7 0h1v1h-1z M8 0h1v1h-1z M9 0h1v1h-1z M6 1h1v1h-1z M10 1h1v1h-1z M6 2h1v1h-1z M10 2h1v1h-1z M6 3h1v1h-1z M7 3h1v1h-1z M8 3h1v1h-1z M9 3h1v1h-1z M6 4h1v1h-1z M8 4h1v1h-1z M6 5h1v1h-1z M9 5h1v1h-1z M6 6h1v1h-1z M10 6h1v1h-1z" />
  <path d="M13 0h1v1h-1z M14 0h1v1h-1z M15 0h1v1h-1z M12 1h1v1h-1z M16 1h1v1h-1z M12 2h1v1h-1z M16 2h1v1h-1z M12 3h1v1h-1z M16 3h1v1h-1z M12 4h1v1h-1z M16 4h1v1h-1z M12 5h1v1h-1z M16 5h1v1h-1z M13 6h1v1h-1z M14 6h1v1h-1z M15 6h1v1h-1z" />
  <path d="M18 0h1v1h-1z M22 0h1v1h-1z M18 1h1v1h-1z M22 1h1v1h-1z M18 2h1v1h-1z M22 2h1v1h-1z M18 3h1v1h-1z M22 3h1v1h-1z M18 4h1v1h-1z M22 4h1v1h-1z M19 5h1v1h-1z M21 5h1v1h-1z M20 6h1v1h-1z" />
  <path d="M25 0h1v1h-1z M26 0h1v1h-1z M27 0h1v1h-1z M24 1h1v1h-1z M28 1h1v1h-1z M24 2h1v1h-1z M28 2h1v1h-1z M24 3h1v1h-1z M28 3h1v1h-1z M24 4h1v1h-1z M28 4h1v1h-1z M24 5h1v1h-1z M28 5h1v1h-1z M25 6h1v1h-1z M26 6h1v1h-1z M27 6h1v1h-1z" />
  <path d="M30 0h1v1h-1z M34 0h1v1h-1z M30 1h1v1h-1z M31 1h1v1h-1z M34 1h1v1h-1z M30 2h1v1h-1z M32 2h1v1h-1z M34 2h1v1h-1z M30 3h1v1h-1z M33 3h1v1h-1z M34 3h1v1h-1z M30 4h1v1h-1z M34 4h1v1h-1z M30 5h1v1h-1z M34 5h1v1h-1z M30 6h1v1h-1z M34 6h1v1h-1z" />
</svg>

<style>
  .brand-wordmark {
    display: block;
    width: 100%;
    height: auto;
    fill: currentColor;
    image-rendering: pixelated;
    shape-rendering: crispEdges;
  }
</style>
