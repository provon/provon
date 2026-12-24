<script lang="ts">
  import { splashParallax } from '../../splash-parallax';
</script>

<svelte:head>
  <title>Provon</title>
</svelte:head>

<div class="drag-band" data-window-drag aria-hidden="true"></div>
<main class="splash" aria-label="Provon" use:splashParallax>
  <div class="orbital-field" aria-hidden="true">
    <img
      class="orbital-art"
      src="/images/startup-background.webp"
      alt=""
      draggable="false"
    />
    <div class="orbital-meteors">
      <span></span>
      <span></span>
      <span></span>
      <span></span>
      <span></span>
      <span></span>
      <span></span>
    </div>
  </div>
  <div class="wordmark wordmark--reflection">
    <svg
      class="lockup"
      viewBox="0 0 391.7 56.7"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-labelledby="provon-lockup-title"
      focusable="false"
    >
      <title id="provon-lockup-title">Provon</title>
      <defs>
        <radialGradient
          id="lockup-reflection"
          gradientUnits="userSpaceOnUse"
          cx="0"
          cy="0"
          r="1"
          gradientTransform="translate(195.85 28.35) scale(188.016 68.04)"
        >
          <stop offset="0" stop-color="#61b1e6" stop-opacity=".85" />
          <stop offset=".32" stop-color="#9fd3f6" stop-opacity=".6" />
          <stop offset=".58" stop-color="#dbedfa" stop-opacity=".2" />
          <stop offset=".82" stop-color="#dbedfa" stop-opacity="0" />
        </radialGradient>
        <mask id="lockup-shine-mask">
          <g transform="translate(-8.1 -14.85) scale(.16875)" shape-rendering="crispEdges">
            <rect class="mark-frame" x="124" y="124" width="264" height="264" fill="none" stroke="#fff" stroke-width="48" stroke-linejoin="miter" stroke-linecap="butt" stroke-dasharray="480 48" stroke-dashoffset="-24" />
            <rect x="48" y="232" width="168" height="48" fill="#fff" />
            <rect x="296" y="232" width="168" height="48" fill="#fff" />
          </g>
          <g transform="translate(108.2 0) scale(8.1)" fill="#fff" shape-rendering="crispEdges">
            <path d="M0 0h1v1h-1z M1 0h1v1h-1z M2 0h1v1h-1z M3 0h1v1h-1z M0 1h1v1h-1z M4 1h1v1h-1z M0 2h1v1h-1z M4 2h1v1h-1z M0 3h1v1h-1z M1 3h1v1h-1z M2 3h1v1h-1z M3 3h1v1h-1z M0 4h1v1h-1z M0 5h1v1h-1z M0 6h1v1h-1z" />
            <path d="M6 0h1v1h-1z M7 0h1v1h-1z M8 0h1v1h-1z M9 0h1v1h-1z M6 1h1v1h-1z M10 1h1v1h-1z M6 2h1v1h-1z M10 2h1v1h-1z M6 3h1v1h-1z M7 3h1v1h-1z M8 3h1v1h-1z M9 3h1v1h-1z M6 4h1v1h-1z M8 4h1v1h-1z M6 5h1v1h-1z M9 5h1v1h-1z M6 6h1v1h-1z M10 6h1v1h-1z" />
            <path d="M13 0h1v1h-1z M14 0h1v1h-1z M15 0h1v1h-1z M12 1h1v1h-1z M16 1h1v1h-1z M12 2h1v1h-1z M16 2h1v1h-1z M12 3h1v1h-1z M16 3h1v1h-1z M12 4h1v1h-1z M16 4h1v1h-1z M12 5h1v1h-1z M16 5h1v1h-1z M13 6h1v1h-1z M14 6h1v1h-1z M15 6h1v1h-1z" />
            <path d="M18 0h1v1h-1z M22 0h1v1h-1z M18 1h1v1h-1z M22 1h1v1h-1z M18 2h1v1h-1z M22 2h1v1h-1z M18 3h1v1h-1z M22 3h1v1h-1z M18 4h1v1h-1z M22 4h1v1h-1z M19 5h1v1h-1z M21 5h1v1h-1z M20 6h1v1h-1z" />
            <path d="M25 0h1v1h-1z M26 0h1v1h-1z M27 0h1v1h-1z M24 1h1v1h-1z M28 1h1v1h-1z M24 2h1v1h-1z M28 2h1v1h-1z M24 3h1v1h-1z M28 3h1v1h-1z M24 4h1v1h-1z M28 4h1v1h-1z M24 5h1v1h-1z M28 5h1v1h-1z M25 6h1v1h-1z M26 6h1v1h-1z M27 6h1v1h-1z" />
            <path d="M30 0h1v1h-1z M34 0h1v1h-1z M30 1h1v1h-1z M31 1h1v1h-1z M34 1h1v1h-1z M30 2h1v1h-1z M32 2h1v1h-1z M34 2h1v1h-1z M30 3h1v1h-1z M33 3h1v1h-1z M34 3h1v1h-1z M30 4h1v1h-1z M34 4h1v1h-1z M30 5h1v1h-1z M34 5h1v1h-1z M30 6h1v1h-1z M34 6h1v1h-1z" />
          </g>
        </mask>
      </defs>
      <g transform="translate(-8.1 -14.85) scale(.16875)" shape-rendering="crispEdges">
        <rect class="mark-frame" x="124" y="124" width="264" height="264" fill="none" stroke="#fff" stroke-width="48" stroke-linejoin="miter" stroke-linecap="butt" stroke-dasharray="480 48" stroke-dashoffset="-24" />
        <rect x="48" y="232" width="168" height="48" fill="#fff" />
        <rect x="296" y="232" width="168" height="48" fill="#fff" />
      </g>
      <g transform="translate(108.2 0) scale(8.1)" fill="#fff" shape-rendering="crispEdges">
        <path d="M0 0h1v1h-1z M1 0h1v1h-1z M2 0h1v1h-1z M3 0h1v1h-1z M0 1h1v1h-1z M4 1h1v1h-1z M0 2h1v1h-1z M4 2h1v1h-1z M0 3h1v1h-1z M1 3h1v1h-1z M2 3h1v1h-1z M3 3h1v1h-1z M0 4h1v1h-1z M0 5h1v1h-1z M0 6h1v1h-1z" />
        <path d="M6 0h1v1h-1z M7 0h1v1h-1z M8 0h1v1h-1z M9 0h1v1h-1z M6 1h1v1h-1z M10 1h1v1h-1z M6 2h1v1h-1z M10 2h1v1h-1z M6 3h1v1h-1z M7 3h1v1h-1z M8 3h1v1h-1z M9 3h1v1h-1z M6 4h1v1h-1z M8 4h1v1h-1z M6 5h1v1h-1z M9 5h1v1h-1z M6 6h1v1h-1z M10 6h1v1h-1z" />
        <path d="M13 0h1v1h-1z M14 0h1v1h-1z M15 0h1v1h-1z M12 1h1v1h-1z M16 1h1v1h-1z M12 2h1v1h-1z M16 2h1v1h-1z M12 3h1v1h-1z M16 3h1v1h-1z M12 4h1v1h-1z M16 4h1v1h-1z M12 5h1v1h-1z M16 5h1v1h-1z M13 6h1v1h-1z M14 6h1v1h-1z M15 6h1v1h-1z" />
        <path d="M18 0h1v1h-1z M22 0h1v1h-1z M18 1h1v1h-1z M22 1h1v1h-1z M18 2h1v1h-1z M22 2h1v1h-1z M18 3h1v1h-1z M22 3h1v1h-1z M18 4h1v1h-1z M22 4h1v1h-1z M19 5h1v1h-1z M21 5h1v1h-1z M20 6h1v1h-1z" />
        <path d="M25 0h1v1h-1z M26 0h1v1h-1z M27 0h1v1h-1z M24 1h1v1h-1z M28 1h1v1h-1z M24 2h1v1h-1z M28 2h1v1h-1z M24 3h1v1h-1z M28 3h1v1h-1z M24 4h1v1h-1z M28 4h1v1h-1z M24 5h1v1h-1z M28 5h1v1h-1z M25 6h1v1h-1z M26 6h1v1h-1z M27 6h1v1h-1z" />
        <path d="M30 0h1v1h-1z M34 0h1v1h-1z M30 1h1v1h-1z M31 1h1v1h-1z M34 1h1v1h-1z M30 2h1v1h-1z M32 2h1v1h-1z M34 2h1v1h-1z M30 3h1v1h-1z M33 3h1v1h-1z M34 3h1v1h-1z M30 4h1v1h-1z M34 4h1v1h-1z M30 5h1v1h-1z M34 5h1v1h-1z M30 6h1v1h-1z M34 6h1v1h-1z" />
      </g>
      <g class="lockup-shine" aria-hidden="true" mask="url(#lockup-shine-mask)">
        <rect width="391.7" height="56.7" fill="url(#lockup-reflection)" />
      </g>
    </svg>
  </div>
</main>

<style>
  :global(html, body) {
    height: 100%;
    margin: 0;
    overflow: hidden;
    background: #09090c;
  }

  .drag-band {
    display: none;
  }

  :global(html[data-platform]) .drag-band {
    display: block;
    position: fixed;
    inset: 0 0 auto;
    z-index: var(--z-overlay);
    height: var(--provon-titlebar-height, 44px);
    -webkit-app-region: drag;
  }

  :global(html[data-platform][data-fullscreen]) .drag-band {
    display: none;
  }

  .splash {
    position: fixed;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    background: #09090c;
    color: #ffffff;
  }

  .splash:after {
    content: '';
    pointer-events: none;
    background:
      linear-gradient(#09090c1f, #0000 50%, #09090c1f),
      radial-gradient(#0000 55%, #09090c4d 100%);
    position: absolute;
    inset: 0;
  }

  .orbital-field {
    pointer-events: none;
    position: absolute;
    inset: 0;
    overflow: hidden;
  }

  .orbital-art {
    object-fit: cover;
    object-position: center;
    -webkit-user-select: none;
    user-select: none;
    width: 100%;
    height: 100%;
    position: absolute;
    inset: 0;
  }

  .orbital-meteors {
    z-index: 1;
    pointer-events: none;
    position: absolute;
    inset: 0;
  }

  .orbital-meteors span {
    opacity: 0;
    filter: drop-shadow(0 0 3px #b4d2ff73);
    background: linear-gradient(90deg, #0000, #cde1ff40 55%, #edf4ff);
    border-radius: 50%;
    width: 100px;
    height: 1px;
    animation: 14s linear infinite orbital-meteor;
    position: absolute;
    top: 3%;
    left: -18%;
    transform: rotate(34deg);
  }

  .orbital-meteors span:after {
    content: '';
    background: #fff;
    border-radius: 50%;
    width: 3px;
    height: 3px;
    position: absolute;
    top: -1px;
    right: 0;
    box-shadow: 0 0 6px #d2e6ffb3;
  }

  .orbital-meteors span:nth-child(2) {
    width: 66px;
    animation-duration: 19s;
    animation-delay: -5s;
    top: -8%;
    left: 26%;
  }

  .orbital-meteors span:nth-child(3) {
    width: 80px;
    animation-duration: 23s;
    animation-delay: -10s;
    top: 34%;
    left: -24%;
  }

  .orbital-meteors span:nth-child(4) {
    width: 58px;
    animation-duration: 17s;
    animation-delay: -7s;
    top: -6%;
    left: 56%;
  }

  .orbital-meteors span:nth-child(5) {
    width: 74px;
    animation-duration: 21s;
    animation-delay: -3s;
    top: 63%;
    left: -20%;
  }

  .orbital-meteors span:nth-child(6) {
    width: 54px;
    animation-duration: 25s;
    animation-delay: -16s;
    top: 29%;
    left: 39%;
  }

  .orbital-meteors span:nth-child(7) {
    width: 86px;
    animation-duration: 18s;
    animation-delay: -12s;
    top: 54%;
    left: 12%;
  }

  @keyframes orbital-meteor {
    0%,
    2% {
      opacity: 0;
      transform: translate(0, 0) rotate(34deg);
    }
    3% {
      opacity: 0.65;
    }
    9% {
      opacity: 0.45;
    }
    12%,
    to {
      opacity: 0;
      transform: translate(510px, 344px) rotate(34deg);
    }
  }

  .wordmark {
    z-index: 1;
    pointer-events: none;
    color: #ffffff;
    width: 66%;
    max-width: 381px;
    display: flex;
    position: relative;
  }

  .lockup {
    display: block;
    width: 100%;
    height: auto;
  }

  .lockup-shine {
    opacity: 0;
    transition: opacity 0.65s;
  }

  .splash:global([data-reflect]) .lockup-shine {
    opacity: 0.72;
  }

  .splash:global([data-reflect]) .wordmark--reflection {
    filter: drop-shadow(0 0 5px #93cffb2e);
  }

  .mark-frame {
    animation: mark-snake 4s cubic-bezier(0.45, 0, 0.55, 1) infinite;
  }

  @keyframes mark-snake {
    0% {
      stroke-dashoffset: -24;
    }
    35% {
      stroke-dashoffset: -288;
    }
    50% {
      stroke-dashoffset: -288;
    }
    85% {
      stroke-dashoffset: -552;
    }
    100% {
      stroke-dashoffset: -552;
    }
  }

  @media (hover: hover) and (pointer: fine) {
    .splash .orbital-field {
      transform: translate3d(
        calc(var(--parallax-x, 0px) * -0.65),
        calc(var(--parallax-y, 0px) * -0.65),
        0
      );
      transition:
        transform 0.45s cubic-bezier(0.22, 0.61, 0.36, 1),
        filter 0.6s;
      inset: -18px;
    }

    .splash .wordmark {
      transform: translate3d(var(--parallax-x, 0px), var(--parallax-y, 0px), 0);
      transition:
        transform 0.45s cubic-bezier(0.22, 0.61, 0.36, 1),
        filter 0.6s;
    }

    .splash:hover .orbital-field {
      filter: brightness(1.18);
    }

    .splash:hover .wordmark {
      filter: drop-shadow(0 0 12px #ffffff38);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .splash .orbital-field,
    .splash .wordmark {
      transform: none !important;
    }

    .orbital-meteors {
      display: none;
    }

    .mark-frame {
      animation: none;
    }
  }
</style>
