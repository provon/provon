import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const TRACE_MESSAGES_PATH = resolve(__dirname, 'TraceMessages.svelte');
const TOOL_DEFINITIONS_PATH = resolve(__dirname, 'ToolDefinitions.svelte');
const TRACE_METADATA_PATH = resolve(__dirname, 'TraceMetadata.svelte');

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

describe('span detail copy affordances', () => {
  it('uses the shared row affordance for messages, tool definitions, and metadata fields', () => {
    for (const path of [TRACE_MESSAGES_PATH, TOOL_DEFINITIONS_PATH, TRACE_METADATA_PATH]) {
      const src = read(path);
      expect(src).toContain("import DetailRowCopyButton from './DetailRowCopyButton.svelte'");
      expect(src).toContain('<DetailRowCopyButton');
    }
  });

  it('keeps section-level copy-all controls persistent', () => {
    expect(read(TRACE_MESSAGES_PATH)).toContain("onclick={() => copyMessage('all', value)}");
    expect(read(TOOL_DEFINITIONS_PATH)).toContain(
      "onclick={() => copyToolDefinition('all', value)}",
    );
    expect(read(TRACE_METADATA_PATH)).toContain("onclick={() => copyMetadata('all', value)}");
  });
});
