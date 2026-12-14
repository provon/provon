import { describe, expect, it } from 'vitest';
import {
  CHAT_MODEL_ENDPOINT_TYPES,
  intersectEndpointSupport,
  modelCategoryEndpointTypes,
  modelFamilyEndpointTypes,
} from './model-endpoint-scope.js';

describe('modelCategoryEndpointTypes', () => {
  it('maps text and unknown categories to every chat protocol', () => {
    expect(modelCategoryEndpointTypes('text')).toEqual([...CHAT_MODEL_ENDPOINT_TYPES]);
    expect(modelCategoryEndpointTypes(undefined)).toEqual([...CHAT_MODEL_ENDPOINT_TYPES]);
  });

  it('maps capability categories to their endpoint families', () => {
    expect(modelCategoryEndpointTypes('embeddings')).toEqual(['embeddings']);
    expect(modelCategoryEndpointTypes('rerank')).toEqual(['rerank']);
    expect(modelCategoryEndpointTypes('decision')).toEqual(['decisions']);
    expect(modelCategoryEndpointTypes('tts')).toEqual(['audio-speech']);
    expect(modelCategoryEndpointTypes('image')).toEqual([
      'image-generations',
      'image-edits',
      'image-variations',
    ]);
  });
});

describe('modelFamilyEndpointTypes', () => {
  it('returns the full chat protocol set without provider metadata', () => {
    expect(modelFamilyEndpointTypes('chat')).toEqual(['chat-completions', 'responses', 'messages']);
    expect(modelFamilyEndpointTypes('chat', undefined)).toEqual([
      'chat-completions',
      'responses',
      'messages',
    ]);
  });

  it('intersects chat protocols with the provider driver capabilities', () => {
    expect(
      modelFamilyEndpointTypes('chat', ['chat-completions', 'responses', 'embeddings']),
    ).toEqual(['chat-completions', 'responses']);
    expect(modelFamilyEndpointTypes('chat', ['chat-completions', 'responses', 'messages'])).toEqual(
      ['chat-completions', 'responses', 'messages'],
    );
  });

  it('returns decisions for the decision family and intersects support', () => {
    expect(modelFamilyEndpointTypes('decision', ['decisions'])).toEqual(['decisions']);
    expect(modelFamilyEndpointTypes('decision')).toEqual(['decisions']);
  });
});

describe('intersectEndpointSupport', () => {
  it('returns canonical scope unchanged when support is unknown or empty', () => {
    expect(intersectEndpointSupport(['a' as never], null)).toEqual(['a']);
    expect(intersectEndpointSupport(['a' as never], [])).toEqual(['a']);
  });

  it('falls back to the canonical scope when nothing matches so no wildcard is written', () => {
    expect(intersectEndpointSupport(['chat-completions'], ['embeddings'])).toEqual([
      'chat-completions',
    ]);
  });
});
