import { createTV } from 'tailwind-variants';

/**
 * Semantic font-size tokens from app.css. Tailwind exposes them as
 * `text-<token>` utilities; the variant merger must classify them as font
 * sizes, otherwise it treats e.g. `text-body` as a text color and drops the
 * variant's `text-primary-foreground`.
 */
export const SEMANTIC_TEXT_TOKENS = [
  'micro',
  'caption',
  'label',
  'body',
  'control',
  'subhead',
  'title',
  'title-lg',
  'heading',
  'panel-title',
  'section-title',
  'display',
  'metric',
];

/** Variant helper configured with the Workbench font-size tokens. */
export const tv = createTV({
  twMergeConfig: {
    extend: {
      classGroups: {
        'font-size': SEMANTIC_TEXT_TOKENS.map((token) => `text-${token}`),
      },
    },
  },
});
