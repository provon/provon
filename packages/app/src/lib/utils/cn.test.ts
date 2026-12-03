import { describe, expect, it } from 'vitest';
import { cn } from './cn';

describe('cn', () => {
  it('keeps a variant text color when a semantic font-size token is added', () => {
    // Regression: `text-label` was misclassified as a text-color utility by
    // tailwind-merge and clobbered the button variant's `text-primary-foreground`.
    const result = cn('bg-primary text-primary-foreground', 'text-label font-medium');
    expect(result).toContain('text-primary-foreground');
    expect(result).toContain('text-label');
  });

  it('still deduplicates conflicting semantic font sizes', () => {
    const result = cn('text-body', 'text-label');
    expect(result).toBe('text-label');
  });

  it('does not treat semantic font-size tokens as colors', () => {
    // A real color utility must still win over an inherited variant color.
    const result = cn('text-primary-foreground', 'text-foreground text-caption');
    expect(result).toContain('text-foreground');
    expect(result).toContain('text-caption');
    expect(result).not.toContain('text-primary-foreground');
  });
});
