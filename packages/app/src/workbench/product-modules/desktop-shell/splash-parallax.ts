const LOCKUP_WIDTH = 391.7;
const LOCKUP_HEIGHT = 56.7;

export function splashParallax(node: HTMLElement): { destroy(): void } {
  const reflection = node.querySelector('#lockup-reflection');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (!reflection) return { destroy: () => {} };

  const setReflection = (x: number, y: number): void => {
    const cx = LOCKUP_WIDTH * (0.5 + 0.48 * x);
    const cy = LOCKUP_HEIGHT * (0.5 + 0.3 * y);
    reflection.setAttribute(
      'gradientTransform',
      `translate(${cx} ${cy}) scale(${0.48 * LOCKUP_WIDTH} ${1.2 * LOCKUP_HEIGHT})`,
    );
  };

  const reset = (): void => {
    node.removeAttribute('data-reflect');
    node.style.setProperty('--parallax-x', '0px');
    node.style.setProperty('--parallax-y', '0px');
    setReflection(0, 0);
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType !== 'mouse' || reducedMotion.matches) return;
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1));
    const y = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height) * 2 - 1));
    node.style.setProperty('--parallax-x', `${12 * x}px`);
    node.style.setProperty('--parallax-y', `${10 * y}px`);
    node.dataset.reflect = 'true';
    setReflection(x, y);
  };

  node.addEventListener('pointermove', onPointerMove);
  node.addEventListener('pointerleave', reset);
  node.addEventListener('pointercancel', reset);
  reset();

  return {
    destroy() {
      node.removeEventListener('pointermove', onPointerMove);
      node.removeEventListener('pointerleave', reset);
      node.removeEventListener('pointercancel', reset);
    },
  };
}
