import { describe, expect, it } from 'vitest';
import {
  createCartesianChartLayout,
  fitAxisLabel,
  selectEvenlySpacedTicks,
} from './cartesian-chart-layout';

const measureText = (label: string) => Array.from(label).length * 8;

describe('responsive cartesian chart layout', () => {
  it('preserves horizontal edge labels and a minimum plot area', () => {
    const layout = createCartesianChartLayout({
      containerWidth: 240,
      horizontalAxis: {
        edgeLabels: ['09/20 00:00', '09/21 00:00'],
        minTickSpacing: 96,
        maxTickCount: 6,
      },
      verticalAxis: {
        labels: ['0', '0.5', '1.0ms'],
        minLabelWidth: 28,
        maxLabelWidth: 72,
      },
      measureText,
    });

    expect(layout.padding).toEqual({ top: 8, right: 52, bottom: 24, left: 52 });
    expect(layout.horizontalTickCount).toBe(2);
    expect(240 - layout.padding.left - layout.padding.right).toBeGreaterThanOrEqual(72);
  });

  it('scales tick density with available width', () => {
    const narrow = createCartesianChartLayout({
      containerWidth: 260,
      horizontalAxis: { edgeLabels: ['01/01', '01/02'], minTickSpacing: 80, maxTickCount: 6 },
      verticalAxis: { labels: ['0', '100'] },
      measureText,
    });
    const wide = createCartesianChartLayout({
      containerWidth: 720,
      horizontalAxis: { edgeLabels: ['01/01', '01/02'], minTickSpacing: 80, maxTickCount: 6 },
      verticalAxis: { labels: ['0', '100'] },
      measureText,
    });

    expect(narrow.horizontalTickCount).toBe(3);
    expect(wide.horizontalTickCount).toBe(6);

    const single = createCartesianChartLayout({
      containerWidth: 240,
      horizontalAxis: { edgeLabels: ['0', '1'], maxTickCount: 1 },
      verticalAxis: { labels: ['0'] },
      measureText,
    });
    expect(single.horizontalTickCount).toBe(1);
  });

  it('caps category labels so long multilingual text cannot consume the plot', () => {
    const layout = createCartesianChartLayout({
      containerWidth: 260,
      horizontalAxis: { edgeLabels: ['0', '20,000,000'], maxTickCount: 4 },
      verticalAxis: {
        labels: [
          '非常长的分类名称'.repeat(10),
          '非常に長いカテゴリ名'.repeat(8),
          '매우긴범주이름-라벨'.repeat(6),
          'اسم-فئة-طويل-جداً'.repeat(6),
          'cafétéria-ñ-ü'.repeat(20),
        ],
        minLabelWidth: 60,
        maxLabelWidth: 176,
      },
      minPlotWidth: 72,
      measureText,
    });

    expect(layout.verticalLabelWidth).toBe(128);
    expect(layout.padding.right).toBe(48);
    expect(260 - layout.padding.left - layout.padding.right).toBe(72);
  });

  it('selects evenly spaced ticks while preserving both endpoints', () => {
    const values = Array.from({ length: 24 }, (_, index) => index);

    expect(selectEvenlySpacedTicks(values, 4)).toEqual([0, 8, 15, 23]);
    expect(selectEvenlySpacedTicks(values, 1)).toEqual([0]);
    expect(selectEvenlySpacedTicks(values.slice(0, 3), 4)).toEqual([0, 1, 2]);
    expect(selectEvenlySpacedTicks([], 4)).toEqual([]);
  });

  it('ellipsizes labels to the measured width budget', () => {
    expect(fitAxisLabel('text-embedding-3-small', 72, measureText)).toBe('text-emb…');
    expect(fitAxisLabel('customer', 72, measureText)).toBe('customer');
    expect(fitAxisLabel('客户服务', 24, measureText)).toBe('客户…');
    expect(fitAxisLabel('カスタムサービス', 24, measureText)).toBe('カス…');
    expect(fitAxisLabel('고객센터', 24, measureText)).toBe('고객…');
    expect(fitAxisLabel('العملاء', 24, measureText)).toBe('ال…');
    expect(fitAxisLabel('cafétéria', 48, measureText)).toBe('cafét…');
    expect(fitAxisLabel('naïve-résumé', 48, measureText)).toBe('naïve…');
  });
});
