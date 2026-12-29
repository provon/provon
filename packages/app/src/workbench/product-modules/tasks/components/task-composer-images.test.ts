import { describe, expect, it } from 'vitest';
import { clipboardImageFiles } from './task-composer-images.svelte';

function transfer(input: {
  items?: { kind: string; type: string; file: File | null }[];
  files?: File[];
}): DataTransfer {
  return {
    items: (input.items ?? []).map((entry) => ({
      kind: entry.kind,
      type: entry.type,
      getAsFile: () => entry.file,
    })),
    files: input.files ?? [],
  } as unknown as DataTransfer;
}

describe('clipboardImageFiles', () => {
  it('extracts image files from clipboard items and ignores text entries', () => {
    const image = new File([new Uint8Array([1])], 'image.png', { type: 'image/png' });
    const files = clipboardImageFiles(
      transfer({
        items: [
          { kind: 'string', type: 'text/plain', file: null },
          { kind: 'file', type: 'image/png', file: image },
          { kind: 'file', type: 'application/pdf', file: new File(['x'], 'a.pdf') },
        ],
      }),
    );
    expect(files).toEqual([image]);
  });

  it('falls back to clipboard files when items carry no image', () => {
    const image = new File([new Uint8Array([1])], 'shot.png', { type: 'image/png' });
    expect(clipboardImageFiles(transfer({ files: [image] }))).toEqual([image]);
    expect(clipboardImageFiles(null)).toEqual([]);
  });
});
