export interface ChartPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface CartesianChartLayoutOptions {
  containerWidth: number;
  horizontalAxis: {
    edgeLabels: readonly [string, string];
    minTickSpacing?: number;
    maxTickCount?: number;
  };
  verticalAxis: {
    labels: readonly string[];
    minLabelWidth?: number;
    maxLabelWidth?: number;
  };
  top?: number;
  bottom?: number;
  minPlotWidth?: number;
  axisGap?: number;
  edgeGap?: number;
  measureText?: (label: string) => number;
}

export interface CartesianChartLayout {
  padding: ChartPadding;
  horizontalTickCount: number;
  verticalLabelWidth: number;
}

const defaultChartWidth = 320;
const defaultAxisGap = 12;
const defaultEdgeGap = 8;
const defaultMinPlotWidth = 72;
const defaultMinTickSpacing = 96;
const defaultMaxTickCount = 6;
const axisFont = '12px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const measurementCache = new Map<string, number>();
let measurementContext: CanvasRenderingContext2D | null | undefined;

export function createCartesianChartLayout(
  options: CartesianChartLayoutOptions,
): CartesianChartLayout {
  const measureText = options.measureText ?? measureAxisLabel;
  const width = options.containerWidth > 0 ? options.containerWidth : defaultChartWidth;
  const axisGap = options.axisGap ?? defaultAxisGap;
  const edgeGap = options.edgeGap ?? defaultEdgeGap;
  const minPlotWidth = options.minPlotWidth ?? defaultMinPlotWidth;

  const [firstLabel, lastLabel] = options.horizontalAxis.edgeLabels;
  const firstLabelInset = Math.ceil(measureText(firstLabel) / 2) + edgeGap;
  const lastLabelInset = Math.ceil(measureText(lastLabel) / 2) + edgeGap;
  const desiredVerticalLabelWidth = Math.max(
    0,
    ...options.verticalAxis.labels.map(measureText),
    options.verticalAxis.minLabelWidth ?? 0,
  );
  const verticalLabelBudget = Math.max(0, width - lastLabelInset - minPlotWidth - axisGap);
  const verticalLabelWidth = Math.min(
    desiredVerticalLabelWidth,
    options.verticalAxis.maxLabelWidth ?? Number.POSITIVE_INFINITY,
    verticalLabelBudget,
  );
  const left = Math.max(firstLabelInset, Math.ceil(verticalLabelWidth) + axisGap);
  const right = Math.max(edgeGap, lastLabelInset);
  const plotWidth = Math.max(0, width - left - right);
  const maxTickCount = Math.max(1, options.horizontalAxis.maxTickCount ?? defaultMaxTickCount);
  const minTickSpacing = Math.max(
    1,
    options.horizontalAxis.minTickSpacing ?? defaultMinTickSpacing,
  );
  const horizontalTickCount = Math.min(
    maxTickCount,
    Math.max(maxTickCount === 1 ? 1 : 2, Math.floor(plotWidth / minTickSpacing) + 1),
  );

  return {
    padding: {
      top: options.top ?? 8,
      right,
      bottom: options.bottom ?? 24,
      left,
    },
    horizontalTickCount,
    verticalLabelWidth,
  };
}

export function selectEvenlySpacedTicks<T>(values: readonly T[], maxTicks: number): T[] {
  if (maxTicks <= 0 || values.length === 0) return [];
  if (values.length <= maxTicks) return [...values];
  if (maxTicks === 1) return [values[0]!];

  const lastIndex = values.length - 1;
  return Array.from(
    new Set(
      Array.from({ length: maxTicks }, (_, index) =>
        Math.round((index * lastIndex) / (maxTicks - 1)),
      ),
    ),
    (index) => values[index]!,
  );
}

export function fitAxisLabel(
  label: string,
  maxWidth: number,
  measureText: (label: string) => number = measureAxisLabel,
): string {
  if (maxWidth <= 0) return '';
  if (measureText(label) <= maxWidth) return label;

  const characters = Array.from(label);
  const ellipsis = '…';
  if (measureText(ellipsis) > maxWidth) return '';

  let low = 0;
  let high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidate = `${characters.slice(0, middle).join('')}${ellipsis}`;
    if (measureText(candidate) <= maxWidth) low = middle;
    else high = middle - 1;
  }
  return `${characters.slice(0, low).join('')}${ellipsis}`;
}

export function measureAxisLabel(label: string): number {
  const cached = measurementCache.get(label);
  if (cached !== undefined) return cached;

  const measured = getMeasurementContext()?.measureText(label).width ?? estimateTextWidth(label);
  const width = Math.ceil(measured);
  measurementCache.set(label, width);
  return width;
}

function getMeasurementContext(): CanvasRenderingContext2D | null {
  if (measurementContext !== undefined) return measurementContext;
  if (typeof document === 'undefined') {
    measurementContext = null;
    return measurementContext;
  }

  measurementContext = document.createElement('canvas').getContext('2d');
  if (measurementContext) measurementContext.font = axisFont;
  return measurementContext;
}

function estimateTextWidth(label: string): number {
  return Array.from(label).reduce(
    (width, character) => width + (character.codePointAt(0)! > 0xff ? 12 : 7),
    0,
  );
}
