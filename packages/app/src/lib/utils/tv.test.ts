import { describe, expect, it } from 'vitest';
import { tv } from './tv';

const variants = tv({
  base: 'rounded-full text-body',
  variants: {
    variant: {
      default: 'bg-primary text-primary-foreground',
      outline: 'border-border text-foreground',
    },
    size: {
      default: 'h-9 text-body',
      sm: 'h-8 text-label',
    },
  },
  defaultVariants: { variant: 'default', size: 'default' },
});

describe('tv', () => {
  it('keeps the variant text color next to a semantic font-size token', () => {
    // Regression: the variant merger treated `text-body` as a text color and
    // dropped `text-primary-foreground`, rendering primary buttons black-on-black.
    const result = variants({ variant: 'default', size: 'sm' });
    expect(result).toContain('text-primary-foreground');
    expect(result).toContain('text-label');
  });

  it('keeps a color passed through the class prop', () => {
    const result = variants({
      variant: 'outline',
      size: 'default',
      class: 'text-destructive font-medium',
    });
    expect(result).toContain('text-destructive');
    expect(result).not.toContain('text-foreground');
  });
});
