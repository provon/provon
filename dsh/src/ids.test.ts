import { describe, expect, it } from 'vitest';
import { spanIdFor, traceIdFor } from './ids.js';

describe('identifiers', () => {
  it('derives stable W3C-shaped ids', () => {
    const trace = traceIdFor(['dsh', 'session-1', '1']);
    expect(trace).toMatch(/^[0-9a-f]{32}$/);
    expect(traceIdFor(['dsh', 'session-1', '1'])).toBe(trace);
    expect(traceIdFor(['dsh', 'session-1', '2'])).not.toBe(trace);

    const span = spanIdFor(['dsh', 'session-1', 'root']);
    expect(span).toMatch(/^[0-9a-f]{16}$/);
    expect(spanIdFor(['dsh', 'session-1', 'root'])).toBe(span);
  });
});
