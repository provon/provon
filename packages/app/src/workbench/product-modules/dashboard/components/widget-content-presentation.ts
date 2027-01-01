import type { WidgetDisplay } from '@provon/observability/dashboards/definition';

export interface WidgetContentPresentation {
  cardOverflow: string;
  contentClass: string;
}

/**
 * Per-display layout chrome for the widget card body. Kept explicit
 * (no title/regex guessing) so new displays opt in here.
 */
export function widgetContentPresentation(display: WidgetDisplay): WidgetContentPresentation {
  if (display === 'distribution_trend') {
    return {
      cardOverflow: 'overflow-visible',
      contentClass: 'justify-start overflow-visible px-5 pb-3 gap-1.5',
    };
  }
  if (display === 'table') {
    return {
      cardOverflow: 'overflow-hidden',
      contentClass: 'justify-start overflow-hidden p-0',
    };
  }
  if (display === 'list') {
    return {
      cardOverflow: 'overflow-visible',
      contentClass: 'justify-start overflow-visible p-0 gap-0',
    };
  }
  if (display === 'summary' || display === 'metric') {
    return {
      cardOverflow: 'overflow-visible',
      contentClass: 'justify-start overflow-visible px-5 pt-1 pb-3 gap-0',
    };
  }
  return {
    cardOverflow: 'overflow-visible',
    contentClass: 'justify-center overflow-visible p-3 gap-2.5',
  };
}
