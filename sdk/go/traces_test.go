package provon

import (
	"bytes"
	"context"
	"net/http"
	"strings"
	"testing"
)

func traceSummaryFixture(overrides map[string]any) map[string]any {
	record := map[string]any{
		"trace_id":                    "trace_1",
		"root_span_id":                "span_root",
		"root_span_name":              "root",
		"root_span_started_at":        1,
		"started_at":                  1,
		"finished_at":                 2,
		"duration_ms":                 1,
		"span_count":                  2,
		"error_span_count":            0,
		"status":                      "ok",
		"user_id":                     nil,
		"user_hash":                   nil,
		"conversation_id":             "conv_1",
		"environments":                []any{"prod"},
		"types":                       []any{"agent"},
		"models":                      []any{"gpt"},
		"providers":                   []any{"openai"},
		"agents":                      []any{"claude"},
		"workflows":                   []any{"build"},
		"guardrail_hits":              map[string]any{"pii": 1},
		"input_tokens":                10,
		"output_tokens":               20,
		"reasoning_output_tokens":     0,
		"cache_creation_input_tokens": 0,
		"cache_read_input_tokens":     0,
		"total_tokens":                30,
		"total_cost_usd":              0.01,
		"first_ingested_at":           1,
		"last_ingested_at":            2,
		"updated_at":                  3,
		"input_preview":               "hi",
		"output_preview":              "hello",
	}
	for key, value := range overrides {
		record[key] = value
	}
	return record
}

func overviewSummaryFixture() map[string]any {
	return map[string]any{
		"traceId":        "trace_1",
		"rootSpanId":     "span_root",
		"rootSpanName":   "root",
		"startMs":        1,
		"endMs":          2,
		"durationMs":     1,
		"spanCount":      2,
		"errorSpanCount": 0,
		"totalCostUsd":   nil,
		"environment":    "prod",
		"modelId":        "gpt",
		"providerName":   "openai",
		"spanType":       "invoke_agent",
		"userId":         nil,
		"conversationId": "conv_1",
		"inputPreview":   "hi",
		"outputPreview":  "hello",
	}
}

func spanSummaryFixture() map[string]any {
	return map[string]any{
		"traceId":                   "trace_1",
		"spanId":                    "span_root",
		"parentSpanId":              nil,
		"name":                      "root",
		"kind":                      "INTERNAL",
		"startMs":                   1,
		"endMs":                     2,
		"status":                    "OK",
		"inputCostUsd":              nil,
		"outputCostUsd":             nil,
		"reasoningOutputCostUsd":    nil,
		"cacheCreationInputCostUsd": nil,
		"cacheReadInputCostUsd":     nil,
		"totalCostUsd":              nil,
		"inputTokens":               nil,
		"outputTokens":              nil,
		"reasoningOutputTokens":     nil,
		"cacheCreationInputTokens":  nil,
		"cacheReadInputTokens":      nil,
		"environment":               nil,
		"modelId":                   nil,
		"providerName":              nil,
		"spanType":                  nil,
		"userId":                    nil,
		"conversationId":            nil,
	}
}

func traceSpanFixture() map[string]any {
	return map[string]any{
		"user_id":             nil,
		"conversation_id":     "conv_1",
		"trace_id":            "trace_1",
		"span_id":             "span_root",
		"parent_span_id":      nil,
		"name":                "root",
		"kind":                "INTERNAL",
		"start_ms":            1,
		"end_ms":              2,
		"status":              "OK",
		"attributes":          map[string]any{"gen_ai.operation.name": "invoke_agent"},
		"resource_attributes": map[string]any{"service.name": "agent"},
		"scope_name":          nil,
		"events": []any{
			map[string]any{"name": "ev", "time_ms": 2, "attributes": map[string]any{"ok": true}},
		},
	}
}

func otlpFixture() OtlpTraceExport {
	return OtlpTraceExport{
		ResourceSpans: []OtlpResourceSpans{
			{
				Resource: OtlpResource{
					Attributes: []OtlpKeyValue{
						{Key: "service.name", Value: &OtlpAnyValue{StringValue: stringPtr("agent")}},
					},
				},
				ScopeSpans: []OtlpScopeSpans{
					{
						Scope: OtlpScope{Name: "test"},
						Spans: []OtlpSpan{
							{
								TraceID:           strings.Repeat("a", 32),
								SpanID:            strings.Repeat("b", 16),
								Name:              "tool",
								Kind:              1,
								StartTimeUnixNano: "1700000000000000000",
								EndTimeUnixNano:   "1700000001000000000",
								Status:            OtlpSpanStatus{Code: 1},
							},
						},
					},
				},
			},
		},
	}
}

func TestTracesIngestUploadsOTLPJSONAndParsesResponse(t *testing.T) {
	server, rec := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{
		"partialSuccess": map[string]any{},
		"queued":         true,
		"jobId":          "job_1",
	}))
	client := newTestClient(t, server.URL)
	result, err := client.Traces.Ingest(context.Background(), otlpFixture())
	if err != nil {
		t.Fatalf("Ingest: %v", err)
	}
	if result.JobID != "job_1" || !result.Queued || result.PartialSuccess == nil {
		t.Fatalf("result = %+v", result)
	}
	sent := rec.at(t, 0)
	if sent.method != http.MethodPost || sent.path != "/v1/traces" {
		t.Fatalf("request = %s %s", sent.method, sent.path)
	}
	if got := sent.headers.Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q", got)
	}
	if got := sent.headers.Get("x-provon-record-decision"); got != "" {
		t.Fatalf("record decision = %q, want absent", got)
	}
	body := decodeJSONMap(t, sent.body)
	resourceSpans, ok := body["resourceSpans"].([]any)
	if !ok || len(resourceSpans) != 1 {
		t.Fatalf("resourceSpans = %#v", body["resourceSpans"])
	}

	badServer, _ := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{"queued": true}))
	bad := newTestClient(t, badServer.URL)
	_, err = bad.Traces.Ingest(context.Background(), otlpFixture())
	assertErrorCode(t, err, CodeInvalidResponse)
}

func TestTracesIngestBytesPassesEncodingHeaders(t *testing.T) {
	server, rec := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{
		"partialSuccess": map[string]any{},
		"queued":         true,
		"jobId":          "job_1",
	}))
	client := newTestClient(t, server.URL)
	body := []byte{1, 2, 3}
	result, err := client.Traces.IngestBytes(context.Background(), body, IngestBytesOptions{
		ContentType:     "application/x-protobuf",
		ContentEncoding: "gzip",
		Headers:         map[string]string{"x-extra": "1"},
	})
	if err != nil {
		t.Fatalf("IngestBytes: %v", err)
	}
	if result.JobID != "job_1" {
		t.Fatalf("result = %+v", result)
	}
	sent := rec.at(t, 0)
	if got := sent.headers.Get("Content-Type"); got != "application/x-protobuf" {
		t.Fatalf("Content-Type = %q", got)
	}
	if got := sent.headers.Get("Content-Encoding"); got != "gzip" {
		t.Fatalf("Content-Encoding = %q", got)
	}
	if got := sent.headers.Get("x-extra"); got != "1" {
		t.Fatalf("x-extra = %q", got)
	}
	if !bytes.Equal(sent.body, body) {
		t.Fatalf("body = %v, want %v", sent.body, body)
	}

	_, err = client.Traces.IngestBytes(context.Background(), body, IngestBytesOptions{ContentType: "text/plain"})
	assertErrorCode(t, err, CodeInvalidRequest)
}

func TestTracesListMapsQueryParamsAndParsesSummaries(t *testing.T) {
	server, rec := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{
		"traces":     []any{traceSummaryFixture(nil)},
		"pagination": map[string]any{"limit": 20, "nextCursor": "next"},
	}))
	client := newTestClient(t, server.URL)
	ctx := context.Background()

	result, err := client.Traces.List(ctx, TraceListRequest{
		Query:      "checkout",
		SearchType: []TraceSearchType{TraceSearchSpanName, TraceSearchContent},
		Level:      []TraceLevelFilter{TraceLevelError, TraceLevelUnknown},
		Issue:      "errors",
		Limit:      intPtr(20),
		Cursor:     "cursor_1",
		Filter:     "encoded",
		Range:      "6h",
	})
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	sent := rec.at(t, 0)
	if sent.path != "/v1/traces" {
		t.Fatalf("path = %q", sent.path)
	}
	query := queryValues(t, sent.rawQuery)
	if query["query"] != "checkout" || query["searchType"] != "span-name,content" || query["level"] != "error,unknown" ||
		query["issue"] != "errors" || query["limit"] != "20" || query["cursor"] != "cursor_1" ||
		query["filter"] != "encoded" || query["range"] != "6h" {
		t.Fatalf("query = %#v", query)
	}
	if result.Pagination.Limit != 20 || result.Pagination.NextCursor == nil || *result.Pagination.NextCursor != "next" {
		t.Fatalf("pagination = %+v", result.Pagination)
	}
	summary := result.Traces[0]
	if summary.TraceID != "trace_1" || summary.GuardrailHits["pii"] != 1 || summary.InputPreview == nil || *summary.InputPreview != "hi" {
		t.Fatalf("summary = %+v", summary)
	}

	if _, err := client.Traces.List(ctx, TraceListRequest{}, ProjectOptions{ProjectID: "proj_1"}); err != nil {
		t.Fatalf("List project: %v", err)
	}
	if rec.at(t, 1).path != "/v1/projects/proj_1/traces" {
		t.Fatalf("project path = %q", rec.at(t, 1).path)
	}

	_, err = client.Traces.List(ctx, TraceListRequest{SearchType: []TraceSearchType{"bogus"}})
	assertErrorCode(t, err, CodeInvalidRequest)
	_, err = client.Traces.List(ctx, TraceListRequest{Limit: intPtr(501)})
	assertErrorCode(t, err, CodeInvalidRequest)
	_, err = client.Traces.List(ctx, TraceListRequest{Issue: "other"})
	assertErrorCode(t, err, CodeInvalidRequest)

	missingPaginationServer, _ := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{
		"traces": []any{traceSummaryFixture(nil)},
	}))
	missingPagination := newTestClient(t, missingPaginationServer.URL)
	_, err = missingPagination.Traces.List(context.Background(), TraceListRequest{})
	assertErrorCode(t, err, CodeInvalidResponse)
}

func TestTracesGetReturnsOverview(t *testing.T) {
	server, rec := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{
		"summary":        overviewSummaryFixture(),
		"spanSummaries":  []any{spanSummaryFixture()},
		"spanLimit":      50,
		"nextSpanCursor": nil,
		"hasMoreSpans":   false,
		"totalSpanCount": 1,
	}))
	client := newTestClient(t, server.URL)
	overview, err := client.Traces.Get(context.Background(), "trace_1", TraceOverviewRequest{
		Limit:  intPtr(50),
		Cursor: "span_cursor",
	}, ProjectOptions{ProjectID: "proj_1"})
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	sent := rec.at(t, 0)
	if sent.path != "/v1/projects/proj_1/traces/trace_1" {
		t.Fatalf("path = %q", sent.path)
	}
	query := queryValues(t, sent.rawQuery)
	if query["limit"] != "50" || query["cursor"] != "span_cursor" {
		t.Fatalf("query = %#v", query)
	}
	if overview.Summary.TraceID != "trace_1" {
		t.Fatalf("summary = %+v", overview.Summary)
	}
	if len(overview.SpanSummaries) != 1 || overview.SpanSummaries[0].SpanID != "span_root" || overview.SpanSummaries[0].Kind != SpanKindInternal {
		t.Fatalf("spanSummaries = %+v", overview.SpanSummaries)
	}
	if overview.TotalSpanCount == nil || *overview.TotalSpanCount != 1 {
		t.Fatalf("totalSpanCount = %+v", overview.TotalSpanCount)
	}
	if overview.HasMoreSpans == nil || *overview.HasMoreSpans {
		t.Fatalf("hasMoreSpans = %+v", overview.HasMoreSpans)
	}

	missingServer, _ := newRecordingServer(t, jsonHandler(http.StatusNotFound, map[string]any{
		"error": map[string]any{"code": "TRACE_NOT_FOUND", "message": "Trace not found"},
	}))
	missing := newTestClient(t, missingServer.URL)
	_, err = missing.Traces.Get(context.Background(), "trace_missing", TraceOverviewRequest{})
	provonErr := assertErrorCode(t, err, "TRACE_NOT_FOUND")
	if provonErr.Status != http.StatusNotFound || provonErr.Message != "Trace not found" {
		t.Fatalf("missing trace error = %+v", provonErr)
	}

	invalidServer, _ := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{
		"summary":       nil,
		"spanSummaries": []any{},
	}))
	invalid := newTestClient(t, invalidServer.URL)
	_, err = invalid.Traces.Get(context.Background(), "trace_1", TraceOverviewRequest{})
	assertErrorCode(t, err, CodeInvalidResponse)
}

func TestTracesSpansParsesNormalizedSpanAndPagination(t *testing.T) {
	server, rec := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{
		"spans":      []any{traceSpanFixture()},
		"pagination": map[string]any{"limit": 100, "nextCursor": nil},
	}))
	client := newTestClient(t, server.URL)
	result, err := client.Traces.Spans(context.Background(), "trace_1", TraceSpansRequest{Limit: intPtr(100)})
	if err != nil {
		t.Fatalf("Spans: %v", err)
	}
	sent := rec.at(t, 0)
	if sent.path != "/v1/traces/trace_1/spans" {
		t.Fatalf("path = %q", sent.path)
	}
	if queryValues(t, sent.rawQuery)["limit"] != "100" {
		t.Fatalf("query = %s", sent.rawQuery)
	}
	if len(result.Spans) != 1 {
		t.Fatalf("spans = %d, want 1", len(result.Spans))
	}
	span := result.Spans[0]
	if span.TraceID != "trace_1" || span.Attributes["gen_ai.operation.name"] != "invoke_agent" {
		t.Fatalf("span = %+v", span)
	}
	if len(span.Events) != 1 || span.Events[0].Name != "ev" || span.Events[0].Attributes["ok"] != true {
		t.Fatalf("events = %+v", span.Events)
	}
	if result.Pagination.Limit != 100 || result.Pagination.NextCursor != nil {
		t.Fatalf("pagination = %+v", result.Pagination)
	}

	malformedServer, _ := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{
		"spans":      []any{map[string]any{"trace_id": "trace_1"}},
		"pagination": map[string]any{"limit": 100, "nextCursor": nil},
	}))
	malformed := newTestClient(t, malformedServer.URL)
	_, err = malformed.Traces.Spans(context.Background(), "trace_1", TraceSpansRequest{})
	assertErrorCode(t, err, CodeInvalidResponse)
}
