const splash = document.querySelector('.splash');
const reflection = document.getElementById('lockup-reflection');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const LOCKUP_WIDTH = 391.7;
const LOCKUP_HEIGHT = 56.7;

function setReflection(x, y) {
  const cx = LOCKUP_WIDTH * (0.5 + 0.48 * x);
  const cy = LOCKUP_HEIGHT * (0.5 + 0.3 * y);
  reflection.setAttribute(
    'gradientTransform',
    `translate(${cx} ${cy}) scale(${0.48 * LOCKUP_WIDTH} ${1.2 * LOCKUP_HEIGHT})`,
  );
}

function reset() {
  splash.removeAttribute('data-reflect');
  splash.style.setProperty('--parallax-x', '0px');
  splash.style.setProperty('--parallax-y', '0px');
  setReflection(0, 0);
}

splash.addEventListener('pointermove', (event) => {
  if (event.pointerType !== 'mouse' || reducedMotion.matches) return;
  const rect = splash.getBoundingClientRect();
  const x = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1));
  const y = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height) * 2 - 1));
  splash.style.setProperty('--parallax-x', `${12 * x}px`);
  splash.style.setProperty('--parallax-y', `${10 * y}px`);
  splash.dataset.reflect = 'true';
  setReflection(x, y);
});

splash.addEventListener('pointerleave', reset);
splash.addEventListener('pointercancel', reset);
