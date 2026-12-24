package provon

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestGuardDecideNormalizesRequestAndReturnsAllowVerdict(t *testing.T) {
	server, rec := newRecordingServer(t, signedGuardHandler(t, nil))
	client := newTestClient(t, server.URL)

	verdict, err := client.Guard.Decide(context.Background(), GuardRequest{
		ConversationID: "conv_1",
		ToolCall: ToolCall{
			Kind:      KindShell,
			Name:      "  Bash  ",
			Arguments: map[string]any{"command": "npm test"},
		},
		Delta: []TranscriptEntry{
			UserMessage("Run tests", WithEntryID("m1")),
			AssistantMessage("Sure", WithEntryID("m2")),
		},
		Source:    SourceClaude,
		Workspace: &WorkspaceInfo{CWD: "/repo"},
	})
	if err != nil {
		t.Fatalf("Decide: %v", err)
	}
	if verdict.Decision != DecisionAllow || !verdict.Allowed || verdict.Failed || verdict.Reason != "" || verdict.Error != nil {
		t.Fatalf("verdict = %+v, want allow", verdict)
	}
	if verdict.Evaluation == nil || !verdict.Evaluation.Allowed {
		t.Fatalf("evaluation = %+v, want allowed", verdict.Evaluation)
	}

	sent := rec.at(t, 0)
	if sent.method != http.MethodPost || sent.path != "/v1/guard" {
		t.Fatalf("request = %s %s, want POST /v1/guard", sent.method, sent.path)
	}
	if got := sent.headers.Get("Authorization"); got != "Bearer "+testAPIKey {
		t.Fatalf("Authorization = %q", got)
	}
	if got := sent.headers.Get("x-provon-record-decision"); got != "1" {
		t.Fatalf("x-provon-record-decision = %q, want 1", got)
	}
	if got := sent.headers.Get("x-otel-trace-id"); got != "" {
		t.Fatalf("x-otel-trace-id = %q, want empty", got)
	}
	assertJSONEqual(t, sent.body, map[string]any{
		"conversationId": "conv_1",
		"toolCall": map[string]any{
			"kind":      "shell",
			"name":      "Bash",
			"arguments": map[string]any{"command": "npm test"},
		},
		"delta": []any{
			map[string]any{"kind": "user", "source": "root_user", "text": "Run tests", "id": "m1"},
			map[string]any{"kind": "assistant", "text": "Sure", "id": "m2"},
		},
		"source":    "claude",
		"workspace": map[string]any{"cwd": "/repo"},
	})
}

func TestGuardDecideUsesProjectTraceAndRecordDecisionOptions(t *testing.T) {
	server, rec := newRecordingServer(t, signedGuardHandler(t, nil))
	client := newTestClient(t, server.URL)
	_, err := client.Guard.Decide(context.Background(), GuardRequest{
		ConversationID: "conv_1",
		ToolCall:       ToolCall{Kind: KindShell, Name: "Bash", Arguments: map[string]any{"command": "ls"}},
	}, GuardOptions{
		ProjectID:      "proj 1",
		TraceID:        strings.Repeat("a", 32),
		ParentSpanID:   strings.Repeat("b", 16),
		RecordDecision: boolPtr(false),
		Headers:        map[string]string{"x-call": "1"},
	})
	if err != nil {
		t.Fatalf("Decide: %v", err)
	}
	sent := rec.at(t, 0)
	if sent.path != "/v1/projects/proj%201/guard" {
		t.Fatalf("path = %q", sent.path)
	}
	if got := sent.headers.Get("x-otel-trace-id"); got != strings.Repeat("a", 32) {
		t.Fatalf("trace header = %q", got)
	}
	if got := sent.headers.Get("x-otel-parent-span-id"); got != strings.Repeat("b", 16) {
		t.Fatalf("parent span header = %q", got)
	}
	if got := sent.headers.Get("x-call"); got != "1" {
		t.Fatalf("call header = %q", got)
	}
	if got := sent.headers.Get("x-provon-record-decision"); got != "" {
		t.Fatalf("record decision = %q, want absent", got)
	}
}

func TestGuardDecideRespectsStaticRecordDecisionHeader(t *testing.T) {
	server, rec := newRecordingServer(t, signedGuardHandler(t, nil))
	client := newTestClient(t, server.URL, WithHeaders(map[string]string{"X-Provon-Record-Decision": "0"}))
	if _, err := client.Guard.Decide(context.Background(), GuardRequest{
		ConversationID: "conv_1",
		ToolCall:       ToolCall{Kind: KindShell, Name: "Bash"},
	}); err != nil {
		t.Fatalf("Decide: %v", err)
	}
	if got := rec.at(t, 0).headers.Get("x-provon-record-decision"); got != "0" {
		t.Fatalf("record decision = %q, want 0", got)
	}
}

func TestGuardDecideFlattensConditionalToolCallsAndRejectsMisplacedFields(t *testing.T) {
	server, rec := newRecordingServer(t, signedGuardHandler(t, nil))
	client := newTestClient(t, server.URL)
	ctx := context.Background()

	if _, err := client.Guard.Decide(ctx, GuardRequest{
		ConversationID: "conv_1",
		ToolCall: ToolCall{
			Kind:      KindMCP,
			Name:      "search",
			MCP:       &McpTarget{Server: "github", Tool: "search", Connector: "github"},
			Arguments: map[string]any{"query": "repo:provon"},
		},
	}); err != nil {
		t.Fatalf("Decide mcp: %v", err)
	}
	assertJSONEqual(t, rec.at(t, 0).body, map[string]any{
		"conversationId": "conv_1",
		"toolCall": map[string]any{
			"kind":      "mcp",
			"name":      "search",
			"arguments": map[string]any{"query": "repo:provon"},
			"mcp":       map[string]any{"server": "github", "tool": "search", "connector": "github"},
		},
	})

	if _, err := client.Guard.Decide(ctx, GuardRequest{
		ConversationID: "conv_1",
		ToolCall: ToolCall{
			Kind:    KindNetwork,
			Name:    "fetch",
			Network: &NetworkTarget{Host: "example.com", Protocol: "https", Port: intPtr(443)},
		},
	}); err != nil {
		t.Fatalf("Decide network: %v", err)
	}
	assertJSONEqual(t, rec.at(t, 1).body, map[string]any{
		"conversationId": "conv_1",
		"toolCall": map[string]any{
			"kind":      "network",
			"name":      "fetch",
			"arguments": map[string]any{},
			"network":   map[string]any{"host": "example.com", "protocol": "https", "port": 443},
		},
	})

	if _, err := client.Guard.Decide(ctx, GuardRequest{
		ConversationID: "conv_1",
		ToolCall:       ToolCall{Kind: KindFileWrite, Name: "Write", Files: []string{"/repo/a.ts"}},
	}); err != nil {
		t.Fatalf("Decide file_write: %v", err)
	}
	assertJSONEqual(t, rec.at(t, 2).body, map[string]any{
		"conversationId": "conv_1",
		"toolCall": map[string]any{
			"kind":      "file_write",
			"name":      "Write",
			"arguments": map[string]any{},
			"files":     []any{"/repo/a.ts"},
		},
	})

	before := rec.len()
	_, err := client.Guard.Decide(ctx, GuardRequest{
		ConversationID: "conv_1",
		ToolCall:       ToolCall{Kind: KindMCP, Name: "search"},
	})
	assertErrorCode(t, err, CodeInvalidRequest)
	_, err = client.Guard.Decide(ctx, GuardRequest{
		ConversationID: "conv_1",
		ToolCall:       ToolCall{Kind: KindShell, Name: "Bash", MCP: &McpTarget{Server: "github"}},
	})
	assertErrorCode(t, err, CodeInvalidRequest)
	_, err = client.Guard.Decide(ctx, GuardRequest{
		ConversationID: "conv_1",
		ToolCall:       ToolCall{Kind: KindNetwork, Name: "fetch"},
	})
	assertErrorCode(t, err, CodeInvalidRequest)
	if rec.len() != before {
		t.Fatalf("rejected requests were sent: %d -> %d", before, rec.len())
	}
}

func TestGuardDecideRejectsNonJSONArgumentsBeforeRequest(t *testing.T) {
	server, rec := newRecordingServer(t, signedGuardHandler(t, nil))
	client := newTestClient(t, server.URL)
	_, err := client.Guard.Decide(context.Background(), GuardRequest{
		ConversationID: "conv_1",
		ToolCall: ToolCall{
			Kind:      KindShell,
			Name:      "Bash",
			Arguments: map[string]any{"score": math.NaN()},
		},
	}, GuardOptions{OnFailure: FailureOpen})
	assertErrorCode(t, err, CodeInvalidRequest)
	if rec.len() != 0 {
		t.Fatalf("requests = %d, want 0", rec.len())
	}
}

func TestGuardDecideAppliesFailureHandling(t *testing.T) {
	apiFailure := jsonHandler(http.StatusServiceUnavailable, map[string]any{
		"error": map[string]any{"code": "SETTINGS_UNAVAILABLE", "message": "settings down"},
	})
	request := GuardRequest{
		ConversationID: "conv_1",
		ToolCall:       ToolCall{Kind: KindShell, Name: "Bash"},
	}

	throwingServer, _ := newRecordingServer(t, apiFailure)
	throwing := newTestClient(t, throwingServer.URL)
	_, err := throwing.Guard.Decide(context.Background(), request)
	provonErr := assertErrorCode(t, err, "SETTINGS_UNAVAILABLE")
	if provonErr.Status != http.StatusServiceUnavailable || provonErr.Message != "settings down" {
		t.Fatalf("error = %+v", provonErr)
	}

	openServer, _ := newRecordingServer(t, apiFailure)
	open := newTestClient(t, openServer.URL, WithFailureHandling(FailureOpen))
	verdict, err := open.Guard.Decide(context.Background(), request)
	if err != nil {
		t.Fatalf("open Decide: %v", err)
	}
	if verdict.Decision != DecisionAllow || !verdict.Allowed || !verdict.Failed || verdict.Reason != "" || verdict.Evaluation != nil {
		t.Fatalf("open verdict = %+v", verdict)
	}
	if verdict.Error == nil || verdict.Error.Code != "SETTINGS_UNAVAILABLE" || verdict.Error.Status != 503 || verdict.Error.Message != "settings down" {
		t.Fatalf("open error = %+v", verdict.Error)
	}

	closedServer, _ := newRecordingServer(t, apiFailure)
	closed := newTestClient(t, closedServer.URL, WithFailureHandling(FailureClosed))
	closedVerdict, err := closed.Guard.Decide(context.Background(), request)
	if err != nil {
		t.Fatalf("closed Decide: %v", err)
	}
	if closedVerdict.Decision != DecisionDeny || closedVerdict.Allowed || !closedVerdict.Failed || closedVerdict.Reason != "settings down" || closedVerdict.Evaluation != nil {
		t.Fatalf("closed verdict = %+v", closedVerdict)
	}
	if closedVerdict.Error == nil || closedVerdict.Error.Code != "SETTINGS_UNAVAILABLE" {
		t.Fatalf("closed error = %+v", closedVerdict.Error)
	}
}

func TestGuardDecideAlwaysDeniesAuthAndPayloadRejections(t *testing.T) {
	request := GuardRequest{
		ConversationID: "conv_1",
		ToolCall:       ToolCall{Kind: KindShell, Name: "Bash"},
	}
	for _, status := range []int{http.StatusUnauthorized, http.StatusForbidden, http.StatusRequestEntityTooLarge} {
		server, _ := newRecordingServer(t, jsonHandler(status, map[string]any{"message": "blocked"}))
		client := newTestClient(t, server.URL, WithFailureHandling(FailureOpen))
		verdict, err := client.Guard.Decide(context.Background(), request)
		if err != nil {
			t.Fatalf("status %d: %v", status, err)
		}
		if verdict.Decision != DecisionDeny || verdict.Allowed || !verdict.Failed || verdict.Reason != "blocked" {
			t.Fatalf("status %d verdict = %+v", status, verdict)
		}
		if verdict.Error == nil || verdict.Error.Status != status || verdict.Error.Message != "blocked" {
			t.Fatalf("status %d error = %+v", status, verdict.Error)
		}
	}

	fallbackServer, _ := newRecordingServer(t, jsonHandler(http.StatusRequestEntityTooLarge, map[string]any{
		"error": map[string]any{"code": "PAYLOAD_TOO_LARGE"},
	}))
	client := newTestClient(t, fallbackServer.URL, WithFailureHandling(FailureOpen))
	verdict, err := client.Guard.Decide(context.Background(), request)
	if err != nil {
		t.Fatalf("Decide: %v", err)
	}
	if verdict.Decision != DecisionDeny || verdict.Reason != reasonTooLarge {
		t.Fatalf("fallback verdict = %+v", verdict)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

func TestGuardDecideMapsNetworkTimeoutAndAbortFailures(t *testing.T) {
	request := GuardRequest{
		ConversationID: "conv_1",
		ToolCall:       ToolCall{Kind: KindShell, Name: "Bash"},
	}

	networkClient, err := NewClient(testAPIKey, WithHTTPClient(&http.Client{
		Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
			return nil, errors.New("boom")
		}),
	}), WithFailureHandling(FailureOpen))
	if err != nil {
		t.Fatal(err)
	}
	networkVerdict, err := networkClient.Guard.Decide(context.Background(), request)
	if err != nil {
		t.Fatalf("network Decide: %v", err)
	}
	if networkVerdict.Decision != DecisionAllow || !networkVerdict.Failed || networkVerdict.Error == nil || networkVerdict.Error.Code != CodeNetworkError {
		t.Fatalf("network verdict = %+v", networkVerdict)
	}

	slowServer, _ := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	})
	timeoutClient := newTestClient(t, slowServer.URL, WithTimeout(10*time.Millisecond))
	_, err = timeoutClient.Guard.Decide(context.Background(), request)
	assertErrorCode(t, err, CodeTimeout)

	abortedCtx, cancel := context.WithCancel(context.Background())
	cancel()
	cancelServer, _ := newRecordingServer(t, signedGuardHandler(t, nil))
	cancelClient := newTestClient(t, cancelServer.URL, WithFailureHandling(FailureOpen))
	_, err = cancelClient.Guard.Decide(abortedCtx, request)
	assertErrorCode(t, err, CodeAborted)
}

func TestGuardDecideClassifiesStatusesAndAskPolicy(t *testing.T) {
	request := GuardRequest{
		ConversationID: "conv_1",
		ToolCall:       ToolCall{Kind: KindShell, Name: "Bash"},
	}

	notEvaluatedServer, _ := newRecordingServer(t, signedGuardHandler(t, map[string]any{
		"status":   "not_evaluated",
		"decision": "allow",
	}))
	notEvaluated := newTestClient(t, notEvaluatedServer.URL)
	verdict, err := notEvaluated.Guard.Decide(context.Background(), request)
	if err != nil {
		t.Fatalf("Decide: %v", err)
	}
	if verdict.Decision != DecisionAllow || !verdict.Allowed || !verdict.Failed || verdict.Evaluation == nil || verdict.Evaluation.Status != StatusNotEvaluated {
		t.Fatalf("not_evaluated verdict = %+v", verdict)
	}
	closedVerdict, err := notEvaluated.Guard.Decide(context.Background(), request, GuardOptions{OnFailure: FailureClosed})
	if err != nil {
		t.Fatalf("closed Decide: %v", err)
	}
	if closedVerdict.Decision != DecisionDeny || closedVerdict.Allowed || !closedVerdict.Failed || closedVerdict.Reason != reasonNotEvaluated {
		t.Fatalf("closed not_evaluated = %+v", closedVerdict)
	}
	if closedVerdict.Evaluation == nil || closedVerdict.Evaluation.Status != StatusNotEvaluated {
		t.Fatalf("closed evaluation = %+v", closedVerdict.Evaluation)
	}
	openVerdict, err := notEvaluated.Guard.Decide(context.Background(), request, GuardOptions{OnFailure: FailureOpen})
	if err != nil {
		t.Fatalf("open Decide: %v", err)
	}
	if openVerdict.Decision != DecisionAllow || !openVerdict.Allowed || !openVerdict.Failed {
		t.Fatalf("open not_evaluated = %+v", openVerdict)
	}

	failedServer, _ := newRecordingServer(t, signedGuardHandler(t, map[string]any{
		"status":   "failed",
		"decision": "deny",
		"reason":   nil,
		"failure": map[string]any{
			"kind":      "timeout",
			"retryable": true,
			"message":   "review timed out",
		},
	}))
	failedClient := newTestClient(t, failedServer.URL)
	failedVerdict, err := failedClient.Guard.Decide(context.Background(), request)
	if err != nil {
		t.Fatalf("failed Decide: %v", err)
	}
	if failedVerdict.Decision != DecisionDeny || !failedVerdict.Failed || failedVerdict.Reason != "review timed out" {
		t.Fatalf("failed verdict = %+v", failedVerdict)
	}

	askServer, _ := newRecordingServer(t, signedGuardHandler(t, map[string]any{
		"decision": "ask",
		"reason":   nil,
	}))
	askClient := newTestClient(t, askServer.URL)
	defaultAsk, err := askClient.Guard.Decide(context.Background(), request)
	if err != nil {
		t.Fatalf("ask Decide: %v", err)
	}
	if defaultAsk.Decision != DecisionDeny || defaultAsk.Allowed || defaultAsk.Failed || defaultAsk.Reason != reasonAskDenied {
		t.Fatalf("default ask = %+v", defaultAsk)
	}
	surfacedAsk, err := askClient.Guard.Decide(context.Background(), request, GuardOptions{OnAsk: AskPolicyReturn})
	if err != nil {
		t.Fatalf("return ask Decide: %v", err)
	}
	if surfacedAsk.Decision != DecisionAsk || surfacedAsk.Allowed || surfacedAsk.Failed {
		t.Fatalf("return ask = %+v", surfacedAsk)
	}
}

func TestGuardDecideDeniesActionHashMismatch(t *testing.T) {
	server, _ := newRecordingServer(t, jsonHandler(http.StatusOK, evaluationPayload("sha256:deadbeef", nil)))
	client := newTestClient(t, server.URL)
	verdict, err := client.Guard.Decide(context.Background(), GuardRequest{
		ConversationID: "conv_1",
		ToolCall:       ToolCall{Kind: KindShell, Name: "Bash", Arguments: map[string]any{"command": "npm test"}},
	}, GuardOptions{OnFailure: FailureThrow})
	if err != nil {
		t.Fatalf("Decide: %v", err)
	}
	if verdict.Decision != DecisionDeny || verdict.Allowed || !verdict.Failed || verdict.Evaluation != nil {
		t.Fatalf("verdict = %+v", verdict)
	}
	if verdict.Reason != reasonHashMismatch {
		t.Fatalf("reason = %q", verdict.Reason)
	}
	if verdict.Error == nil || verdict.Error.Code != codeActionHashMismatch || verdict.Error.Message != reasonHashMismatch || verdict.Error.Status != 0 {
		t.Fatalf("error = %+v", verdict.Error)
	}
}

func TestGuardDecideHandlesMalformedSuccessResponse(t *testing.T) {
	malformed := func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"evaluationId": "ev_1", "decision": "allow"})
	}
	request := GuardRequest{
		ConversationID: "conv_1",
		ToolCall:       ToolCall{Kind: KindShell, Name: "Bash"},
	}

	throwingServer, _ := newRecordingServer(t, malformed)
	throwing := newTestClient(t, throwingServer.URL)
	_, err := throwing.Guard.Decide(context.Background(), request)
	assertErrorCode(t, err, CodeInvalidResponse)

	openServer, _ := newRecordingServer(t, malformed)
	open := newTestClient(t, openServer.URL, WithFailureHandling(FailureOpen))
	verdict, err := open.Guard.Decide(context.Background(), request)
	if err != nil {
		t.Fatalf("open Decide: %v", err)
	}
	if verdict.Decision != DecisionAllow || !verdict.Failed || verdict.Error == nil || verdict.Error.Code != CodeInvalidResponse {
		t.Fatalf("open verdict = %+v", verdict)
	}
}

func TestGuardDecideRetriesCursorRejectionWithoutCursor(t *testing.T) {
	var calls int32
	server, rec := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
		if atomic.AddInt32(&calls, 1) == 1 {
			writeJSON(w, http.StatusBadRequest, map[string]any{
				"error": map[string]any{
					"code":    "INVALID_GUARD_REQUEST",
					"message": "cursor does not match conversationId",
					"details": map[string]any{"field": "cursor"},
				},
			})
			return
		}
		body := readRequestBodyMap(t, r)
		writeJSON(w, http.StatusOK, evaluationPayload(actionHashForBody(t, body), map[string]any{"cursor": "cur_new"}))
	})
	client := newTestClient(t, server.URL)
	verdict, err := client.Guard.Decide(context.Background(), GuardRequest{
		ConversationID: "conv_1",
		Cursor:         "stale",
		ToolCall:       ToolCall{Kind: KindShell, Name: "Bash", Arguments: map[string]any{"command": "npm test"}},
	})
	if err != nil {
		t.Fatalf("Decide: %v", err)
	}
	if verdict.Decision != DecisionAllow {
		t.Fatalf("verdict = %+v", verdict)
	}
	if rec.len() != 2 {
		t.Fatalf("requests = %d, want 2", rec.len())
	}
	first := decodeJSONMap(t, rec.at(t, 0).body)
	if first["cursor"] != "stale" {
		t.Fatalf("first cursor = %#v", first["cursor"])
	}
	second := decodeJSONMap(t, rec.at(t, 1).body)
	if _, ok := second["cursor"]; ok {
		t.Fatalf("retry body still has cursor: %#v", second)
	}
}

func TestGuardDecideEnvelopeValidatesAndVerifiesActionHash(t *testing.T) {
	server, rec := newRecordingServer(t, signedGuardHandler(t, nil))
	client := newTestClient(t, server.URL)
	envelope := map[string]any{
		"conversationId": "conv_raw",
		"toolCall": map[string]any{
			"kind":      "shell",
			"name":      "Bash",
			"arguments": map[string]any{"command": "npm test"},
		},
		"delta": []any{
			map[string]any{"kind": "user", "source": "root_user", "text": "run"},
		},
	}
	verdict, err := client.Guard.DecideEnvelope(context.Background(), envelope)
	if err != nil {
		t.Fatalf("DecideEnvelope: %v", err)
	}
	if verdict.Decision != DecisionAllow {
		t.Fatalf("verdict = %+v", verdict)
	}
	assertJSONEqual(t, rec.at(t, 0).body, envelope)

	_, err = client.Guard.DecideEnvelope(context.Background(), map[string]any{"conversationId": "conv_raw"})
	assertErrorCode(t, err, CodeInvalidRequest)
}

func TestGuardOptionsAndClientConfigurationValidation(t *testing.T) {
	server, _ := newRecordingServer(t, signedGuardHandler(t, nil))
	client := newTestClient(t, server.URL)
	request := GuardRequest{
		ConversationID: "conv_1",
		ToolCall:       ToolCall{Kind: KindShell, Name: "Bash"},
	}
	_, err := client.Guard.Decide(context.Background(), request, GuardOptions{OnAsk: AskPolicy("maybe")})
	assertErrorCode(t, err, CodeInvalidRequest)
	_, err = client.Guard.Decide(context.Background(), request, GuardOptions{OnFailure: FailureHandling("sometimes")})
	assertErrorCode(t, err, CodeInvalidRequest)

	if client.Guard.FailureHandling() != FailureThrow {
		t.Fatalf("default failure handling = %q", client.Guard.FailureHandling())
	}
	_, err = NewClient("")
	assertErrorCode(t, err, CodeInvalidConfiguration)
	_, err = NewClient("pvk", WithFailureHandling("sometimes"))
	assertErrorCode(t, err, CodeInvalidConfiguration)
	_, err = NewClient("pvk", WithBaseURL("  "))
	assertErrorCode(t, err, CodeInvalidConfiguration)
}
