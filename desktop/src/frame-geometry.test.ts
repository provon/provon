import { describe, expect, it } from 'vitest';
import {
  FRAME_INSETS_ARGUMENT,
  TITLEBAR_HEIGHT,
  agentsWindowFrame,
  frameGeometry,
  frameInsetsArgument,
  mainWindowFrame,
} from './frame-geometry.js';

const TRAFFIC_LIGHT_SIZE = 14;

describe('frameGeometry', () => {
  it('centres the traffic lights on the chrome row they sit beside', () => {
    const main = mainWindowFrame.trafficLights;
    expect(main.y + TRAFFIC_LIGHT_SIZE / 2).toBe(28);

    const agents = agentsWindowFrame.trafficLights;
    expect(agents.y + TRAFFIC_LIGHT_SIZE / 2).toBe(TITLEBAR_HEIGHT / 2);
  });

  it('derives leading-edge content insets that clear the traffic lights', () => {
    expect(mainWindowFrame.trafficLights.x).toBe(16);
    expect(mainWindowFrame.insetLeading).toBeGreaterThan(16 + 3 * TRAFFIC_LIGHT_SIZE);
    expect(mainWindowFrame.chromeBottom).toBe(mainWindowFrame.trafficLights.y + TRAFFIC_LIGHT_SIZE);
    expect(mainWindowFrame.insetTop).toBeGreaterThan(mainWindowFrame.chromeBottom);
    expect(mainWindowFrame.insetTop).toBeGreaterThanOrEqual(TITLEBAR_HEIGHT);
  });

  it('scales the vertical inset from the title strip for any chrome row', () => {
    const taller = frameGeometry({ chromeRowHeight: 80 });
    expect(taller.trafficLights.y + TRAFFIC_LIGHT_SIZE / 2).toBe(40);
    expect(taller.chromeRowHeight).toBe(80);
    expect(mainWindowFrame.chromeRowHeight).toBe(56);
    expect(agentsWindowFrame.chromeRowHeight).toBe(TITLEBAR_HEIGHT);
    expect(taller.insetTop).toBe(mainWindowFrame.insetTop);
    expect(taller.insetLeading).toBe(mainWindowFrame.insetLeading);
  });
});

describe('frameInsetsArgument', () => {
  it('serialises CSS-ready insets the preload can parse back', () => {
    const argument = frameInsetsArgument(mainWindowFrame);
    expect(argument.startsWith(FRAME_INSETS_ARGUMENT)).toBe(true);
    expect(JSON.parse(argument.slice(FRAME_INSETS_ARGUMENT.length))).toEqual({
      titlebar: TITLEBAR_HEIGHT,
      top: mainWindowFrame.insetTop,
      leading: mainWindowFrame.insetLeading,
      chromeBottom: mainWindowFrame.chromeBottom,
      chromeRowHeight: mainWindowFrame.chromeRowHeight,
    });
  });
});
