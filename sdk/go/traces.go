package provon

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

var (
	spanKinds        = []string{"INTERNAL", "SERVER", "CLIENT", "PRODUCER", "CONSUMER"}
	spanStatuses     = []string{"UNSET", "OK", "ERROR"}
	traceSearchTypes = []string{
		"trace-id",
		"span-id",
		"user-id",
		"conversation-id",
		"span-name",
		"operation-name",
		"content",
		"input",
		"output",
	}
	traceLevels = []string{"ok", "error", "unknown"}
)

// TracesAPI implements the /v1/traces... route family.
type TracesAPI struct {
	transport *transport
}

func newTracesAPI(httpTransport *transport) *TracesAPI {
	return &TracesAPI{transport: httpTransport}
}

// Ingest uploads an OTLP JSON trace export through POST /v1/traces.
func (t *TracesAPI) Ingest(ctx context.Context, request OtlpTraceExport, options ...RequestOptions) (*TraceIngestResult, error) {
	callOptions := firstRequestOptions(options)
	if request.ResourceSpans == nil {
		return nil, invalidRequest("resourceSpans must be an array.")
	}
	body, err := normalizeJSONObject(request, "OTLP trace export")
	if err != nil {
		return nil, err
	}
	response, err := t.transport.requestJSON(ctx, transportInput{
		method:      http.MethodPost,
		path:        "/v1/traces",
		hasJSONBody: true,
		jsonBody:    body,
		headers:     callOptions.Headers,
	})
	if err != nil {
		return nil, err
	}
	return parseTraceIngestResult(response)
}

// IngestBytes uploads an already encoded OTLP JSON or protobuf body.
func (t *TracesAPI) IngestBytes(ctx context.Context, body []byte, options IngestBytesOptions) (*TraceIngestResult, error) {
	if options.ContentType != "application/json" && options.ContentType != "application/x-protobuf" {
		return nil, invalidRequest("contentType must be \"application/json\" or \"application/x-protobuf\".")
	}
	if options.ContentEncoding != "" && options.ContentEncoding != "identity" && options.ContentEncoding != "gzip" && options.ContentEncoding != "deflate" {
		return nil, invalidRequest("contentEncoding must be \"identity\", \"gzip\" or \"deflate\".")
	}
	if body == nil {
		body = []byte{}
	}
	response, err := t.transport.requestJSON(ctx, transportInput{
		method:          http.MethodPost,
		path:            "/v1/traces",
		bytesBody:       body,
		contentType:     options.ContentType,
		contentEncoding: options.ContentEncoding,
		headers:         options.Headers,
	})
	if err != nil {
		return nil, err
	}
	return parseTraceIngestResult(response)
}

// List lists traces and their summary metrics.
func (t *TracesAPI) List(ctx context.Context, request TraceListRequest, options ...ProjectOptions) (*TraceList, error) {
	callOptions := firstProjectOptions(options)
	query := url.Values{}
	if request.Limit != nil {
		limit, err := validateTraceLimit(*request.Limit)
		if err != nil {
			return nil, err
		}
		query.Set("limit", strconv.Itoa(limit))
	}
	if request.Cursor != "" {
		query.Set("cursor", request.Cursor)
	}
	if request.Query != "" {
		query.Set("query", request.Query)
	}
	if len(request.SearchType) > 0 {
		values := make([]string, 0, len(request.SearchType))
		for _, item := range request.SearchType {
			if err := validateEnumString(string(item), traceSearchTypes, "searchType must contain: "+strings.Join(traceSearchTypes, ", ")+"."); err != nil {
				return nil, err
			}
			values = append(values, string(item))
		}
		query.Set("searchType", joinComma(values))
	}
	if len(request.Level) > 0 {
		values := make([]string, 0, len(request.Level))
		for _, item := range request.Level {
			if err := validateEnumString(string(item), traceLevels, "level must contain: "+strings.Join(traceLevels, ", ")+"."); err != nil {
				return nil, err
			}
			values = append(values, string(item))
		}
		query.Set("level", joinComma(values))
	}
	if request.Issue != "" {
		if request.Issue != "errors" && request.Issue != "guardrails" {
			return nil, invalidRequest("issue must be \"errors\" or \"guardrails\".")
		}
		query.Set("issue", request.Issue)
	}
	if request.Filter != "" {
		query.Set("filter", request.Filter)
	}
	if request.Range != "" {
		query.Set("range", request.Range)
	}

	response, err := t.transport.requestJSON(ctx, transportInput{
		method:  http.MethodGet,
		path:    tracesPath(callOptions.ProjectID, ""),
		query:   query,
		headers: callOptions.Headers,
	})
	if err != nil {
		return nil, err
	}
	payload, err := parseRecord(response, "response")
	if err != nil {
		return nil, err
	}
	traceItems, err := requireArray(payload, "traces", "response")
	if err != nil {
		return nil, err
	}
	traces := make([]TraceSummary, 0, len(traceItems))
	for index, item := range traceItems {
		summary, err := parseTraceSummary(item, "response.traces["+strconv.Itoa(index)+"]")
		if err != nil {
			return nil, err
		}
		traces = append(traces, summary)
	}
	paginationValue, err := requireField(payload, "pagination", "response")
	if err != nil {
		return nil, err
	}
	pagination, err := parsePagination(paginationValue, "response.pagination")
	if err != nil {
		return nil, err
	}
	return &TraceList{Traces: traces, Pagination: pagination}, nil
}

// Get fetches one trace overview.
func (t *TracesAPI) Get(ctx context.Context, traceID string, request TraceOverviewRequest, options ...ProjectOptions) (*TraceOverview, error) {
	callOptions := firstProjectOptions(options)
	if traceID == "" {
		return nil, invalidRequest("traceId must be a non-empty string.")
	}
	query := url.Values{}
	if request.Limit != nil {
		limit, err := validateTraceLimit(*request.Limit)
		if err != nil {
			return nil, err
		}
		query.Set("limit", strconv.Itoa(limit))
	}
	if request.Cursor != "" {
		query.Set("cursor", request.Cursor)
	}
	response, err := t.transport.requestJSON(ctx, transportInput{
		method:  http.MethodGet,
		path:    tracesPath(callOptions.ProjectID, "/"+encodePathSegment(traceID)),
		query:   query,
		headers: callOptions.Headers,
	})
	if err != nil {
		return nil, err
	}
	return parseTraceOverview(response)
}

// Spans fetches normalized spans for one trace.
func (t *TracesAPI) Spans(ctx context.Context, traceID string, request TraceSpansRequest, options ...ProjectOptions) (*TraceSpanList, error) {
	callOptions := firstProjectOptions(options)
	if traceID == "" {
		return nil, invalidRequest("traceId must be a non-empty string.")
	}
	query := url.Values{}
	if request.Limit != nil {
		limit, err := validateTraceLimit(*request.Limit)
		if err != nil {
			return nil, err
		}
		query.Set("limit", strconv.Itoa(limit))
	}
	if request.Cursor != "" {
		query.Set("cursor", request.Cursor)
	}
	response, err := t.transport.requestJSON(ctx, transportInput{
		method:  http.MethodGet,
		path:    tracesPath(callOptions.ProjectID, "/"+encodePathSegment(traceID)+"/spans"),
		query:   query,
		headers: callOptions.Headers,
	})
	if err != nil {
		return nil, err
	}
	payload, err := parseRecord(response, "response")
	if err != nil {
		return nil, err
	}
	spanItems, err := requireArray(payload, "spans", "response")
	if err != nil {
		return nil, err
	}
	spans := make([]TraceSpan, 0, len(spanItems))
	for index, item := range spanItems {
		span, err := parseTraceSpan(item, "response.spans["+strconv.Itoa(index)+"]")
		if err != nil {
			return nil, err
		}
		spans = append(spans, span)
	}
	paginationValue, err := requireField(payload, "pagination", "response")
	if err != nil {
		return nil, err
	}
	pagination, err := parsePagination(paginationValue, "response.pagination")
	if err != nil {
		return nil, err
	}
	return &TraceSpanList{Spans: spans, Pagination: pagination}, nil
}

func firstRequestOptions(options []RequestOptions) RequestOptions {
	if len(options) > 0 {
		return options[0]
	}
	return RequestOptions{}
}

func tracesPath(projectID, suffix string) string {
	if projectID != "" {
		return "/v1/projects/" + encodePathSegment(projectID) + "/traces" + suffix
	}
	return "/v1/traces" + suffix
}

func validateTraceLimit(limit int) (int, error) {
	if limit < 1 || limit > 500 {
		return 0, invalidRequest("limit must be an integer between 1 and 500.")
	}
	return limit, nil
}

func validateEnumString(value string, allowed []string, message string) error {
	for _, candidate := range allowed {
		if value == candidate {
			return nil
		}
	}
	return invalidRequest(message)
}

func parseTraceIngestResult(value any) (*TraceIngestResult, error) {
	payload, err := parseRecord(value, "response")
	if err != nil {
		return nil, err
	}
	partialValue, err := requireField(payload, "partialSuccess", "response")
	if err != nil {
		return nil, err
	}
	partial, err := parseRecord(partialValue, "response.partialSuccess")
	if err != nil {
		return nil, err
	}
	queued, err := requireBool(payload, "queued", "response")
	if err != nil {
		return nil, err
	}
	jobID, err := requireString(payload, "jobId", "response")
	if err != nil {
		return nil, err
	}
	return &TraceIngestResult{PartialSuccess: partial, Queued: queued, JobID: jobID}, nil
}

func parseTraceSummary(value any, path string) (TraceSummary, error) {
	raw, err := parseRecord(value, path)
	if err != nil {
		return TraceSummary{}, err
	}
	summary := TraceSummary{}
	if summary.TraceID, err = requireString(raw, "trace_id", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.RootSpanID, err = requireNullableString(raw, "root_span_id", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.RootSpanName, err = requireString(raw, "root_span_name", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.RootSpanStartedAt, err = requireNullableInt64(raw, "root_span_started_at", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.StartedAt, err = requireInt64(raw, "started_at", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.FinishedAt, err = requireNullableInt64(raw, "finished_at", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.DurationMS, err = requireNullableInt64(raw, "duration_ms", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.SpanCount, err = requireInt64(raw, "span_count", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.ErrorSpanCount, err = requireInt64(raw, "error_span_count", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.Status, err = requireString(raw, "status", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.UserID, err = requireNullableString(raw, "user_id", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.UserHash, err = requireNullableString(raw, "user_hash", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.ConversationID, err = requireNullableString(raw, "conversation_id", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.Environments, err = requireStringArray(raw, "environments", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.Types, err = requireStringArray(raw, "types", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.Models, err = requireStringArray(raw, "models", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.Providers, err = requireStringArray(raw, "providers", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.Agents, err = requireStringArray(raw, "agents", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.Workflows, err = requireStringArray(raw, "workflows", path); err != nil {
		return TraceSummary{}, err
	}
	hitsValue, err := requireField(raw, "guardrail_hits", path)
	if err != nil {
		return TraceSummary{}, err
	}
	hitsRecord, err := parseRecord(hitsValue, path+".guardrail_hits")
	if err != nil {
		return TraceSummary{}, err
	}
	summary.GuardrailHits = make(map[string]int64, len(hitsRecord))
	for key, item := range hitsRecord {
		parsed, err := parseInt64Value(item, path+".guardrail_hits."+key)
		if err != nil {
			return TraceSummary{}, err
		}
		summary.GuardrailHits[key] = parsed
	}
	if summary.InputTokens, err = requireInt64(raw, "input_tokens", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.OutputTokens, err = requireInt64(raw, "output_tokens", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.ReasoningOutputTokens, err = requireInt64(raw, "reasoning_output_tokens", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.CacheCreationInputTokens, err = requireInt64(raw, "cache_creation_input_tokens", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.CacheReadInputTokens, err = requireInt64(raw, "cache_read_input_tokens", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.TotalTokens, err = requireInt64(raw, "total_tokens", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.TotalCostUSD, err = requireNumber(raw, "total_cost_usd", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.FirstIngestedAt, err = requireInt64(raw, "first_ingested_at", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.LastIngestedAt, err = requireInt64(raw, "last_ingested_at", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.UpdatedAt, err = requireInt64(raw, "updated_at", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.InputPreview, err = requireNullableString(raw, "input_preview", path); err != nil {
		return TraceSummary{}, err
	}
	if summary.OutputPreview, err = requireNullableString(raw, "output_preview", path); err != nil {
		return TraceSummary{}, err
	}
	return summary, nil
}

func parseTraceOverview(value any) (*TraceOverview, error) {
	raw, err := parseRecord(value, "response")
	if err != nil {
		return nil, err
	}
	summaryValue, err := requireField(raw, "summary", "response")
	if err != nil {
		return nil, err
	}
	summary, err := parseTraceOverviewSummary(summaryValue, "response.summary")
	if err != nil {
		return nil, err
	}
	spanSummaryItems, err := requireArray(raw, "spanSummaries", "response")
	if err != nil {
		return nil, err
	}
	spanSummaries := make([]TraceSpanSummary, 0, len(spanSummaryItems))
	for index, item := range spanSummaryItems {
		parsed, err := parseTraceSpanSummary(item, "response.spanSummaries["+strconv.Itoa(index)+"]")
		if err != nil {
			return nil, err
		}
		spanSummaries = append(spanSummaries, parsed)
	}
	overview := &TraceOverview{Summary: summary, SpanSummaries: spanSummaries}
	if spanLimitValue, ok := raw["spanLimit"]; ok {
		if spanLimitValue == nil {
			overview.SpanLimit = nil
		} else {
			parsed, err := parseInt64Value(spanLimitValue, "response.spanLimit")
			if err != nil {
				return nil, err
			}
			value := int(parsed)
			overview.SpanLimit = &value
		}
	}
	if cursorValue, ok := raw["nextSpanCursor"]; ok {
		if cursorValue == nil {
			overview.NextSpanCursor = nil
		} else {
			parsed, err := parseStringValue(cursorValue, "response.nextSpanCursor")
			if err != nil {
				return nil, err
			}
			overview.NextSpanCursor = &parsed
		}
	}
	if hasMore, ok, err := optionalBool(raw, "hasMoreSpans", "response"); err != nil {
		return nil, err
	} else if ok {
		overview.HasMoreSpans = &hasMore
	}
	if totalValue, ok := raw["totalSpanCount"]; ok {
		parsed, err := parseInt64Value(totalValue, "response.totalSpanCount")
		if err != nil {
			return nil, err
		}
		overview.TotalSpanCount = &parsed
	}
	return overview, nil
}

func parseTraceOverviewSummary(value any, path string) (TraceOverviewSummary, error) {
	raw, err := parseRecord(value, path)
	if err != nil {
		return TraceOverviewSummary{}, err
	}
	summary := TraceOverviewSummary{}
	if summary.TraceID, err = requireString(raw, "traceId", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.RootSpanID, err = requireNullableString(raw, "rootSpanId", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.RootSpanName, err = requireNullableString(raw, "rootSpanName", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.StartMS, err = requireInt64(raw, "startMs", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.EndMS, err = requireInt64(raw, "endMs", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.DurationMS, err = requireInt64(raw, "durationMs", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.SpanCount, err = requireInt64(raw, "spanCount", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.ErrorSpanCount, err = requireInt64(raw, "errorSpanCount", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.TotalCostUSD, err = requireNullableNumber(raw, "totalCostUsd", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.Environment, err = requireNullableString(raw, "environment", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.ModelID, err = requireNullableString(raw, "modelId", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.ProviderName, err = requireNullableString(raw, "providerName", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.SpanType, err = requireNullableString(raw, "spanType", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.UserID, err = requireNullableString(raw, "userId", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.ConversationID, err = requireNullableString(raw, "conversationId", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.InputPreview, err = requireNullableString(raw, "inputPreview", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	if summary.OutputPreview, err = requireNullableString(raw, "outputPreview", path); err != nil {
		return TraceOverviewSummary{}, err
	}
	return summary, nil
}

func parseTraceSpanSummary(value any, path string) (TraceSpanSummary, error) {
	raw, err := parseRecord(value, path)
	if err != nil {
		return TraceSpanSummary{}, err
	}
	summary := TraceSpanSummary{}
	if summary.TraceID, err = requireString(raw, "traceId", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.SpanID, err = requireString(raw, "spanId", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.ParentSpanID, err = requireNullableString(raw, "parentSpanId", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.Name, err = requireString(raw, "name", path); err != nil {
		return TraceSpanSummary{}, err
	}
	kind, err := requireEnum(raw, "kind", path, spanKinds)
	if err != nil {
		return TraceSpanSummary{}, err
	}
	summary.Kind = SpanKind(kind)
	if summary.StartMS, err = requireInt64(raw, "startMs", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.EndMS, err = requireInt64(raw, "endMs", path); err != nil {
		return TraceSpanSummary{}, err
	}
	status, err := requireEnum(raw, "status", path, spanStatuses)
	if err != nil {
		return TraceSpanSummary{}, err
	}
	summary.Status = SpanStatusCode(status)
	if summary.InputCostUSD, err = requireNullableNumber(raw, "inputCostUsd", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.OutputCostUSD, err = requireNullableNumber(raw, "outputCostUsd", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.ReasoningOutputCostUSD, err = requireNullableNumber(raw, "reasoningOutputCostUsd", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.CacheCreationInputCostUSD, err = requireNullableNumber(raw, "cacheCreationInputCostUsd", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.CacheReadInputCostUSD, err = requireNullableNumber(raw, "cacheReadInputCostUsd", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.TotalCostUSD, err = requireNullableNumber(raw, "totalCostUsd", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.InputTokens, err = requireNullableInt64(raw, "inputTokens", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.OutputTokens, err = requireNullableInt64(raw, "outputTokens", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.ReasoningOutputTokens, err = requireNullableInt64(raw, "reasoningOutputTokens", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.CacheCreationInputTokens, err = requireNullableInt64(raw, "cacheCreationInputTokens", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.CacheReadInputTokens, err = requireNullableInt64(raw, "cacheReadInputTokens", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.Environment, err = requireNullableString(raw, "environment", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.ModelID, err = requireNullableString(raw, "modelId", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.ProviderName, err = requireNullableString(raw, "providerName", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.SpanType, err = requireNullableString(raw, "spanType", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.UserID, err = requireNullableString(raw, "userId", path); err != nil {
		return TraceSpanSummary{}, err
	}
	if summary.ConversationID, err = requireNullableString(raw, "conversationId", path); err != nil {
		return TraceSpanSummary{}, err
	}
	return summary, nil
}

func parseTraceSpan(value any, path string) (TraceSpan, error) {
	raw, err := parseRecord(value, path)
	if err != nil {
		return TraceSpan{}, err
	}
	span := TraceSpan{}
	if span.UserID, err = requireNullableString(raw, "user_id", path); err != nil {
		return TraceSpan{}, err
	}
	if span.ConversationID, err = requireNullableString(raw, "conversation_id", path); err != nil {
		return TraceSpan{}, err
	}
	if span.TraceID, err = requireString(raw, "trace_id", path); err != nil {
		return TraceSpan{}, err
	}
	if span.SpanID, err = requireString(raw, "span_id", path); err != nil {
		return TraceSpan{}, err
	}
	if span.ParentSpanID, err = requireNullableString(raw, "parent_span_id", path); err != nil {
		return TraceSpan{}, err
	}
	if span.Name, err = requireString(raw, "name", path); err != nil {
		return TraceSpan{}, err
	}
	kind, err := requireEnum(raw, "kind", path, spanKinds)
	if err != nil {
		return TraceSpan{}, err
	}
	span.Kind = SpanKind(kind)
	if span.StartMS, err = requireInt64(raw, "start_ms", path); err != nil {
		return TraceSpan{}, err
	}
	if span.EndMS, err = requireInt64(raw, "end_ms", path); err != nil {
		return TraceSpan{}, err
	}
	status, err := requireEnum(raw, "status", path, spanStatuses)
	if err != nil {
		return TraceSpan{}, err
	}
	span.Status = SpanStatusCode(status)
	attributesValue, err := requireField(raw, "attributes", path)
	if err != nil {
		return TraceSpan{}, err
	}
	if span.Attributes, err = parseRecord(attributesValue, path+".attributes"); err != nil {
		return TraceSpan{}, err
	}
	resourceValue, err := requireField(raw, "resource_attributes", path)
	if err != nil {
		return TraceSpan{}, err
	}
	if span.ResourceAttributes, err = parseRecord(resourceValue, path+".resource_attributes"); err != nil {
		return TraceSpan{}, err
	}
	if span.ScopeName, err = requireNullableString(raw, "scope_name", path); err != nil {
		return TraceSpan{}, err
	}
	eventItems, err := requireArray(raw, "events", path)
	if err != nil {
		return TraceSpan{}, err
	}
	span.Events = make([]TraceSpanEvent, 0, len(eventItems))
	for index, item := range eventItems {
		eventPath := path + ".events[" + strconv.Itoa(index) + "]"
		eventRecord, err := parseRecord(item, eventPath)
		if err != nil {
			return TraceSpan{}, err
		}
		name, err := requireString(eventRecord, "name", eventPath)
		if err != nil {
			return TraceSpan{}, err
		}
		timeMS, err := requireInt64(eventRecord, "time_ms", eventPath)
		if err != nil {
			return TraceSpan{}, err
		}
		attributesValue, err := requireField(eventRecord, "attributes", eventPath)
		if err != nil {
			return TraceSpan{}, err
		}
		attributes, err := parseRecord(attributesValue, eventPath+".attributes")
		if err != nil {
			return TraceSpan{}, err
		}
		span.Events = append(span.Events, TraceSpanEvent{Name: name, TimeMS: timeMS, Attributes: attributes})
	}
	if user, ok := raw["user"]; ok {
		span.User = user
	}
	if genAI, ok := raw["gen_ai"]; ok {
		span.GenAI = genAI
	}
	return span, nil
}
