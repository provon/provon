<script lang="ts">
  import { onMount, tick } from 'svelte';

  // The two horizontal bars in the mark read like a pair of eyes. Rather than a
  // single canned motion, we keep a small vocabulary of micro-expressions so the
  // mark never feels metronomic: a plain blink, a double blink, a one-eye wink, a
  // sideways glance (saccade), a brief squint, and a wide-eyed "surprise" reserved
  // for clicks. Idle cadence picks from a weighted pool (avoiding immediate
  // repeats); hover replies with a quick, responsive expression; a click gets an
  // immediate, interrupt-capable reaction plus a short synthesised "pop" chirp.
  // Motion and sound are both suppressed for prefers-reduced-motion.

  // Scope the SVG paint-server ids so multiple marks never collide once inlined.
  const uid = $props.id();
  const frameClipId = `pi-frame-clip-${uid}`;
  const gradientId = `pi-gradient-${uid}`;
  const highlightId = `pi-highlight-${uid}`;

  type Motion = 'blink' | 'double' | 'wink' | 'saccade' | 'squint' | 'surprise';

  // Idle pool leans on subtle blinks, with expressive motions as rare accents.
  const ambientPool: { motion: Motion; weight: number }[] = [
    { motion: 'blink', weight: 5 },
    { motion: 'double', weight: 2 },
    { motion: 'saccade', weight: 2 },
    { motion: 'squint', weight: 1 },
    { motion: 'wink', weight: 1 },
  ];
  // Hover reply stays quick and playful — no slow "thinking" expressions.
  const hoverPool: Motion[] = ['blink', 'wink', 'double'];

  let motion = $state<Motion | ''>('');
  let lastMotion: Motion | '' = '';
  let reduced = false;
  let ambientTimer: ReturnType<typeof setTimeout> | undefined;
  let audioCtx: AudioContext | undefined;

  // Synthesise a short, upward "pop" chirp to mirror the eyes popping open —
  // generated in-code so we ship no audio asset. Kept quiet and brief so it reads
  // as a UI accent, not a notification. Any failure is non-fatal: sound is garnish.
  function playPop(): void {
    try {
      const Ctor = window.AudioContext ?? (window as unknown as {
        webkitAudioContext?: typeof AudioContext;
      }).webkitAudioContext;
      if (!Ctor) return;
      audioCtx ??= new Ctor();
      // Must be resumed from within the user gesture (autoplay policies).
      void audioCtx.resume();

      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();

      osc.type = 'sine';
      // Pitch rises 520 → 880 Hz, echoing the wide-eyed lift.
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.09);

      // Fast attack, gentle exponential decay to ~160ms.
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.12, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);

      osc.connect(gain).connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.18);
    } catch {
      // Ignore: audio is a non-essential flourish.
    }
  }

  function pickWeighted(): Motion {
    const total = ambientPool.reduce((sum, item) => sum + item.weight, 0);
    let roll = Math.random() * total;
    for (const item of ambientPool) {
      roll -= item.weight;
      if (roll <= 0) return item.motion;
    }
    return 'blink';
  }

  function play(next: Motion, force = false): void {
    if (reduced) return;
    // Idle/hover never interrupt an in-flight expression (that reads as a
    // stutter); a click is an intentional act, so it takes over immediately.
    if (motion !== '' && !force) return;
    motion = next;
    lastMotion = next;
  }

  function playAmbient(): void {
    let next = pickWeighted();
    // Avoid replaying the same idle expression back-to-back for variety.
    if (next === lastMotion) next = pickWeighted();
    play(next);
  }

  function playHover(): void {
    play(hoverPool[Math.floor(Math.random() * hoverPool.length)]);
  }

  async function playClick(): Promise<void> {
    if (reduced) return;
    playPop();
    // Restart cleanly so rapid repeated clicks each land their own reaction.
    if (motion === 'surprise') {
      motion = '';
      await tick();
    }
    play('surprise', true);
  }

  function scheduleAmbient(): void {
    if (reduced) return;
    // 5–9s randomised cadence avoids a metronomic, robotic feel.
    const delay = 5000 + Math.random() * 4000;
    ambientTimer = setTimeout(() => {
      playAmbient();
      scheduleAmbient();
    }, delay);
  }

  function stopAmbient(): void {
    if (ambientTimer) {
      clearTimeout(ambientTimer);
      ambientTimer = undefined;
    }
  }

  onMount(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    reduced = mq.matches;

    const onChange = (): void => {
      reduced = mq.matches;
      if (reduced) {
        stopAmbient();
        motion = '';
      } else if (!ambientTimer) {
        scheduleAmbient();
      }
    };

    mq.addEventListener('change', onChange);
    scheduleAmbient();

    return () => {
      mq.removeEventListener('change', onChange);
      stopAmbient();
      void audioCtx?.close();
    };
  });
</script>

<svg
  xmlns="http://www.w3.org/2000/svg"
  viewBox="0 0 512 512"
  class="brand-mark"
  data-motion={motion}
  aria-hidden="true"
  focusable="false"
  role="presentation"
  onmouseenter={playHover}
  onpointerdown={playClick}
  onanimationend={() => (motion = '')}
>
  <defs>
    <clipPath id={frameClipId}>
      <path
        d="M148 104h260v44H148zM104 148h44v216h-44zM364 148h44v216h-44zM104 364h260v44H104z"
      />
    </clipPath>
    <linearGradient id={gradientId} x1="104" y1="84" x2="408" y2="428" gradientUnits="userSpaceOnUse">
      <stop stop-color="#34D399" />
      <stop offset=".48" stop-color="#10B981" />
      <stop offset="1" stop-color="#047857" />
    </linearGradient>
    <radialGradient
      id={highlightId}
      cx="0"
      cy="0"
      r="1"
      gradientUnits="userSpaceOnUse"
      gradientTransform="translate(188 128) rotate(49.3987) scale(344.139 305.894)"
    >
      <stop stop-color="#ECFDF5" />
      <stop offset=".36" stop-color="#A7F3D0" stop-opacity=".38" />
      <stop offset="1" stop-color="#047857" stop-opacity="0" />
    </radialGradient>
  </defs>

  <!-- Frame: top bar, left/right verticals, bottom bar -->
  <g clip-path={`url(#${frameClipId})`}>
    <rect width="512" height="512" fill={`url(#${gradientId})`} />
    <rect width="512" height="512" fill={`url(#${highlightId})`} fill-opacity=".36" />
  </g>

  <!-- Eyes: the two horizontal bars, rendered as individually animatable groups -->
  <g class="pi-eye pi-eye--left">
    <rect x="48" y="234" width="170" height="44" fill={`url(#${gradientId})`} />
    <rect x="48" y="234" width="170" height="44" fill={`url(#${highlightId})`} fill-opacity=".36" />
  </g>
  <g class="pi-eye pi-eye--right">
    <rect x="294" y="234" width="170" height="44" fill={`url(#${gradientId})`} />
    <rect x="294" y="234" width="170" height="44" fill={`url(#${highlightId})`} fill-opacity=".36" />
  </g>
</svg>

<style>
  .brand-mark {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .pi-eye {
    /* Scale/translate each eye around its own centre so it reads as an eyelid. */
    transform-box: fill-box;
    transform-origin: center;
  }

  /* Blink: both lids drop and lift. */
  .brand-mark[data-motion='blink'] .pi-eye {
    animation: pi-blink 240ms ease-in-out;
  }

  /* Double blink: two quick lid drops in one beat. */
  .brand-mark[data-motion='double'] .pi-eye {
    animation: pi-double 460ms ease-in-out;
  }

  /* Wink: only the right eye closes. */
  .brand-mark[data-motion='wink'] .pi-eye--right {
    animation: pi-blink 260ms ease-in-out;
  }

  /* Saccade: both eyes glance left, then right, then recentre. */
  .brand-mark[data-motion='saccade'] .pi-eye {
    animation: pi-saccade 640ms ease-in-out;
  }

  /* Squint: lids narrow and hold briefly, like focusing. */
  .brand-mark[data-motion='squint'] .pi-eye {
    animation: pi-squint 560ms ease-in-out;
  }

  /* Surprise: reserved for clicks — eyes pop wide, then settle with a small
     overshoot for a springy, tactile "pressed" feel. */
  .brand-mark[data-motion='surprise'] .pi-eye {
    animation: pi-surprise 420ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  @keyframes pi-blink {
    0% {
      transform: scaleY(1);
    }
    40%,
    60% {
      transform: scaleY(0.08);
    }
    100% {
      transform: scaleY(1);
    }
  }

  @keyframes pi-double {
    0%,
    100% {
      transform: scaleY(1);
    }
    15%,
    40% {
      transform: scaleY(0.08);
    }
    27% {
      transform: scaleY(0.9);
    }
  }

  @keyframes pi-saccade {
    0%,
    100% {
      transform: translateX(0);
    }
    25%,
    40% {
      transform: translateX(-26px);
    }
    65%,
    80% {
      transform: translateX(26px);
    }
  }

  @keyframes pi-squint {
    0%,
    100% {
      transform: scaleY(1);
    }
    30%,
    70% {
      transform: scaleY(0.45);
    }
  }

  @keyframes pi-surprise {
    0% {
      transform: scaleY(1);
    }
    35% {
      transform: scaleY(1.42);
    }
    100% {
      transform: scaleY(1);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .brand-mark[data-motion] .pi-eye {
      animation: none;
    }
  }
</style>
