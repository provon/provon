CREATE TABLE IF NOT EXISTS spans (
  project_id VARCHAR NOT NULL,
  id VARCHAR NOT NULL,
  trace_id VARCHAR NOT NULL,
  span_id VARCHAR NOT NULL,
  parent_span_id VARCHAR,
  is_root_span BOOLEAN NOT NULL,
  name VARCHAR NOT NULL,
  kind VARCHAR NOT NULL,
  event_date VARCHAR NOT NULL,
  start_ms BIGINT NOT NULL,
  end_ms BIGINT NOT NULL,
  status VARCHAR NOT NULL,
  user_id VARCHAR,
  user_hash VARCHAR,
  conversation_id VARCHAR,
  task_id VARCHAR,
  task_run_id VARCHAR,
  environment VARCHAR,
  service_name VARCHAR,
  service_version VARCHAR,
  deployment_environment VARCHAR,
  scope_name VARCHAR,
  span_type VARCHAR,
  operation_name VARCHAR,
  provider_name VARCHAR,
  request_model VARCHAR,
  response_model VARCHAR,
  agent_id VARCHAR,
  agent_name VARCHAR,
  workflow_name VARCHAR,
  tool_name VARCHAR,
  tool_type VARCHAR,
  data_source_id VARCHAR,
  output_type VARCHAR,
  server_address VARCHAR,
  response_id VARCHAR,
  stream BOOLEAN,
  error_type VARCHAR,
  input_tokens BIGINT,
  output_tokens BIGINT,
  reasoning_output_tokens BIGINT,
  cache_creation_input_tokens BIGINT,
  cache_read_input_tokens BIGINT,
  input_cost_usd DOUBLE,
  output_cost_usd DOUBLE,
  reasoning_output_cost_usd DOUBLE,
  cache_creation_input_cost_usd DOUBLE,
  cache_read_input_cost_usd DOUBLE,
  total_cost_usd DOUBLE,
  matched_model_name VARCHAR,
  pricing_source VARCHAR,
  input_preview VARCHAR,
  output_preview VARCHAR,
  events_json VARCHAR,
  raw_span_json VARCHAR,
  cost_metadata_json VARCHAR,
  ingested_at BIGINT NOT NULL,
  PRIMARY KEY (project_id, id)
);

CREATE INDEX IF NOT EXISTS spans_project_trace_idx ON spans (project_id, trace_id);
CREATE INDEX IF NOT EXISTS spans_project_task_run_idx ON spans (project_id, task_run_id);
CREATE INDEX IF NOT EXISTS spans_project_task_idx ON spans (project_id, task_id);
CREATE INDEX IF NOT EXISTS spans_project_trace_start_idx
  ON spans (project_id, trace_id, start_ms, span_id);

CREATE TABLE IF NOT EXISTS logs (
  project_id VARCHAR NOT NULL,
  id VARCHAR NOT NULL,
  trace_id VARCHAR,
  span_id VARCHAR,
  event_date VARCHAR NOT NULL,
  time_ms BIGINT NOT NULL,
  observed_time_ms BIGINT,
  severity_text VARCHAR,
  scope_name VARCHAR,
  event_name VARCHAR,
  body_preview VARCHAR,
  ingested_at BIGINT NOT NULL,
  PRIMARY KEY (project_id, id)
);

CREATE INDEX IF NOT EXISTS logs_project_trace_idx ON logs (project_id, trace_id);
CREATE INDEX IF NOT EXISTS logs_project_time_idx ON logs (project_id, time_ms);

CREATE TABLE IF NOT EXISTS metrics (
  project_id VARCHAR NOT NULL,
  id VARCHAR NOT NULL,
  metric_name VARCHAR NOT NULL,
  description VARCHAR,
  unit VARCHAR,
  type VARCHAR NOT NULL,
  event_date VARCHAR NOT NULL,
  start_time_ms BIGINT,
  time_ms BIGINT NOT NULL,
  scope_name VARCHAR,
  value DOUBLE,
  count BIGINT,
  sum DOUBLE,
  min DOUBLE,
  max DOUBLE,
  ingested_at BIGINT NOT NULL,
  PRIMARY KEY (project_id, id)
);

CREATE INDEX IF NOT EXISTS metrics_project_name_idx ON metrics (project_id, metric_name);
CREATE INDEX IF NOT EXISTS metrics_project_time_idx ON metrics (project_id, time_ms);

CREATE TABLE IF NOT EXISTS trace_summaries (
  project_id VARCHAR NOT NULL,
  event_date VARCHAR NOT NULL,
  trace_id VARCHAR NOT NULL,
  root_span_id VARCHAR,
  root_span_name VARCHAR NOT NULL,
  root_span_started_at BIGINT,
  started_at BIGINT NOT NULL,
  finished_at BIGINT,
  duration_ms BIGINT,
  span_count BIGINT NOT NULL,
  error_span_count BIGINT NOT NULL,
  status VARCHAR NOT NULL,
  user_id VARCHAR,
  user_hash VARCHAR,
  conversation_id VARCHAR,
  environments VARCHAR[],
  types VARCHAR[],
  models VARCHAR[],
  providers VARCHAR[],
  agents VARCHAR[],
  workflows VARCHAR[],
  guardrail_hits VARCHAR,
  tools VARCHAR[],
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  reasoning_output_tokens BIGINT NOT NULL DEFAULT 0,
  cache_creation_input_tokens BIGINT NOT NULL DEFAULT 0,
  cache_read_input_tokens BIGINT NOT NULL DEFAULT 0,
  tool_span_count BIGINT NOT NULL DEFAULT 0,
  total_cost_usd DOUBLE NOT NULL DEFAULT 0,
  input_preview VARCHAR,
  output_preview VARCHAR,
  first_ingested_at BIGINT NOT NULL,
  last_ingested_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (project_id, trace_id)
);

CREATE INDEX IF NOT EXISTS trace_summaries_project_started_idx ON trace_summaries (project_id, started_at);
CREATE INDEX IF NOT EXISTS trace_summaries_project_user_idx ON trace_summaries (project_id, user_id, started_at);
CREATE INDEX IF NOT EXISTS trace_summaries_project_conversation_idx ON trace_summaries (project_id, conversation_id, started_at);
CREATE INDEX IF NOT EXISTS trace_summaries_project_status_idx ON trace_summaries (project_id, status, started_at);

CREATE TABLE IF NOT EXISTS usage_facts (
  id VARCHAR NOT NULL,
  organization_id VARCHAR NOT NULL,
  project_id VARCHAR NOT NULL,
  meter VARCHAR NOT NULL,
  metered_object_id VARCHAR NOT NULL,
  units BIGINT NOT NULL,
  requested_model VARCHAR,
  resolved_model VARCHAR,
  input_tokens BIGINT,
  cache_read_input_tokens BIGINT,
  cache_creation_input_tokens BIGINT,
  output_tokens BIGINT,
  reasoning_output_tokens BIGINT,
  occurred_at BIGINT NOT NULL,
  recorded_at BIGINT NOT NULL,
  PRIMARY KEY (project_id, id)
);

CREATE INDEX IF NOT EXISTS usage_facts_project_time_idx ON usage_facts (project_id, meter, occurred_at);
CREATE INDEX IF NOT EXISTS usage_facts_org_time_idx ON usage_facts (organization_id, occurred_at);
