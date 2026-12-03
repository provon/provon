import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';
import { SEMANTIC_TEXT_TOKENS } from './tv';

// The design system defines semantic font-size tokens (see app.css `@theme`),
// which Tailwind exposes as `text-<token>` utilities. tailwind-merge does not
// know these tokens, so it misclassifies e.g. `text-label` as a text-color
// utility and lets it clobber a variant's `text-primary-foreground`. Register
// the tokens in the font-size group so size and color no longer collide.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': SEMANTIC_TEXT_TOKENS.map((token) => `text-${token}`),
    },
  },
});

/** Merge conditional class values, resolving Tailwind conflicts. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
