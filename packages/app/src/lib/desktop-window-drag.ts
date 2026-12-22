/**
 * Refreshes desktop window drag regions when marked chrome rows move.
 *
 * Electron recollects drag rectangles only after a computed app-region value
 * changes (electron/electron#32341), so a `[data-window-drag]` row that moves
 * (for example when the sidebar collapses) needs a one-frame no-drag pulse on
 * the body. The matching rule in app.css turns the mark into that change.
 */

/** The attribute that marks a draggable chrome row. */
export const DRAG_ROW_ATTRIBUTE = 'data-window-drag';

/** The attribute pulsed on the body to force Electron to recollect drag rects. */
export const DRAG_RECALL_ATTRIBUTE = 'data-window-drag-recall';

const ROW_SELECTOR = `[${DRAG_ROW_ATTRIBUTE}]`;

/** Quiet frames tolerated before the loop stops; a transition's first frame still reports its from-value. */
const GRACE_FRAMES = 2;

const MOTION_EVENTS = [
  'transitionstart',
  'transitionend',
  'animationstart',
  'animationend',
] as const;

export interface WindowDragRecallOptions {
  readonly document: Document;
  readonly scheduleFrame?: (frame: () => void) => () => void;
  readonly watchBox?: (row: Element, changed: () => void) => () => void;
}

/** Installs the drag-recall watcher for the running desktop document. */
export function installDesktopWindowDragRecall(): () => void {
  if (typeof document === 'undefined') return () => {};
  return installWindowDragRecall({ document });
}

/**
 * Watches the document's marked drag rows and pulses the recall mark whenever
 * their geometry can have moved. Installs nothing outside a desktop document,
 * where no app-region rules exist.
 */
export function installWindowDragRecall(options: WindowDragRecallOptions): () => void {
  const doc = options.document;
  if (!doc.documentElement.dataset.platform) return () => {};
  const scheduleFrame = options.scheduleFrame ?? defaultScheduleFrame;
  const watchBox = options.watchBox ?? defaultWatchBox;
  /** The last frame's measurement per row, the baseline a change is read against. */
  let geometry = new Map<Element, string>();
  /** One box watcher per row currently rendered. */
  const boxes = new Map<Element, () => void>();
  let scheduled = false;
  let disposed = false;
  let cancelPending: (() => void) | undefined;
  let grace = 0;

  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    cancelPending = scheduleFrame(() => {
      scheduled = false;
      cancelPending = undefined;
      if (disposed) return;
      measure();
    });
  };

  /** Reports that the surface may be moving, opening the grace window again. */
  const arm = (): void => {
    grace = GRACE_FRAMES;
    schedule();
  };

  /** Keeps one box watcher per live row, re-watching when rows mount or unmount. */
  const watchBoxes = (rows: readonly Element[]): void => {
    for (const [row, dispose] of boxes) {
      if (rows.includes(row)) continue;
      dispose();
      boxes.delete(row);
    }
    for (const row of rows) {
      if (boxes.has(row)) continue;
      boxes.set(row, watchBox(row, arm));
    }
  };

  /**
   * Measures every marked row and pulses when any box differs from the last
   * frame's measurement. Runs once per frame while the surface keeps moving.
   */
  const measure = (): void => {
    // Clearing first is part of the pulse, and the clear must be flushed before
    // the next mark: one style pass between the two writes is what makes Electron
    // observe a computed app-region value that changed back.
    doc.body.removeAttribute(DRAG_RECALL_ATTRIBUTE);
    const rows = Array.from(doc.querySelectorAll(ROW_SELECTOR));
    watchBoxes(rows);
    const next = new Map(rows.map((row) => [row, rowBox(row)] as const));
    const moved =
      rows.length !== geometry.size || rows.some((row) => geometry.get(row) !== next.get(row));
    geometry = next;
    if (moved) {
      doc.body.setAttribute(DRAG_RECALL_ATTRIBUTE, '');
      grace = 0;
      schedule();
      return;
    }
    if (grace === 0) return;
    grace -= 1;
    schedule();
  };

  const movesRows = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) return false;
    return target.closest(ROW_SELECTOR) !== null || target.querySelector(ROW_SELECTOR) !== null;
  };

  const onMotion = (event: Event): void => {
    if (movesRows(event.target)) arm();
  };

  let observer: MutationObserver | undefined;
  if (typeof MutationObserver === 'function') {
    observer = new MutationObserver((records) => {
      if (records.some((record) => touchesRows(record, geometry.keys()))) arm();
    });
    observer.observe(doc.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  }
  for (const type of MOTION_EVENTS) doc.addEventListener(type, onMotion, true);
  // The first frame collects the surface as it stands today.
  arm();

  return () => {
    disposed = true;
    observer?.disconnect();
    for (const type of MOTION_EVENTS) doc.removeEventListener(type, onMotion, true);
    cancelPending?.();
    for (const dispose of boxes.values()) dispose();
    boxes.clear();
    geometry.clear();
    doc.body.removeAttribute(DRAG_RECALL_ATTRIBUTE);
  };
}

/** The box a row owns this frame, in viewport pixels. */
function rowBox(row: Element): string {
  const rect = row.getBoundingClientRect();
  return `${rect.x},${rect.y},${rect.width},${rect.height}`;
}

/**
 * Whether one DOM change can have moved the drag surface: a child list change
 * in a container holding a marked row, or an attribute/text change on a marked
 * row, inside one, or on an element holding one (a panel's open flag, a
 * column's width).
 */
function touchesRows(record: MutationRecord, rows: Iterable<Element>): boolean {
  if (record.attributeName === DRAG_RECALL_ATTRIBUTE) return false;
  for (const node of [...record.addedNodes, ...record.removedNodes]) {
    if (
      node instanceof Element &&
      (node.matches(ROW_SELECTOR) || node.querySelector(ROW_SELECTOR) !== null)
    ) {
      return true;
    }
  }
  const target = record.target instanceof Element ? record.target : record.target.parentElement;
  if (target === null) return false;
  if (record.type === 'childList') {
    for (const row of rows) if (target.contains(row)) return true;
    return false;
  }
  return target.closest(ROW_SELECTOR) !== null || target.querySelector(ROW_SELECTOR) !== null;
}

function defaultScheduleFrame(frame: () => void): () => void {
  const handle = requestAnimationFrame(frame);
  return () => {
    cancelAnimationFrame(handle);
  };
}

function defaultWatchBox(row: Element, changed: () => void): () => void {
  if (typeof ResizeObserver !== 'function') return () => {};
  const observer = new ResizeObserver(changed);
  observer.observe(row);
  return () => {
    observer.disconnect();
  };
}
