import { describe, expect, it, vi } from 'vitest';
import { createSettledAnalysisHandlers, SettledAnalysisBus } from './settled-analysis-bus';

describe('SettledAnalysisBus', () => {
  it('runs the memory extraction handler and isolates its failure', async () => {
    const memory = { recordTraces: vi.fn().mockRejectedValue(new Error('boom')) };
    const errors: string[] = [];
    const bus = new SettledAnalysisBus(
      createSettledAnalysisHandlers({ memoryExtractionRecorder: memory }),
      (message) => errors.push(message),
    );
    await expect(bus.run('project-1', ['trace-1'])).resolves.toBeUndefined();
    expect(memory.recordTraces).toHaveBeenCalledWith('project-1', ['trace-1']);
    expect(errors).toEqual(['[memory-extraction] recording failed']);
  });

  it('is empty when no recorder is bound', () => {
    expect(new SettledAnalysisBus(createSettledAnalysisHandlers({})).isEmpty).toBe(true);
  });
});
