DELETE FROM dashboard_widgets WHERE kind IN ('search', 'system-topology');
--> statement-breakpoint
UPDATE dashboard_widgets
SET kind = 'query',
    config = CASE kind
      WHEN 'agent-spend' THEN
        '{"query":{"view":"spans","shape":"timeseries","timeBasis":"span_start","metric":"total_cost","dimensions":["service"],"limit":5},"presentation":{"display":"spend_by_agent"}}'
      WHEN 'hourly-usage' THEN
        '{"query":{"view":"spans","shape":"timeseries","timeBasis":"span_start","metric":"model_input_tokens"},"presentation":{"display":"token_usage"}}'
    END
WHERE kind IN ('agent-spend', 'hourly-usage');
