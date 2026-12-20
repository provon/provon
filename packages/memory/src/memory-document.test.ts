import { describe, expect, it } from 'vitest';
import {
  createMemoryDocument,
  parseMemoryDocument,
  removeMemoryEntry,
  upsertMemoryEntry,
} from './memory-document.js';
import { memoryFingerprint } from './memory-ids.js';

describe('memory document parsing', () => {
  it('parses plain bullets under label headings and derives fingerprint identity', () => {
    const doc = `# Memory

## Project convention

- Always run pnpm test before committing.

## Environment fact

- Postgres runs on port 5432.
`;
    const parsed = parseMemoryDocument(doc);
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]).toMatchObject({
      kind: 'project_convention',
      content: 'Always run pnpm test before committing.',
      anchorLine: null,
    });
    expect(parsed.entries[0]!.fingerprint).toBe(
      memoryFingerprint('project_convention', 'Always run pnpm test before committing.'),
    );
    expect(parsed.entries[1]!.kind).toBe('environment_fact');
    expect(parsed.sections.map((s) => s.kind)).toEqual(
      expect.arrayContaining(['project_convention', 'environment_fact']),
    );
  });

  it('accepts raw kind headings and reads anchor metadata', () => {
    const doc = `## user_preference

<!-- provon-memory updated="1700000000000" confidence="0.8" topics="tone,concise" source="c1" -->
- Prefer concise replies.
`;
    const [entry] = parseMemoryDocument(doc).entries;
    expect(entry).toMatchObject({
      kind: 'user_preference',
      confidence: 0.8,
      updatedAt: 1700000000000,
      topics: ['tone', 'concise'],
      source: 'c1',
      anchorLine: 2,
    });
  });

  it('ignores bullets outside known sections and indented sub-bullets', () => {
    const doc = `## My own notes

- not a memory

## Workflow

- Release in dependency order.
  - sub detail that must not become an entry
`;
    const entries = parseMemoryDocument(doc).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.kind).toBe('workflow');
  });

  it('normalizes CRLF and whitespace for identity', () => {
    const a = parseMemoryDocument('## Workflow\n\n- run   build\n').entries[0]!;
    const b = parseMemoryDocument('## Workflow\n\n- run build\n').entries[0]!;
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.content).toBe('run build');
  });
});

describe('upsertMemoryEntry', () => {
  it('creates a structured entry in the matching seeded section', () => {
    const doc = createMemoryDocument(1);
    const next = upsertMemoryEntry(
      doc,
      { kind: 'project_convention', content: 'Always run typecheck before push.' },
      123,
    );
    const parsed = parseMemoryDocument(next);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]!.content).toBe('Always run typecheck before push.');
    expect(next).toContain('<!-- provon-memory updated="123" fp="');
    expect(parsed.entries[0]!.anchorFingerprint).toBe(parsed.entries[0]!.fingerprint);
    // The rest of the seeded sections survive.
    for (const label of [
      'User preference',
      'Project convention',
      'Architecture decision',
      'Environment fact',
      'Workflow',
    ]) {
      expect(next).toContain(`## ${label}`);
    }
  });

  it('is idempotent by fingerprint and refreshes the existing block', () => {
    let doc = upsertMemoryEntry(
      createMemoryDocument(1),
      { kind: 'workflow', content: 'Ship after green CI.' },
      100,
    );
    doc = upsertMemoryEntry(doc, { kind: 'workflow', content: 'Ship after green CI.' }, 200);
    const parsed = parseMemoryDocument(doc);
    expect(parsed.entries).toHaveLength(1);
    expect(doc).toContain('updated="200"');
    expect(doc).not.toContain('updated="100"');
  });

  it('keeps the same wording under different kinds as distinct entries', () => {
    let doc = upsertMemoryEntry(createMemoryDocument(), {
      kind: 'workflow',
      content: 'Review the diff first.',
    });
    doc = upsertMemoryEntry(doc, { kind: 'user_preference', content: 'Review the diff first.' });
    expect(parseMemoryDocument(doc).entries).toHaveLength(2);
  });

  it('preserves preamble and unknown sections byte-for-byte', () => {
    const doc = `# Team Handbook

Some intro text that must survive.

## Custom section

- custom note

## Environment fact

- Local service runs on port 8080.
`;
    const next = upsertMemoryEntry(doc, {
      kind: 'environment_fact',
      content: 'The staging DB is read-only.',
    });
    expect(next).toContain('# Team Handbook\n\nSome intro text that must survive.');
    expect(next).toContain('## Custom section\n\n- custom note');
    expect(next).toContain('- Local service runs on port 8080.');
    expect(parseMemoryDocument(next).entries.map((e) => e.content)).toEqual([
      'Local service runs on port 8080.',
      'The staging DB is read-only.',
    ]);
  });

  it('appends a new section when the document has none', () => {
    const next = upsertMemoryEntry('# Just notes\n', {
      kind: 'architecture_decision',
      content: 'We use libSQL for metadata.',
    });
    expect(next).toContain('## Architecture decision');
    expect(parseMemoryDocument(next).entries[0]!.kind).toBe('architecture_decision');
  });

  it('rejects empty or over-long content', () => {
    expect(() => upsertMemoryEntry('', { kind: 'workflow', content: 'short' })).toThrow(/8/);
    expect(() => upsertMemoryEntry('', { kind: 'workflow', content: 'x'.repeat(1001) })).toThrow(
      /1000/,
    );
  });

  it('escapes quote characters in anchor metadata', () => {
    const next = upsertMemoryEntry(
      createMemoryDocument(),
      { kind: 'workflow', content: 'Use the "release" script.', source: 'a"b' },
      1,
    );
    expect(next).toContain('source="a&quot;b"');
    expect(parseMemoryDocument(next).entries[0]!.source).toBe('a"b');
  });

  it('replaces a changed server statement in place by provon source id', () => {
    let doc = upsertMemoryEntry(
      createMemoryDocument(),
      {
        kind: 'project_convention',
        content: 'Always run pnpm typecheck before push.',
        source: 'provon:mmem1',
      },
      100,
    );
    // Server edited the same row to new wording; pull reconciles by source id.
    doc = upsertMemoryEntry(
      doc,
      {
        kind: 'project_convention',
        content: 'Always run typecheck and targeted tests before push.',
        source: 'provon:mmem1',
      },
      200,
    );
    const entries = parseMemoryDocument(doc).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.content).toBe('Always run typecheck and targeted tests before push.');
    expect(entries[0]!.source).toBe('provon:mmem1');
    expect(entries[0]!.anchorFingerprint).toBe(entries[0]!.fingerprint);
    expect(doc).not.toContain('Always run pnpm typecheck before push.');
  });

  it('converges duplicate blocks sharing a source id into one', () => {
    const doc = `## Project convention

<!-- provon-memory updated="1" fp="oldfp" source="provon:mmem1" -->
- Old wording one.

<!-- provon-memory updated="2" fp="otherfp" source="provon:mmem1" -->
- Old wording two.
`;
    const next = upsertMemoryEntry(
      doc,
      {
        kind: 'project_convention',
        content: 'The single current wording.',
        source: 'provon:mmem1',
      },
      3,
    );
    const entries = parseMemoryDocument(next).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.content).toBe('The single current wording.');
  });
});

describe('removeMemoryEntry', () => {
  it('removes the bullet and its anchor while preserving other sections', () => {
    let doc = createMemoryDocument(1);
    doc = upsertMemoryEntry(
      doc,
      { kind: 'workflow', content: 'First workflow step statement.' },
      2,
    );
    doc = upsertMemoryEntry(
      doc,
      { kind: 'workflow', content: 'Second workflow step statement.' },
      3,
    );
    const target = parseMemoryDocument(doc).entries.find((e) => e.content.startsWith('First'))!;

    const next = removeMemoryEntry(doc, target.fingerprint);
    const entries = parseMemoryDocument(next).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.content).toContain('Second');
    expect(next).toContain('## Workflow');
  });

  it('is a no-op for an unknown fingerprint', () => {
    const doc = upsertMemoryEntry(createMemoryDocument(), {
      kind: 'workflow',
      content: 'A workflow statement that stays.',
    });
    expect(removeMemoryEntry(doc, 'does-not-exist')).toBe(doc);
  });
});
