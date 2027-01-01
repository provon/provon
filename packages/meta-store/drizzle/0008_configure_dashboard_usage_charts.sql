UPDATE dashboard_widgets
SET config = json_set(
  config,
  '$.query.autoTimeBucket', json('true'),
  '$.presentation.display', 'distribution_trend',
  '$.presentation.timeZone', 'UTC',
  '$.presentation.distribution', json('{
    "shareTitle":"Spend share (USD)",
    "trendTitle":"Spend trend (USD)",
    "totalLabel":"Total spend",
    "remainderLabel":"Other agents"
  }')
)
WHERE kind = 'query' AND json_extract(config, '$.presentation.display') = 'spend_by_agent';
--> statement-breakpoint
UPDATE dashboard_widgets
SET title = CASE title WHEN 'Hourly token usage' THEN 'Token usage' ELSE title END,
    config = json_set(
      config,
      '$.query.autoTimeBucket', json('true'),
      '$.query.additionalMetrics', json('["model_output_tokens"]'),
      '$.presentation.display', 'bar',
      '$.presentation.seriesLayout', 'stacked',
      '$.presentation.timeZone', 'UTC'
    )
WHERE kind = 'query' AND json_extract(config, '$.presentation.display') = 'token_usage';
