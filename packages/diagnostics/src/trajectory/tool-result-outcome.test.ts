import { describe, expect, it } from 'vitest';
import { BUILTIN_LEXICON_TABLES, compileLexicon } from '../lexicon/index.js';
import { classifyToolOutcome, classifyToolResultOutcome } from './tool-result-outcome.js';
import type { DiagnosticTrajectoryEvent } from './model.js';

const lexicon = compileLexicon(BUILTIN_LEXICON_TABLES);

function event(partial: Partial<DiagnosticTrajectoryEvent>): DiagnosticTrajectoryEvent {
  return partial as unknown as DiagnosticTrajectoryEvent;
}

describe('classifyToolResultOutcome', () => {
  it('reports failure on an explicit error status', () => {
    expect(classifyToolResultOutcome(lexicon, event({ status: 'error' }))).toBe('failure');
  });

  it('reports success on an explicit ok status', () => {
    expect(classifyToolResultOutcome(lexicon, event({ status: 'ok' }))).toBe('success');
  });

  it('reports failure on a genuine error cue in execution output', () => {
    expect(
      classifyToolResultOutcome(
        lexicon,
        event({ content: 'Error: payment amount does not add up' }),
      ),
    ).toBe('failure');
  });

  it('reports success for a structured JSON payload with no negative cue', () => {
    expect(
      classifyToolResultOutcome(
        lexicon,
        event({ content: 'Tool result {"reservation_id":"HATHAT","status":"confirmed"}' }),
      ),
    ).toBe('success');
  });

  it('reports failure for a JSON payload carrying an error', () => {
    expect(
      classifyToolResultOutcome(lexicon, event({ content: '{"error":"command failed"}' })),
    ).toBe('failure');
  });

  it('ignores an error word inside authored code', () => {
    const text = 'cat > s.py << \'EOF\'\nprint("Error solving")\nEOF';
    expect(classifyToolResultOutcome(lexicon, event({ content: text }))).not.toBe('failure');
  });

  it('reports unknown for an empty / unobserved result', () => {
    expect(classifyToolResultOutcome(lexicon, event({ content: 'Tool result' }))).toBe('unknown');
  });
});

describe('classifyToolOutcome (structured facts)', () => {
  it('derives capabilityUnavailable from a stamped capability errorType (positive)', () => {
    const outcome = classifyToolOutcome(
      event({ status: 'error', metadata: { errorType: 'module not found: eslint' } }),
    );
    expect(outcome.result).toBe('failure');
    expect(outcome.capabilityUnavailable).toBe(true);
    expect(outcome.mechanism).toBe('capability_unavailable');
  });

  it('derives capabilityUnavailable from an MCP method-not-found RPC code', () => {
    const outcome = classifyToolOutcome(
      event({ status: 'unknown', metadata: { rpcResponseStatusCode: '-32601' } }),
    );
    expect(outcome.capabilityUnavailable).toBe(true);
    expect(outcome.mechanism).toBe('capability_unavailable');
  });

  it('derives permissionDenied and timeout from their structured discriminators', () => {
    expect(
      classifyToolOutcome(
        event({ status: 'error', metadata: { errorType: 'EACCES permission denied' } }),
      ).permissionDenied,
    ).toBe(true);
    expect(
      classifyToolOutcome(event({ status: 'error', metadata: { errorType: 'Request timed out' } }))
        .timeout,
    ).toBe(true);
  });

  it('derives permissionDenied from an MCP permission RPC code even on an unknown span status', () => {
    for (const code of ['-32001', '-32003']) {
      const outcome = classifyToolOutcome(
        event({ status: 'unknown', metadata: { rpcResponseStatusCode: code } }),
      );
      expect(outcome.permissionDenied).toBe(true);
      expect(outcome.result).toBe('failure');
      expect(outcome.mechanism).toBe('permission_denied');
    }
  });

  it('derives network_failure from a structured connection error type', () => {
    const outcome = classifyToolOutcome(
      event({ status: 'error', metadata: { errorType: 'connection refused by upstream' } }),
    );
    expect(outcome.mechanism).toBe('network_failure');
  });

  it('treats a non-zero exit code as failure and a well-known one as capability gap', () => {
    const generic = classifyToolOutcome(
      event({ status: 'unknown', toolResult: { exitCode: 2, stderr: 'boom' } }),
    );
    expect(generic.result).toBe('failure');
    expect(generic.mechanism).toBe('exception');

    const notFound = classifyToolOutcome(
      event({ status: 'unknown', toolResult: { exitCode: 127 } }),
    );
    expect(notFound.result).toBe('failure');
    expect(notFound.capabilityUnavailable).toBe(true);
    expect(notFound.mechanism).toBe('capability_unavailable');

    const notExecutable = classifyToolOutcome(
      event({ status: 'unknown', toolResult: { exitCode: 126 } }),
    );
    expect(notExecutable.permissionDenied).toBe(true);
  });

  it('treats exitCode 0 as success corroboration and ignores generic code keys', () => {
    const zero = classifyToolOutcome(
      event({ status: 'unknown', toolResult: { exitCode: 0, stdout: 'ok' } }),
    );
    expect(zero.result).toBe('success');
    expect(zero.exitCode).toBe(0);

    // A generic HTTP/business `code` must NOT be read as a process exit code.
    const genericCode = classifyToolOutcome(
      event({ status: 'unknown', toolResult: { code: 404, body: '{}' } }),
    );
    expect(genericCode.exitCode).toBeNull();
    expect(genericCode.result).toBe('unknown');
  });

  it('fails closed when structured success and failure facts conflict', () => {
    const okSpanWithFailedProcess = classifyToolOutcome(
      event({ status: 'ok', toolResult: { exitCode: 2, stderr: 'boom' } }),
    );
    expect(okSpanWithFailedProcess.result).toBe('failure');
    expect(okSpanWithFailedProcess.mechanism).toBe('exception');

    const errorSpanWithZeroExit = classifyToolOutcome(
      event({ status: 'error', toolResult: { exitCode: 0, stdout: 'partial output' } }),
    );
    expect(errorSpanWithZeroExit.result).toBe('failure');
    expect(errorSpanWithZeroExit.mechanism).toBe('exception');
  });

  it('stays neutral on a generic exception with no capability cue (near-negative)', () => {
    const outcome = classifyToolOutcome(
      event({ status: 'error', metadata: { errorType: 'ValueError: boom' } }),
    );
    expect(outcome.capabilityUnavailable).toBe(false);
    expect(outcome.permissionDenied).toBe(false);
    expect(outcome.mechanism).toBe('exception');
  });

  it('stays neutral when the fact layer stamped no discriminator at all', () => {
    // A bare error with no errorType / rpc code / exit code is an unproven crash,
    // not a capability gap: environment detectors must abstain rather than guess.
    const outcome = classifyToolOutcome(
      event({ status: 'error', content: 'npm ERR! command not found' }),
    );
    expect(outcome.capabilityUnavailable).toBe(false);
    expect(outcome.mechanism).toBe('exception');
  });

  it('reads a structured exit code and reports success for an ok status', () => {
    const outcome = classifyToolOutcome(
      event({ status: 'ok', toolResult: { exitCode: 0, stdout: 'ok' } }),
    );
    expect(outcome.result).toBe('success');
    expect(outcome.exitCode).toBe(0);
    expect(outcome.mechanism).toBeNull();
  });
});
