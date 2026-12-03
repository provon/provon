import { describe, expect, it } from 'vitest';
import { comparisonContext, metricSupportState } from './metric-support';

describe('comparisonContext', () => {
  it('names the selected range as the compared window', () => {
    expect(comparisonContext('24h')).toBe('vs previous 24h');
    expect(comparisonContext('7d')).toBe('vs previous 7d');
  });

  it('has no comparison for all time', () => {
    expect(comparisonContext('all')).toBeNull();
  });

  it('uses a generic label for custom intervals', () => {
    expect(comparisonContext('1730000000000-1730086400000')).toBe('vs previous period');
  });
});

describe('metricSupportState', () => {
  it('stays silent without a trend or a comparable window', () => {
    expect(metricSupportState(null, 'total_traces', '24h')).toEqual({ kind: 'none' });
    expect(
      metricSupportState(
        {
          currentValue: 80,
          priorValue: 0,
          direction: 'up',
          percentDelta: null,
          absoluteDelta: 80,
          isGood: null,
        },
        'total_traces',
        'all',
      ),
    ).toEqual({ kind: 'none' });
  });

  it('stays silent when both windows are zero', () => {
    expect(
      metricSupportState(
        {
          currentValue: 0,
          priorValue: 0,
          direction: 'flat',
          percentDelta: null,
          absoluteDelta: 0,
          isGood: null,
        },
        'failed_conversations',
        '24h',
      ),
    ).toEqual({ kind: 'none' });
  });

  it('labels the first value of a real prior window as New', () => {
    expect(
      metricSupportState(
        {
          currentValue: 7,
          priorValue: 0,
          direction: 'up',
          percentDelta: null,
          absoluteDelta: 7,
          isGood: false,
        },
        'failed_conversations',
        '24h',
      ),
    ).toEqual({ kind: 'new', tone: 'bad' });
  });

  it('keeps a neutral New for non-failure metrics', () => {
    expect(
      metricSupportState(
        {
          currentValue: 80,
          priorValue: 0,
          direction: 'up',
          percentDelta: null,
          absoluteDelta: 80,
          isGood: true,
        },
        'total_conversations',
        '24h',
      ),
    ).toEqual({ kind: 'new', tone: 'neutral' });
  });

  it('reports steady when both windows match', () => {
    expect(
      metricSupportState(
        {
          currentValue: 5,
          priorValue: 5,
          direction: 'flat',
          percentDelta: 0,
          absoluteDelta: 0,
          isGood: null,
        },
        'total_conversations',
        '7d',
      ),
    ).toEqual({ kind: 'steady', context: 'vs previous 7d' });
  });

  it('formats a percentage trend with its improvement tone', () => {
    expect(
      metricSupportState(
        {
          currentValue: 8,
          priorValue: 7,
          direction: 'up',
          percentDelta: 12.34,
          absoluteDelta: 1,
          isGood: false,
        },
        'error_rate',
        '24h',
      ),
    ).toEqual({
      kind: 'trend',
      direction: 'up',
      value: '+12.3%',
      tone: 'bad',
      context: 'vs previous 24h',
    });
  });

  it('keeps neutral trends neutral', () => {
    expect(
      metricSupportState(
        {
          currentValue: 4.83,
          priorValue: 3.63,
          direction: 'up',
          percentDelta: 33.1,
          absoluteDelta: 1.2,
          isGood: null,
        },
        'total_cost',
        '24h',
      ),
    ).toMatchObject({ kind: 'trend', tone: 'neutral', value: '+33.1%' });
  });
});
