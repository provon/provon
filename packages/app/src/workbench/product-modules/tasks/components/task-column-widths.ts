export type TaskColumnSide = 'start' | 'end';

export const TASK_DETAIL_DEFAULT_WIDTH = 288;
export const TASK_DETAIL_WIDE_DEFAULT_WIDTH = 320;
export const TASK_DETAIL_MIN_WIDTH = 220;
export const TASK_DETAIL_MAX_WIDTH = 560;

const TASK_DETAIL_WIDE_VIEWPORT = 1280;
const TASK_DETAIL_WIDTH_STORAGE_KEY = 'provon.tasks.detailWidth';

export function clampTaskColumnWidth(width: number, min: number, max: number): number {
  const roundedMin = Math.round(min);
  const roundedMax = Math.max(roundedMin, Math.round(max));
  if (!Number.isFinite(width)) return roundedMin;
  return Math.min(Math.max(Math.round(width), roundedMin), roundedMax);
}

export function resolveTaskColumnDrag(
  startWidth: number,
  startX: number,
  clientX: number,
  bounds: { min: number; max: number; side: TaskColumnSide },
): number {
  const delta = bounds.side === 'start' ? clientX - startX : startX - clientX;
  return clampTaskColumnWidth(startWidth + delta, bounds.min, bounds.max);
}

export function taskDetailMaxWidthFor(containerWidth: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return TASK_DETAIL_MAX_WIDTH;
  return Math.max(
    TASK_DETAIL_MIN_WIDTH,
    Math.min(TASK_DETAIL_MAX_WIDTH, Math.round(containerWidth * 0.55)),
  );
}

function readStoredWidth(key: string): number | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const stored = localStorage.getItem(key);
    if (stored === null || stored.trim() === '') return null;
    const parsed = Number(stored);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredWidth(key: string, width: number): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, String(Math.round(width)));
  } catch {
    // Storage can be denied (private mode); the width still applies in memory.
  }
}

function defaultTaskDetailWidth(): number {
  if (typeof window !== 'undefined' && window.innerWidth >= TASK_DETAIL_WIDE_VIEWPORT) {
    return TASK_DETAIL_WIDE_DEFAULT_WIDTH;
  }
  return TASK_DETAIL_DEFAULT_WIDTH;
}

export function loadTaskDetailWidth(): number {
  const stored = readStoredWidth(TASK_DETAIL_WIDTH_STORAGE_KEY);
  return stored === null
    ? defaultTaskDetailWidth()
    : clampTaskColumnWidth(stored, TASK_DETAIL_MIN_WIDTH, TASK_DETAIL_MAX_WIDTH);
}

export function saveTaskDetailWidth(width: number): void {
  writeStoredWidth(
    TASK_DETAIL_WIDTH_STORAGE_KEY,
    clampTaskColumnWidth(width, TASK_DETAIL_MIN_WIDTH, TASK_DETAIL_MAX_WIDTH),
  );
}
