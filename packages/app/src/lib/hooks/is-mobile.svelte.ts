import { onMount } from 'svelte';

/**
 * Reactive viewport state that tracks whether the current viewport is below
 * the Tailwind `md` breakpoint (768px). The sidebar primitives use it to
 * decide between the persistent desktop sidebar and the mobile sheet.
 */
export class IsMobile {
  #mediaQuery: MediaQueryList | undefined;

  current = $state(false);

  constructor() {
    onMount(() => {
      this.#mediaQuery = window.matchMedia('(min-width: 768px)');
      this.current = !this.#mediaQuery.matches;

      const handleChange = (event: MediaQueryListEvent): void => {
        this.current = !event.matches;
      };

      this.#mediaQuery.addEventListener('change', handleChange);
      return () => this.#mediaQuery?.removeEventListener('change', handleChange);
    });
  }
}
