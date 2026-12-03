import type { TranscriptSanitizationOptions } from './sanitization.js';
import type { AgentTranscript } from './transcript.js';

export type TranscriptToolOutputMode = 'truncated' | 'none' | 'full';

export function applyTranscriptToolOutputMode(
  transcript: AgentTranscript,
  mode: TranscriptToolOutputMode,
): AgentTranscript {
  if (mode !== 'none') return transcript;
  return {
    ...transcript,
    events: transcript.events.map((event) =>
      event.kind === 'tool_result'
        ? {
            ...event,
            text: null,
            toolResult: null,
          }
        : event,
    ),
  };
}

export function sanitizationForTranscriptToolOutputMode(
  mode: TranscriptToolOutputMode,
): TranscriptSanitizationOptions {
  if (mode === 'full') return { maxStringChars: 256_000 };
  if (mode === 'none') return { maxStringChars: 1_000 };
  return { maxStringChars: 32_000 };
}
