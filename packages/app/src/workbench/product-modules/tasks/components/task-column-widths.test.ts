import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TASK_DETAIL_DEFAULT_WIDTH,
  TASK_DETAIL_MAX_WIDTH,
  TASK_DETAIL_MIN_WIDTH,
  TASK_DETAIL_WIDE_DEFAULT_WIDTH,
  clampTaskColumnWidth,
  loadTaskDetailWidth,
  resolveTaskColumnDrag,
  saveTaskDetailWidth,
  taskDetailMaxWidthFor,
} from './task-column-widths';

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubStorage() {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  return values;
}

describe('task column widths', () => {
  it('clamps widths into the allowed range', () => {
    expect(clampTaskColumnWidth(120, TASK_DETAIL_MIN_WIDTH, TASK_DETAIL_MAX_WIDTH)).toBe(
      TASK_DETAIL_MIN_WIDTH,
    );
    expect(clampTaskColumnWidth(900, TASK_DETAIL_MIN_WIDTH, TASK_DETAIL_MAX_WIDTH)).toBe(
      TASK_DETAIL_MAX_WIDTH,
    );
    expect(clampTaskColumnWidth(320.4, TASK_DETAIL_MIN_WIDTH, TASK_DETAIL_MAX_WIDTH)).toBe(320);
    expect(clampTaskColumnWidth(Number.NaN, TASK_DETAIL_MIN_WIDTH, TASK_DETAIL_MAX_WIDTH)).toBe(
      TASK_DETAIL_MIN_WIDTH,
    );
  });

  it('resolves drags from the side the handle resizes', () => {
    const leftBounds = { min: 200, max: 480, side: 'start' as const };
    expect(resolveTaskColumnDrag(288, 500, 548, leftBounds)).toBe(336);
    expect(resolveTaskColumnDrag(288, 500, 300, leftBounds)).toBe(200);

    const rightBounds = { min: 220, max: 560, side: 'end' as const };
    expect(resolveTaskColumnDrag(320, 900, 860, rightBounds)).toBe(360);
    expect(resolveTaskColumnDrag(320, 900, 1000, rightBounds)).toBe(220);
  });

  it('caps the detail side panel width relative to the available container', () => {
    expect(taskDetailMaxWidthFor(0)).toBe(TASK_DETAIL_MAX_WIDTH);
    expect(taskDetailMaxWidthFor(800)).toBe(440);
    expect(taskDetailMaxWidthFor(1600)).toBe(TASK_DETAIL_MAX_WIDTH);
  });

  it('persists clamped detail widths and falls back on invalid storage', () => {
    const values = stubStorage();
    saveTaskDetailWidth(9000);
    expect(values.get('provon.tasks.detailWidth')).toBe(String(TASK_DETAIL_MAX_WIDTH));
    expect(loadTaskDetailWidth()).toBe(TASK_DETAIL_MAX_WIDTH);

    values.set('provon.tasks.detailWidth', 'oops');
    expect(loadTaskDetailWidth()).toBe(TASK_DETAIL_DEFAULT_WIDTH);
  });

  it('uses the wide detail default on wide viewports when nothing is stored', () => {
    stubStorage();
    vi.stubGlobal('window', { innerWidth: 1440 });
    expect(loadTaskDetailWidth()).toBe(TASK_DETAIL_WIDE_DEFAULT_WIDTH);
    vi.stubGlobal('window', { innerWidth: 1200 });
    expect(loadTaskDetailWidth()).toBe(TASK_DETAIL_DEFAULT_WIDTH);
  });
});
