import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./ProjectModelsSection.svelte', import.meta.url), 'utf8');

describe('ProjectModelsSection family count wiring', () => {
  it('maps available counts to the switch prop names', () => {
    // Svelte shorthand {chatAvailableCount} would pass a prop named
    // chatAvailableCount, which ProvidersInventoryPage does not declare.
    expect(source).toContain('chatModelCount={chatAvailableCount}');
    expect(source).toContain('decisionModelCount={decisionAvailableCount}');
    expect(source).not.toMatch(/(?:^|\s)\{chatAvailableCount\}/m);
    expect(source).not.toMatch(/(?:^|\s)\{decisionAvailableCount\}/m);
  });

  it('counts the same available options rendered by the models table', () => {
    expect(source).toContain('chatOptions.filter((option) => option.available !== false)');
    expect(source).toContain('decisionOptions.filter((option) => option.available !== false)');
  });
});
