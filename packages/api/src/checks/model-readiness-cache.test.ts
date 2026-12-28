import { describe, expect, it, vi } from 'vitest';
import type { CheckModelReadinessResolver } from '@provon/api/checks/model-readiness';
import { cacheCheckModelReadinessResolver } from './model-readiness-cache.js';

describe('cacheCheckModelReadinessResolver', () => {
  it('resolves once per project, model and feature set within the TTL', async () => {
    const resolve = vi.fn(async (_projectId: string, requirement: { model: string }) => ({
      status: 'ready' as const,
      model: requirement.model,
      reason: null,
    }));
    let nowMs = 1_000;
    const cached = cacheCheckModelReadinessResolver(
      { resolve } satisfies CheckModelReadinessResolver,
      { ttlMs: 30_000, now: () => nowMs },
    );

    // Same answer for every check run sharing the model, from one upstream call.
    const answers = await Promise.all([
      cached.resolve('project-1', { model: 'auto' }),
      cached.resolve('project-1', { model: 'auto' }),
      cached.resolve('project-1', { model: 'auto' }),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual(['ready', 'ready', 'ready']);
    expect(resolve).toHaveBeenCalledTimes(1);

    // A different project, model or feature set is a different question.
    await cached.resolve('project-2', { model: 'auto' });
    await cached.resolve('project-1', { model: 'other/model' });
    await cached.resolve('project-1', {
      model: 'auto',
      features: ['json-mode'],
    });
    expect(resolve).toHaveBeenCalledTimes(4);

    // Case and surrounding whitespace name the same model.
    await cached.resolve('project-1', { model: '  Auto  ' });
    expect(resolve).toHaveBeenCalledTimes(4);

    // Past the TTL the answer is re-resolved, so readiness changes take effect.
    nowMs += 30_001;
    await cached.resolve('project-1', { model: 'auto' });
    expect(resolve).toHaveBeenCalledTimes(5);
  });

  it('passes through when caching is disabled', async () => {
    const resolve = vi.fn(async () => ({
      status: 'ready' as const,
      model: 'auto',
      reason: null,
    }));
    const cached = cacheCheckModelReadinessResolver({ resolve }, { ttlMs: 0 });
    await cached.resolve('project-1', { model: 'auto' });
    await cached.resolve('project-1', { model: 'auto' });
    expect(resolve).toHaveBeenCalledTimes(2);
  });
});
