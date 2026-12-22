import { describe, expect, it } from 'vitest';
import { DRAG_RECALL_ATTRIBUTE, installWindowDragRecall } from './desktop-window-drag';

interface FakeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface FakeRow {
  rect: FakeRect;
  getBoundingClientRect(): FakeRect;
}

function fakeRow(x = 0, y = 0, width = 200, height = 56): FakeRow {
  return {
    rect: { x, y, width, height },
    getBoundingClientRect() {
      return this.rect;
    },
  };
}

function fakeDocument(platform: string | undefined, rows: FakeRow[]) {
  const attributes = new Map<string, string>();
  const doc = {
    documentElement: { dataset: platform === undefined ? {} : { platform } },
    body: {
      setAttribute: (name: string, value: string) => {
        attributes.set(name, value);
      },
      removeAttribute: (name: string) => {
        attributes.delete(name);
      },
    },
    querySelectorAll: () => rows,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return { doc: doc as unknown as Document, attributes };
}

function harness(platform: string | undefined, rows: FakeRow[]) {
  const fake = fakeDocument(platform, rows);
  const frames: (() => void)[] = [];
  const boxWatchers = new Map<FakeRow, () => void>();
  const dispose = installWindowDragRecall({
    document: fake.doc,
    scheduleFrame: (frame) => {
      frames.push(frame);
      return () => {};
    },
    watchBox: (row, changed) => {
      const key = row as unknown as FakeRow;
      boxWatchers.set(key, changed);
      return () => {
        boxWatchers.delete(key);
      };
    },
  });
  const step = () => {
    const frame = frames.shift();
    if (!frame) throw new Error('no scheduled frame');
    frame();
  };
  return { ...fake, frames, boxWatchers, dispose, step };
}

describe('installWindowDragRecall', () => {
  it('does nothing outside a desktop document', () => {
    const row = fakeRow();
    const fake = fakeDocument(undefined, [row]);
    const dispose = installWindowDragRecall({
      document: fake.doc,
      scheduleFrame: () => () => {},
      watchBox: () => () => {},
    });
    dispose();
    expect(fake.attributes.has(DRAG_RECALL_ATTRIBUTE)).toBe(false);
  });

  it('pulses the recall mark when a drag row moves and stops once stable', () => {
    const row = fakeRow();
    const h = harness('darwin', [row]);

    // The first frame collects the surface and leaves one follow-up frame.
    expect(h.frames).toHaveLength(1);
    h.step();
    expect(h.attributes.has(DRAG_RECALL_ATTRIBUTE)).toBe(true);
    expect(h.frames).toHaveLength(1);

    // A stable frame clears the pulse and stops the loop.
    h.step();
    expect(h.attributes.has(DRAG_RECALL_ATTRIBUTE)).toBe(false);
    expect(h.frames).toHaveLength(0);

    // Moving the row re-arms the watcher and pulses again.
    row.rect = { x: 0, y: 0, width: 300, height: 56 };
    h.boxWatchers.get(row)?.();
    expect(h.frames).toHaveLength(1);
    h.step();
    expect(h.attributes.has(DRAG_RECALL_ATTRIBUTE)).toBe(true);

    h.dispose();
    expect(h.attributes.has(DRAG_RECALL_ATTRIBUTE)).toBe(false);
    expect(h.boxWatchers.size).toBe(0);
  });
});
