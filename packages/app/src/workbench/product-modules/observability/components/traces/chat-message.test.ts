import { describe, expect, it } from 'vitest';
import {
  chatMessagePreview,
  normalizeMessage,
  parseToolDefinitions,
  toolCallContextById,
  toolDefinitionPreview,
  toolParameterDefinitions,
} from './chat-message';

// Environment-neutral fixture paths; test data must not couple to a
// developer's local checkout (enforced by
// scripts/checks/no-local-absolute-paths.ts).
const repoFile = '/workspace/provon/package.json';
const packagesDir = '/workspace/provon/packages';

describe('tool result messages', () => {
  it('preserves the top-level call id when tool content uses GenAI parts', () => {
    expect(
      normalizeMessage({
        role: 'tool',
        tool_call_id: 'read_3_59efb430',
        parts: [{ type: 'text', content: 'README contents' }],
      }).parts,
    ).toEqual([
      {
        kind: 'tool_call_response',
        id: 'read_3_59efb430',
        result: 'README contents',
      },
    ]);
  });

  it('indexes a Tool Call so a later Tool Result can recover its name and arguments', () => {
    const contexts = toolCallContextById([
      {
        role: 'assistant',
        parts: [
          {
            type: 'tool_call',
            id: 'read_4_7af76e21',
            name: 'read',
            arguments: { file_path: repoFile },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'read_4_7af76e21',
        parts: [{ type: 'text', content: 'package contents' }],
      },
    ]);

    expect(contexts.get('read_4_7af76e21')).toEqual({
      id: 'read_4_7af76e21',
      name: 'read',
      args: { file_path: repoFile },
    });
  });
  it('summarizes a Tool Call with its most useful arguments', () => {
    const message = normalizeMessage({
      role: 'assistant',
      parts: [
        {
          type: 'tool_call',
          id: 'bash_5',
          name: 'bash',
          arguments: {
            command: `ls -la ${packagesDir}`,
            description: 'List packages',
          },
        },
      ],
    });

    expect(chatMessagePreview(message)).toBe(
      `bash · command: ls -la ${packagesDir} · description: List packages`,
    );
  });

  it('summarizes a Tool Result with its call arguments and result content', () => {
    const message = normalizeMessage({
      role: 'tool',
      tool_call_id: 'read_4_7af76e21',
      content: `<path>${repoFile}</path>`,
    });

    expect(
      chatMessagePreview(message, {
        id: 'read_4_7af76e21',
        name: 'read',
        args: { file_path: repoFile },
      }),
    ).toBe(`read · file_path: ${repoFile} · result: <path>${repoFile}</path>`);
  });
});

describe('tool definitions', () => {
  it('projects OpenAI function parameters into structured display rows', () => {
    const [tool] = parseToolDefinitions([
      {
        type: 'function',
        function: {
          name: 'generate_video',
          description: 'Generate a video from an image and prompt.',
          parameters: {
            type: 'object',
            required: ['prompt', 'base_image'],
            properties: {
              prompt: {
                type: 'string',
                description: 'Video generation prompt.',
              },
              reference_images: {
                type: 'array',
                description: 'Optional image references.',
                items: { type: 'string' },
              },
              ratio: {
                type: 'string',
                enum: ['16:9', '9:16', 'adaptive'],
                default: 'adaptive',
              },
            },
          },
        },
      },
    ]);

    expect(tool).toBeDefined();
    expect(toolDefinitionPreview(tool!)).toBe(
      'prompt*: string, reference_images: array<string>, ratio: string · Generate a video from an image and prompt.',
    );
    expect(toolParameterDefinitions(tool!)).toEqual([
      {
        name: 'prompt',
        required: true,
        type: 'string',
        description: 'Video generation prompt.',
        itemType: null,
        enumValues: null,
        defaultValue: undefined,
        hasDefault: false,
      },
      {
        name: 'reference_images',
        required: false,
        type: 'array',
        description: 'Optional image references.',
        itemType: 'string',
        enumValues: null,
        defaultValue: undefined,
        hasDefault: false,
      },
      {
        name: 'ratio',
        required: false,
        type: 'string',
        description: null,
        itemType: null,
        enumValues: ['16:9', '9:16', 'adaptive'],
        defaultValue: 'adaptive',
        hasDefault: true,
      },
    ]);
  });

  it('accepts Anthropic-style input_schema definitions', () => {
    const [tool] = parseToolDefinitions([
      {
        name: 'search',
        description: 'Search indexed content.',
        input_schema: {
          type: 'object',
          properties: {
            query: {
              anyOf: [{ type: 'string' }, { type: 'null' }],
            },
          },
        },
      },
    ]);

    expect(toolParameterDefinitions(tool!)[0]).toMatchObject({
      name: 'query',
      type: 'string | null',
    });
  });
});
