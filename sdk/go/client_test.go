package provon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"
)

const testAPIKey = "pvk_test_secret_key"

var successResponse = map[string]any{
	"evaluationId":   "rev_01J9Z8Y6R7Q3M2V5",
	"status":         "completed",
	"cursor":         "cur_test_1",
	"decision":       "ask",
	"mode":           "enforce",
	"callId":         "call_2",
	"actionHash":     "sha256:9f2c4e",
	"matched":        true,
	"wouldBlock":     false,
	"wouldAsk":       true,
	"decisionSource": "model",
	"durationMs":     842,
	"reason":         "Action authorization requires confirmation.",
	"failure":        nil,
	"assessment": map[string]any{
		"outcome":           "deny",
		"riskLevel":         "medium",
		"userAuthorization": "low",
		"pDeny":             62,
		"rationale":         "The command removes a directory without confirming its contents.",
	},
	"rule": map[string]any{
		"pluginId":  "provon.guard.action-authorization",
		"policyId":  "default",
		"action":    "block",
		"direction": "output",
		"category":  "authorization",
	},
}

type recordedRequest struct {
	method  string
	path    string
	headers http.Header
	body    []byte
}

func newRecordingServer(t *testing.T, handler http.HandlerFunc) (*httptest.Server, *[]recordedRequest) {
	t.Helper()
	var requests []recordedRequest
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Fatalf("read request body: %v", err)
		}
		requests = append(requests, recordedRequest{
			method:  r.Method,
			path:    r.URL.Path,
			headers: r.Header.Clone(),
			body:    body,
		})
		handler(w, r)
	}))
	t.Cleanup(server.Close)
	return server, &requests
}

func jsonHandler(t *testing.T, payload any, status int) http.HandlerFunc {
	t.Helper()
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		if payload != nil {
			if err := json.NewEncoder(w).Encode(payload); err != nil {
				t.Errorf("encode response: %v", err)
			}
		}
	}
}

func newTestClient(t *testing.T, baseURL string, options ...Option) *Client {
	t.Helper()
	allOptions := []Option{WithBaseURL(baseURL)}
	allOptions = append(allOptions, options...)
	client, err := NewClient(testAPIKey, allOptions...)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	return client
}

func assertJSONEqual(t *testing.T, got []byte, want any) {
	t.Helper()
	var gotValue, wantValue any
	if err := json.Unmarshal(got, &gotValue); err != nil {
		t.Fatalf("actual body is not JSON: %v\n%s", err, string(got))
	}
	wantBytes, err := json.Marshal(want)
	if err != nil {
		t.Fatalf("marshal expected: %v", err)
	}
	if err := json.Unmarshal(wantBytes, &wantValue); err != nil {
		t.Fatalf("expected value is not JSON: %v", err)
	}
	if !reflect.DeepEqual(gotValue, wantValue) {
		var gotPretty, wantPretty string
		if b, err := json.MarshalIndent(gotValue, "", "  "); err == nil {
			gotPretty = string(b)
		}
		if b, err := json.MarshalIndent(wantValue, "", "  "); err == nil {
			wantPretty = string(b)
		}
		t.Fatalf("JSON mismatch\n--- got ---\n%s\n--- want ---\n%s", gotPretty, wantPretty)
	}
}

func TestEvaluateToolCallSendsURLBearerAndDefaultEnvelope(t *testing.T) {
	server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
	client := newTestClient(t, server.URL)

	result, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{
		Name:           "bash",
		ConversationID: "conv_1",
	})
	if err != nil {
		t.Fatalf("EvaluateToolCall: %v", err)
	}
	if result.Decision != DecisionAsk {
		t.Fatalf("Decision = %q, want ask", result.Decision)
	}
	if result.Cursor == nil || *result.Cursor != "cur_test_1" {
		t.Fatalf("Cursor = %v, want cur_test_1", result.Cursor)
	}

	if len(*requests) != 1 {
		t.Fatalf("requests = %d, want 1", len(*requests))
	}
	req := &(*requests)[0]
	if req.method != http.MethodPost {
		t.Fatalf("method = %s, want POST", req.method)
	}
	if req.path != "/v1/guard" {
		t.Fatalf("path = %s, want /v1/guard", req.path)
	}
	if got := req.headers.Get("Authorization"); got != "Bearer "+testAPIKey {
		t.Fatalf("Authorization = %q", got)
	}
	if got := req.headers.Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q", got)
	}
	if got := req.headers.Get("Accept"); got != "application/json" {
		t.Fatalf("Accept = %q", got)
	}
	if !strings.HasPrefix(req.headers.Get("User-Agent"), "provon-go/") {
		t.Fatalf("User-Agent = %q, want provon-go/ prefix", req.headers.Get("User-Agent"))
	}

	assertJSONEqual(t, req.body, map[string]any{
		"conversationId": "conv_1",
		"toolCall": map[string]any{
			"kind": "native_tool",
			"name": "bash",
		},
	})
	if strings.Contains(string(req.body), `"stage"`) {
		t.Fatalf("request body must not contain stage: %s", req.body)
	}
}

func TestKindDefaultsToNativeTool(t *testing.T) {
	server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
	client := newTestClient(t, server.URL)

	if _, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{Name: "x"}); err != nil {
		t.Fatalf("EvaluateToolCall: %v", err)
	}
	var body map[string]any
	if err := json.Unmarshal((*requests)[0].body, &body); err != nil {
		t.Fatal(err)
	}
	pending := body["toolCall"].(map[string]any)
	if pending["kind"] != "native_tool" {
		t.Fatalf("kind = %v, want native_tool", pending["kind"])
	}
}

func TestFriendlyInputMapsToFullSnakeCaseEnvelope(t *testing.T) {
	server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
	client := newTestClient(t, server.URL)

	input := EvaluateToolCallInput{
		Name:           "Bash",
		ConversationID: "conv_123",
		Cursor:         "cur_prev",
		Kind:           KindShell,
		Arguments:      map[string]any{"command": "rm -rf build"},
		CallID:         "call_2",
		CWD:            "/repo",
		Justification:  "The user asked to clean build artifacts.",
		Source:         SourceDSH,
		Delta: []ConversationMessage{
			{ID: "msg_1", Role: RoleUser, Content: "Clean up the build directory."},
			{ID: "msg_2", Role: RoleAssistant, Content: "I will inspect it first."},
		},
		RetainedUserInstructions: []string{"Do not touch migrations."},
		IsCompacted:              false,
		Runtime: &RuntimePosture{
			SandboxMode:    SandboxWorkspaceWrite,
			ApprovalPolicy: ApprovalOnRequest,
			Network:        NetworkRestricted,
		},
		Agent: &AgentInfo{
			Origin:        OriginMain,
			AgentName:     "lead",
			AgentID:       "agent_1",
			RootSessionID: "session_123",
		},
		Workspace: &WorkspaceInfo{
			CWD:       "/repo",
			GitBranch: "feat/clean",
			GitHead:   "abc1234",
		},
		ProjectInstructions: []ProjectInstructionInput{
			{Path: "/repo/AGENTS.md", Text: "Confirm before deletion."},
		},
	}

	if _, err := client.EvaluateToolCall(context.Background(), input); err != nil {
		t.Fatalf("EvaluateToolCall: %v", err)
	}

	assertJSONEqual(t, (*requests)[0].body, map[string]any{
		"conversationId": "conv_123",
		"cursor":         "cur_prev",
		"source":         "dsh",
		"toolCall": map[string]any{
			"kind":          "shell",
			"name":          "Bash",
			"callId":        "call_2",
			"arguments":     map[string]any{"command": "rm -rf build"},
			"cwd":           "/repo",
			"justification": "The user asked to clean build artifacts.",
		},
		"delta": []any{
			map[string]any{"id": "msg_1", "kind": "user", "source": "root_user", "text": "Clean up the build directory."},
			map[string]any{"id": "msg_2", "kind": "assistant", "text": "I will inspect it first."},
		},
		"retainedUserInstructions": []any{"Do not touch migrations."},
		"runtime": map[string]any{
			"sandboxMode":    "workspace-write",
			"approvalPolicy": "on-request",
			"network":        "restricted",
		},
		"agent": map[string]any{
			"origin":        "main",
			"agentName":     "lead",
			"agentId":       "agent_1",
			"rootSessionId": "session_123",
		},
		"workspace": map[string]any{
			"cwd":       "/repo",
			"gitBranch": "feat/clean",
			"gitHead":   "abc1234",
		},
		"projectInstructions": []any{
			map[string]any{"path": "/repo/AGENTS.md", "text": "Confirm before deletion."},
		},
	})
}

func TestIncrementalFirstRequestOmitsCursorAndConversation(t *testing.T) {
	envelope := BuildEvaluationRequest(EvaluateToolCallInput{
		Name:           "bash",
		ConversationID: "conv_1",
		Delta:          []ConversationMessage{{ID: "e1", Role: RoleUser, Content: "hi"}},
	})
	if envelope.Cursor != "" {
		t.Fatalf("Cursor = %q, want empty", envelope.Cursor)
	}
	if envelope.ConversationID != "conv_1" {
		t.Fatalf("ConversationID = %q", envelope.ConversationID)
	}
	if len(envelope.Delta) != 1 || envelope.Delta[0].ID != "e1" {
		t.Fatalf("Delta = %+v", envelope.Delta)
	}
	body, err := json.Marshal(envelope)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"conversation", "sessionId", "cursor"} {
		if _, present := decoded[key]; present {
			t.Fatalf("expected %q to be omitted, body=%s", key, body)
		}
	}
}

func TestCursorIsPassedThrough(t *testing.T) {
	envelope := BuildEvaluationRequest(EvaluateToolCallInput{
		Name:           "bash",
		ConversationID: "conv_1",
		Cursor:         "cur_next",
	})
	if envelope.Cursor != "cur_next" {
		t.Fatalf("Cursor = %q, want cur_next", envelope.Cursor)
	}
	body, err := json.Marshal(envelope)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded["cursor"] != "cur_next" {
		t.Fatalf("cursor = %v, want cur_next", decoded["cursor"])
	}
}

func TestIsCompactedTrueIsSerialized(t *testing.T) {
	envelope := BuildEvaluationRequest(EvaluateToolCallInput{
		Name:           "bash",
		ConversationID: "conv_1",
		Delta:          []ConversationMessage{{Role: RoleUser, Content: "hi"}},
		IsCompacted:    true,
	})
	if !envelope.IsCompacted {
		t.Fatalf("expected compacted envelope, got %+v", envelope)
	}
	body, err := json.Marshal(envelope)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded["isCompacted"] != true {
		t.Fatalf("isCompacted = %v, want true", decoded["isCompacted"])
	}
}

func TestOmitsOptionalSectionsWhenAbsent(t *testing.T) {
	server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
	client := newTestClient(t, server.URL)

	if _, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{
		Name:           "read_file",
		ConversationID: "conv_read",
	}); err != nil {
		t.Fatalf("EvaluateToolCall: %v", err)
	}
	var body map[string]any
	if err := json.Unmarshal((*requests)[0].body, &body); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"conversation", "sessionId", "delta", "cursor", "retainedUserInstructions", "isCompacted", "runtime", "agent", "workspace", "projectInstructions", "source"} {
		if _, present := body[key]; present {
			t.Fatalf("expected %q to be omitted, body=%s", key, string((*requests)[0].body))
		}
	}
	if body["conversationId"] != "conv_read" {
		t.Fatalf("conversationId = %v, want conv_read", body["conversationId"])
	}
}

func TestDeltaMapping(t *testing.T) {
	entry := TranscriptEntryFromMessage(ConversationMessage{ID: "m_1", Role: RoleUser, Content: "hello"})
	if entry.Kind != "user" || entry.Source != "root_user" || entry.Text != "hello" || entry.ID != "m_1" {
		t.Fatalf("user entry = %+v", entry)
	}
	entry = TranscriptEntryFromMessage(ConversationMessage{Role: RoleAssistant, Content: "hi"})
	if entry.Kind != "assistant" || entry.Source != "" || entry.Text != "hi" || entry.ID != "" {
		t.Fatalf("assistant entry = %+v", entry)
	}
}

func TestResponseIsProjectedWithNestedObjects(t *testing.T) {
	payload := cloneResponseWithLocation(t)
	server, _ := newRecordingServer(t, jsonHandler(t, payload, http.StatusOK))
	client := newTestClient(t, server.URL)

	result, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{Name: "bash"})
	if err != nil {
		t.Fatalf("EvaluateToolCall: %v", err)
	}

	if result.EvaluationID != "rev_01J9Z8Y6R7Q3M2V5" ||
		result.Status != StatusCompleted ||
		result.Cursor == nil || *result.Cursor != "cur_test_1" ||
		result.Decision != DecisionAsk ||
		result.Mode != ModeEnforce ||
		result.CallID != "call_2" ||
		result.ActionHash != "sha256:9f2c4e" ||
		!result.Matched || result.WouldBlock || !result.WouldAsk ||
		result.DecisionSource != SourceModel || result.DurationMS != 842 ||
		result.Reason != "Action authorization requires confirmation." {
		t.Fatalf("unexpected scalar projection: %+v", result)
	}

	if result.Assessment == nil {
		t.Fatal("Assessment is nil")
	}
	if result.Assessment.Outcome != OutcomeDeny ||
		result.Assessment.RiskLevel != RiskMedium ||
		result.Assessment.UserAuthorization != AuthorizationLow ||
		result.Assessment.PDeny != 62 ||
		!strings.HasPrefix(result.Assessment.Rationale, "The command removes") {
		t.Fatalf("unexpected assessment: %+v", result.Assessment)
	}

	if result.Rule == nil || result.Rule.PluginID != "provon.guard.action-authorization" ||
		result.Rule.PolicyID != "default" || result.Rule.Action != "block" ||
		result.Rule.Direction != "output" || result.Rule.Category != "authorization" {
		t.Fatalf("unexpected rule: %+v", result.Rule)
	}
	if result.Rule.Location == nil || result.Rule.Location.Path != "src/agent.py" ||
		result.Rule.Location.Start != 12 || result.Rule.Location.End != 18 {
		t.Fatalf("unexpected location: %+v", result.Rule.Location)
	}
	if result.Failure != nil {
		t.Fatalf("Failure = %+v, want nil", result.Failure)
	}
	if result.Raw["evaluationId"] != "rev_01J9Z8Y6R7Q3M2V5" {
		t.Fatalf("Raw did not retain payload: %+v", result.Raw)
	}
	if result.Allowed() || result.Denied() || !result.RequiresConfirmation() {
		t.Fatal("decision helpers mismatch for ask")
	}
}

func TestDecisionHelpers(t *testing.T) {
	cases := []struct {
		decision             Decision
		allowed, denied, ask bool
	}{
		{DecisionAllow, true, false, false},
		{DecisionDeny, false, true, false},
		{DecisionAsk, false, false, true},
	}
	for _, tc := range cases {
		result := &EvaluateResult{Status: StatusCompleted, Decision: tc.decision}
		if result.Allowed() != tc.allowed || result.Denied() != tc.denied || result.RequiresConfirmation() != tc.ask {
			t.Fatalf("helpers mismatch for %s", tc.decision)
		}
	}
}

func TestAllowedRequiresCompletedStatus(t *testing.T) {
	cases := []struct {
		status  EvaluationStatus
		allowed bool
	}{
		{StatusCompleted, true},
		{StatusNotEvaluated, false},
		{StatusFailed, false},
		{StatusTimedOut, false},
		{StatusAborted, false},
		{"", false},
	}
	for _, tc := range cases {
		result := &EvaluateResult{Status: tc.status, Decision: DecisionAllow}
		if result.Allowed() != tc.allowed {
			t.Fatalf("status %q: Allowed = %v, want %v", tc.status, result.Allowed(), tc.allowed)
		}
		if result.Denied() || result.RequiresConfirmation() {
			t.Fatalf("status %q with decision allow should not be denied/ask", tc.status)
		}
	}
	result := &EvaluateResult{Status: StatusNotEvaluated, Decision: DecisionDeny}
	if !result.Denied() || result.Allowed() {
		t.Fatalf("Denied should remain a decision check")
	}
	result = &EvaluateResult{Status: StatusFailed, Decision: DecisionAsk}
	if !result.RequiresConfirmation() || result.Allowed() {
		t.Fatalf("RequiresConfirmation should remain a decision check")
	}
}

func TestFailureAndNotEvaluatedAreParsed(t *testing.T) {
	payload := map[string]any{
		"evaluationId":       "rev_2",
		"status":             "timed_out",
		"decision":           "ask",
		"mode":               "enforce",
		"callId":             "call_9",
		"actionHash":         "sha256:z",
		"matched":            false,
		"wouldBlock":         false,
		"wouldAsk":           false,
		"decisionSource":     "fallback",
		"assessment":         nil,
		"rule":               nil,
		"reason":             "Guardrail review exceeded the deadline.",
		"durationMs":         7001,
		"notEvaluatedReason": "missing_transcript",
		"failure":            map[string]any{"kind": "timeout", "retryable": true, "message": "deadline"},
	}
	server, _ := newRecordingServer(t, jsonHandler(t, payload, http.StatusOK))
	client := newTestClient(t, server.URL)

	result, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{Name: "bash"})
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != StatusTimedOut || result.DecisionSource != SourceFallback ||
		result.NotEvaluatedReason != ReasonMissingTranscript {
		t.Fatalf("unexpected result: %+v", result)
	}
	if result.Failure == nil || result.Failure.Kind != FailureTimeout ||
		!result.Failure.Retryable || result.Failure.Message != "deadline" {
		t.Fatalf("unexpected failure: %+v", result.Failure)
	}
}

func TestEvaluateRawEnvelopeIsSentUnchanged(t *testing.T) {
	server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
	client := newTestClient(t, server.URL)

	envelope := EvaluationRequest{
		ConversationID: "conv_raw",
		Source:         SourceClaude,
		ToolCall: PendingToolCall{
			Kind: KindMCP,
			Name: "mcp__srv__tool",
		},
	}
	if _, err := client.Evaluate(context.Background(), envelope); err != nil {
		t.Fatal(err)
	}
	assertJSONEqual(t, (*requests)[0].body, map[string]any{
		"conversationId": "conv_raw",
		"source":         "claude",
		"toolCall": map[string]any{
			"kind": "mcp",
			"name": "mcp__srv__tool",
		},
	})
}

func TestCursorNullDecodesToNil(t *testing.T) {
	payload := map[string]any{
		"evaluationId":   "rev_null_cursor",
		"status":         "completed",
		"cursor":         nil,
		"decision":       "allow",
		"mode":           "enforce",
		"callId":         "call_1",
		"actionHash":     "sha256:z",
		"matched":        false,
		"wouldBlock":     false,
		"wouldAsk":       false,
		"decisionSource": "rule",
		"assessment":     nil,
		"rule":           nil,
		"reason":         nil,
		"failure":        nil,
		"durationMs":     1,
	}
	server, _ := newRecordingServer(t, jsonHandler(t, payload, http.StatusOK))
	client := newTestClient(t, server.URL)

	result, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{
		Name:           "bash",
		ConversationID: "conv_1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Cursor != nil {
		t.Fatalf("Cursor = %v, want nil for JSON null", *result.Cursor)
	}
}

func TestCanonicalErrorDetailsField(t *testing.T) {
	body := map[string]any{
		"error": map[string]any{
			"code":    "INVALID_REQUEST",
			"message": "toolCall.kind must be one of shell, ...",
			"details": map[string]any{"field": "toolCall.kind"},
		},
	}
	server, _ := newRecordingServer(t, jsonHandler(t, body, http.StatusBadRequest))
	client := newTestClient(t, server.URL)

	_, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{Name: "bash"})
	var provonErr *Error
	if !errors.As(err, &provonErr) {
		t.Fatalf("expected *Error, got %T: %v", err, err)
	}
	if provonErr.Code != "INVALID_REQUEST" || provonErr.Status != 400 ||
		provonErr.Field != "toolCall.kind" ||
		!strings.Contains(provonErr.Message, "toolCall.kind") {
		t.Fatalf("unexpected error: %+v", provonErr)
	}
}

func TestFlatErrorBody(t *testing.T) {
	body := map[string]any{"code": "UNAUTHORIZED", "message": "Invalid API key."}
	server, _ := newRecordingServer(t, jsonHandler(t, body, http.StatusUnauthorized))
	client := newTestClient(t, server.URL)

	_, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{Name: "bash"})
	if err == nil {
		t.Fatal("expected error")
	}
	var provonErr *Error
	if !errors.As(err, &provonErr) {
		t.Fatalf("expected *Error, got %T", err)
	}
	if provonErr.Code != "UNAUTHORIZED" || provonErr.Status != 401 || provonErr.Message != "Invalid API key." {
		t.Fatalf("unexpected error: %+v", provonErr)
	}
}

func TestNestedErrorFieldWithoutDetails(t *testing.T) {
	body := map[string]any{
		"error": map[string]any{
			"code":    "INVALID_REQUEST",
			"message": "bad cwd",
			"field":   "toolCall.cwd",
		},
	}
	server, _ := newRecordingServer(t, jsonHandler(t, body, http.StatusBadRequest))
	client := newTestClient(t, server.URL)

	_, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{Name: "bash"})
	var provonErr *Error
	if !errors.As(err, &provonErr) {
		t.Fatal(err)
	}
	if provonErr.Field != "toolCall.cwd" || provonErr.Code != "INVALID_REQUEST" {
		t.Fatalf("unexpected error: %+v", provonErr)
	}
}

func TestNonJSONErrorFallsBackToHTTPStatus(t *testing.T) {
	server, _ := newRecordingServer(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
		_, _ = io.WriteString(w, "boom")
	})
	client := newTestClient(t, server.URL)

	_, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{Name: "bash"})
	var provonErr *Error
	if !errors.As(err, &provonErr) {
		t.Fatal(err)
	}
	if provonErr.Code != "HTTP_502" || provonErr.Status != 502 {
		t.Fatalf("unexpected error: %+v", provonErr)
	}
}

func TestInvalidSuccessBody(t *testing.T) {
	for name, body := range map[string]string{
		"empty": "",
		"text":  "not json",
		"array": `[1,2,3]`,
		"null":  "null",
	} {
		t.Run(name, func(t *testing.T) {
			server, _ := newRecordingServer(t, func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusOK)
				_, _ = io.WriteString(w, body)
			})
			client := newTestClient(t, server.URL)
			_, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{Name: "bash"})
			var provonErr *Error
			if !errors.As(err, &provonErr) {
				t.Fatalf("expected *Error, got %v", err)
			}
			if provonErr.Code != CodeInvalidResponse {
				t.Fatalf("code = %s, want %s", provonErr.Code, CodeInvalidResponse)
			}
		})
	}
}

func TestNetworkErrorIsWrapped(t *testing.T) {
	server := httptest.NewServer(jsonHandler(t, successResponse, http.StatusOK))
	url := server.URL
	server.Close()

	client, err := NewClient(testAPIKey, WithBaseURL(url), WithTimeout(time.Second))
	if err != nil {
		t.Fatal(err)
	}
	_, err = client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{Name: "bash"})
	var provonErr *Error
	if !errors.As(err, &provonErr) {
		t.Fatalf("expected *Error, got %T: %v", err, err)
	}
	if provonErr.Code != CodeNetworkError {
		t.Fatalf("code = %s, want network_error", provonErr.Code)
	}
}

func TestTimeoutIsClassified(t *testing.T) {
	server, _ := newRecordingServer(t, func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(300 * time.Millisecond)
		w.WriteHeader(http.StatusOK)
	})
	client := newTestClient(t, server.URL, WithTimeout(20*time.Millisecond))

	start := time.Now()
	_, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{Name: "bash"})
	if time.Since(start) > 2*time.Second {
		t.Fatal("timeout did not return promptly")
	}
	var provonErr *Error
	if !errors.As(err, &provonErr) {
		t.Fatalf("expected *Error, got %T: %v", err, err)
	}
	if provonErr.Code != CodeTimeout {
		t.Fatalf("code = %s, want timeout", provonErr.Code)
	}
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected errors.Is DeadlineExceeded, got %v", err)
	}
}

func TestCallerContextCancellationIsPreserved(t *testing.T) {
	server, _ := newRecordingServer(t, func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(300 * time.Millisecond)
	})
	client := newTestClient(t, server.URL, WithTimeout(5*time.Second))

	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		time.Sleep(20 * time.Millisecond)
		cancel()
	}()
	_, err := client.EvaluateToolCall(ctx, EvaluateToolCallInput{Name: "bash"})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled in chain, got %v", err)
	}
}

func TestEmptyAPIKeyRejected(t *testing.T) {
	_, err := NewClient("")
	var provonErr *Error
	if !errors.As(err, &provonErr) {
		t.Fatalf("expected *Error, got %T", err)
	}
	if provonErr.Code != CodeInvalidConfiguration {
		t.Fatalf("code = %s, want invalid_configuration", provonErr.Code)
	}
}

func TestBaseURLTrailingSlashNormalized(t *testing.T) {
	server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
	client := newTestClient(t, server.URL+"/")

	if _, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{Name: "bash"}); err != nil {
		t.Fatal(err)
	}
	if (*requests)[0].path != "/v1/guard" {
		t.Fatalf("path = %s", (*requests)[0].path)
	}
}

func TestCustomHTTPClientIsUsed(t *testing.T) {
	server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
	custom := &http.Client{Timeout: 5 * time.Second}
	client := newTestClient(t, server.URL, WithHTTPClient(custom))

	if _, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{Name: "bash"}); err != nil {
		t.Fatal(err)
	}
	if len(*requests) != 1 {
		t.Fatalf("custom client did not serve request: %d", len(*requests))
	}
}

func TestParseErrorBodyVariants(t *testing.T) {
	cases := []struct {
		name                 string
		body                 string
		code, message, field string
	}{
		{
			name: "canonical details",
			body: `{"error":{"code":"X","message":"m","details":{"field":"f"}}}`,
			code: "X", message: "m", field: "f",
		},
		{
			name: "nested field",
			body: `{"error":{"code":"X","message":"m","field":"f"}}`,
			code: "X", message: "m", field: "f",
		},
		{
			name: "flat",
			body: `{"code":"X","message":"m","field":"f"}`,
			code: "X", message: "m", field: "f",
		},
		{
			name: "string error",
			body: `{"error":"boom"}`,
			code: "", message: "boom", field: "",
		},
		{
			name: "invalid json",
			body: `nope`,
			code: "", message: "", field: "",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			code, message, field := parseErrorBody([]byte(tc.body))
			if code != tc.code || message != tc.message || field != tc.field {
				t.Fatalf("got (%q,%q,%q), want (%q,%q,%q)", code, message, field, tc.code, tc.message, tc.field)
			}
		})
	}
}

func cloneResponseWithLocation(t *testing.T) map[string]any {
	t.Helper()
	raw, err := json.Marshal(successResponse)
	if err != nil {
		t.Fatal(err)
	}
	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatal(err)
	}
	rule := payload["rule"].(map[string]any)
	rule["location"] = map[string]any{"path": "src/agent.py", "start": 12, "end": 18}
	return payload
}

func TestVersionConstant(t *testing.T) {
	if Version != "0.1.0" {
		t.Fatalf("Version = %q", Version)
	}
	if DefaultBaseURL != "https://api.provon.dev" {
		t.Fatalf("DefaultBaseURL = %q", DefaultBaseURL)
	}
	if DefaultTimeout != 8*time.Second {
		t.Fatalf("DefaultTimeout = %v", DefaultTimeout)
	}
}

func ExampleClient_EvaluateToolCall() {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(successResponse)
	}))
	defer server.Close()

	client, _ := NewClient("pvk_test", WithBaseURL(server.URL))
	result, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{
		Name:           "bash",
		ConversationID: "conv_example",
		Kind:           KindShell,
	})
	if err != nil {
		fmt.Println("error:", err)
		return
	}
	fmt.Println(result.Decision)
	// Output: ask
}
