/**
 * Native window frame geometry shared by window creation and the preload.
 *
 * The main process positions the macOS traffic lights from this module and
 * passes the resulting frame insets to the preload, which injects them into the
 * page as CSS custom properties. Workbench and shell pages consume those
 * variables instead of hard-coding platform metrics.
 */

/** macOS traffic lights drawn by Electron: 14px circles, 9px apart, 16px from the edge. */
const TRAFFIC_LIGHT_SIZE = 14;
const TRAFFIC_LIGHT_GAP = 9;
const TRAFFIC_LIGHT_LEADING = 16;
const TRAFFIC_LIGHT_GROUP_WIDTH = TRAFFIC_LIGHT_SIZE * 3 + TRAFFIC_LIGHT_GAP * 2;

/** Height of the Workbench top bar (Tailwind h-14) that hosts the window chrome. */
const WORKBENCH_TOPBAR_HEIGHT = 56;

/** Draggable strip height for frameless windows and shell-owned pages. */
export const TITLEBAR_HEIGHT = 44;

/** Gap between the frame strip and leading-edge page content. */
const FRAME_CLEARANCE = 8;
/** Gap between the traffic light group and leading-edge page content. */
const LEADING_CLEARANCE = 8;

/** Argument the preload reads to inject frame insets as CSS custom properties. */
export const FRAME_INSETS_ARGUMENT = '--provon-frame-insets=';

export interface FrameGeometry {
  /** Height of the draggable strip at the top of a frameless window. */
  titlebarHeight: number;
  /** Y coordinate below which leading-edge page content must start. */
  insetTop: number;
  /** X coordinate at which leading-edge page content must start. */
  insetLeading: number;
  /** Y coordinate of the bottom edge of the native chrome overlaying the page. */
  chromeBottom: number;
  /** Height of the chrome row the traffic lights sit on; page rows centre on it. */
  chromeRowHeight: number;
  /** Electron `trafficLightPosition`. */
  trafficLights: { x: number; y: number };
}

/**
 * Centres the traffic lights on a chrome row of the given height and derives
 * the insets that keep leading-edge content clear of them.
 */
export function frameGeometry(options: { chromeRowHeight: number }): FrameGeometry {
  const trafficLights = {
    x: TRAFFIC_LIGHT_LEADING,
    y: Math.round(options.chromeRowHeight / 2 - TRAFFIC_LIGHT_SIZE / 2),
  };
  return {
    titlebarHeight: TITLEBAR_HEIGHT,
    insetTop: TITLEBAR_HEIGHT + FRAME_CLEARANCE,
    insetLeading: TRAFFIC_LIGHT_LEADING + TRAFFIC_LIGHT_GROUP_WIDTH + LEADING_CLEARANCE,
    chromeBottom: trafficLights.y + TRAFFIC_LIGHT_SIZE,
    chromeRowHeight: options.chromeRowHeight,
    trafficLights,
  };
}

/** Main window: the lights sit on the Workbench top bar's midline. */
export const mainWindowFrame = frameGeometry({ chromeRowHeight: WORKBENCH_TOPBAR_HEIGHT });

/** Agents window: no top bar, so the lights sit on the title strip's midline. */
export const agentsWindowFrame = frameGeometry({ chromeRowHeight: TITLEBAR_HEIGHT });

/** Serialises the CSS-relevant insets for the preload. */
export function frameInsetsArgument(geometry: FrameGeometry): string {
  return `${FRAME_INSETS_ARGUMENT}${JSON.stringify({
    titlebar: geometry.titlebarHeight,
    top: geometry.insetTop,
    leading: geometry.insetLeading,
    chromeBottom: geometry.chromeBottom,
    chromeRowHeight: geometry.chromeRowHeight,
  })}`;
}
