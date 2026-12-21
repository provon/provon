package provon

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func sdkShellInput() EvaluateToolCallInput {
	return EvaluateToolCallInput{
		Name:           "Bash",
		ConversationID: "conv_enforce",
		Kind:           KindShell,
		Arguments:      map[string]any{"command": "rm -rf build"},
	}
}

func sdkPayloadForInput(t *testing.T, input EvaluateToolCallInput, overrides map[string]any) map[string]any {
	t.Helper()
	return sdkEvaluationResponse(t, BuildEvaluationRequest(input).ToolCall, overrides)
}

func TestEnforceAllowsVerifiedCompletedDecision(t *testing.T) {
	input := sdkShellInput()
	payload := sdkPayloadForInput(t, input, map[string]any{"decision": "allow"})
	server, _ := newRecordingServer(t, jsonHandler(t, payload, http.StatusOK))
	client := newTestClient(t, server.URL)

	result := client.EnforceToolCall(context.Background(), input)
	if result.Decision != DecisionAllow || !result.Allowed() {
		t.Fatalf("decision = %s allowed=%v, want allow", result.Decision, result.Allowed())
	}
	if result.Failed || result.Status != "completed" || result.Error != nil || result.Result == nil {
		t.Fatalf("unexpected enforcement result: %+v", result)
	}
	if result.Reason != "" {
		t.Fatalf("reason = %q, want empty", result.Reason)
	}
}

func TestEnforceRejectsActionHashMismatchOrMissing(t *testing.T) {
	for name, hash := range map[string]string{
		"mismatch": "sha256:other",
		"missing":  "",
	} {
		t.Run(name, func(t *testing.T) {
			input := sdkShellInput()
			payload := sdkPayloadForInput(t, input, map[string]any{
				"decision":   "allow",
				"actionHash": hash,
			})
			server, _ := newRecordingServer(t, jsonHandler(t, payload, http.StatusOK))
			client := newTestClient(t, server.URL)

			result := client.EnforceToolCall(context.Background(), input)
			if result.Decision != DecisionDeny || result.Allowed() {
				t.Fatalf("decision = %s, want deny", result.Decision)
			}
			if !result.Failed || result.Reason != "Provon guard returned a decision for a different action." {
				t.Fatalf("unexpected failure: %+v", result)
			}
			if result.Status != "completed" || result.Result == nil || result.Error != nil {
				t.Fatalf("unexpected result fields: %+v", result)
			}
		})
	}
}

func TestEnforceTransportFailuresApplyFailMode(t *testing.T) {
	t.Run("network open and closed", func(t *testing.T) {
		server := httptest.NewServer(jsonHandler(t, successResponse, http.StatusOK))
		url := server.URL
		server.Close()

		input := sdkShellInput()
		openClient, err := NewClient(testAPIKey, WithBaseURL(url), WithTimeout(time.Second))
		if err != nil {
			t.Fatal(err)
		}
		open := openClient.EnforceToolCall(context.Background(), input)
		if open.Decision != DecisionAllow || !open.Allowed() || !open.Failed ||
			open.Reason != "" || open.Status != "unavailable" || open.Result != nil ||
			open.Error == nil || open.Error.Code != CodeNetworkError {
			t.Fatalf("unexpected open result: %+v (error=%+v)", open, open.Error)
		}

		closedClient, err := NewClient(testAPIKey, WithBaseURL(url), WithTimeout(time.Second), WithFailMode(FailModeClosed))
		if err != nil {
			t.Fatal(err)
		}
		closed := closedClient.EnforceToolCall(context.Background(), input)
		if closed.Decision != DecisionDeny || closed.Allowed() || !closed.Failed ||
			closed.Reason != "Unable to reach the Provon guardrail API." || closed.Status != "unavailable" ||
			closed.Error == nil || closed.Error.Code != CodeNetworkError {
			t.Fatalf("unexpected closed result: %+v (error=%+v)", closed, closed.Error)
		}
	})

	t.Run("timeout open and closed", func(t *testing.T) {
		slowHandler := func(w http.ResponseWriter, _ *http.Request) {
			time.Sleep(300 * time.Millisecond)
			w.WriteHeader(http.StatusOK)
		}
		input := sdkShellInput()
		openServer, _ := newRecordingServer(t, slowHandler)
		openClient := newTestClient(t, openServer.URL, WithTimeout(20*time.Millisecond))
		open := openClient.EnforceToolCall(context.Background(), input)
		if open.Decision != DecisionAllow || !open.Failed || open.Status != "unavailable" ||
			open.Error == nil || open.Error.Code != CodeTimeout {
			t.Fatalf("unexpected open timeout result: %+v (error=%+v)", open, open.Error)
		}

		closedServer, _ := newRecordingServer(t, slowHandler)
		closedClient := newTestClient(t, closedServer.URL, WithTimeout(20*time.Millisecond), WithFailMode(FailModeClosed))
		closed := closedClient.EnforceToolCall(context.Background(), input)
		if closed.Decision != DecisionDeny || !closed.Failed || closed.Status != "unavailable" ||
			closed.Error == nil || closed.Error.Code != CodeTimeout ||
			!strings.Contains(closed.Reason, "timed out") {
			t.Fatalf("unexpected closed timeout result: %+v (error=%+v)", closed, closed.Error)
		}
	})

	t.Run("caller cancellation", func(t *testing.T) {
		server, _ := newRecordingServer(t, func(w http.ResponseWriter, _ *http.Request) {
			time.Sleep(300 * time.Millisecond)
		})
		client := newTestClient(t, server.URL, WithTimeout(5*time.Second), WithFailMode(FailModeClosed))
		ctx, cancel := context.WithCancel(context.Background())
		go func() {
			time.Sleep(20 * time.Millisecond)
			cancel()
		}()
		result := client.EnforceToolCall(ctx, sdkShellInput())
		if result.Decision != DecisionDeny || !result.Failed || result.Status != "unavailable" || result.Error == nil {
			t.Fatalf("unexpected cancellation result: %+v (error=%+v)", result, result.Error)
		}
	})

	t.Run("invalid response", func(t *testing.T) {
		server, _ := newRecordingServer(t, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, "not json")
		})
		open := newTestClient(t, server.URL).EnforceToolCall(context.Background(), sdkShellInput())
		if open.Decision != DecisionAllow || !open.Failed || open.Status != "invalid_response" ||
			open.Error == nil || open.Error.Code != CodeInvalidResponse {
			t.Fatalf("unexpected open invalid response: %+v (error=%+v)", open, open.Error)
		}
		closed := newTestClient(t, server.URL, WithFailMode(FailModeClosed)).EnforceToolCall(context.Background(), sdkShellInput())
		if closed.Decision != DecisionDeny || !closed.Failed || closed.Status != "invalid_response" ||
			closed.Error == nil || closed.Error.Code != CodeInvalidResponse || closed.Reason == "" {
			t.Fatalf("unexpected closed invalid response: %+v (error=%+v)", closed, closed.Error)
		}
	})

	t.Run("other api error", func(t *testing.T) {
		payload := map[string]any{
			"error": map[string]any{
				"code":    "SETTINGS_UNAVAILABLE",
				"message": "Settings could not load.",
			},
		}
		server, _ := newRecordingServer(t, jsonHandler(t, payload, http.StatusServiceUnavailable))
		open := newTestClient(t, server.URL).EnforceToolCall(context.Background(), sdkShellInput())
		if open.Decision != DecisionAllow || !open.Failed || open.Status != "api_error" ||
			open.Error == nil || open.Error.Code != "SETTINGS_UNAVAILABLE" {
			t.Fatalf("unexpected open api error: %+v (error=%+v)", open, open.Error)
		}
		closed := newTestClient(t, server.URL, WithFailMode(FailModeClosed)).EnforceToolCall(context.Background(), sdkShellInput())
		if closed.Decision != DecisionDeny || !closed.Failed || closed.Status != "api_error" ||
			closed.Reason != "Settings could not load." || closed.Error == nil || closed.Error.Code != "SETTINGS_UNAVAILABLE" {
			t.Fatalf("unexpected closed api error: %+v (error=%+v)", closed, closed.Error)
		}
	})
}

func TestEnforceAuthAndPayloadRejectionsAlwaysDeny(t *testing.T) {
	cases := []struct {
		name       string
		status     int
		body       map[string]any
		wantReason string
		wantCode   string
		wantStatus string
	}{
		{
			name:   "401",
			status: http.StatusUnauthorized,
			body: map[string]any{
				"error": map[string]any{"code": "UNAUTHORIZED", "message": "Invalid API key."},
			},
			wantReason: "Invalid API key.",
			wantCode:   "UNAUTHORIZED",
			wantStatus: "401",
		},
		{
			name:   "403",
			status: http.StatusForbidden,
			body: map[string]any{
				"code":    "FORBIDDEN",
				"message": "API key missing capability: guard:invoke",
			},
			wantReason: "API key missing capability: guard:invoke",
			wantCode:   "FORBIDDEN",
			wantStatus: "403",
		},
		{
			name:   "413 with message",
			status: http.StatusRequestEntityTooLarge,
			body: map[string]any{
				"error": map[string]any{"code": "GUARD_PAYLOAD_TOO_LARGE", "message": "Guard request is too large"},
			},
			wantReason: "Guard request is too large",
			wantCode:   "GUARD_PAYLOAD_TOO_LARGE",
			wantStatus: "413",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server, _ := newRecordingServer(t, jsonHandler(t, tc.body, tc.status))
			for _, client := range []*Client{
				newTestClient(t, server.URL),
				newTestClient(t, server.URL, WithFailMode(FailModeClosed)),
			} {
				result := client.EnforceToolCall(context.Background(), sdkShellInput())
				if result.Decision != DecisionDeny || result.Allowed() || !result.Failed {
					t.Fatalf("unexpected decision: %+v", result)
				}
				if result.Reason != tc.wantReason || result.Status != tc.wantStatus ||
					result.Result != nil || result.Error == nil || result.Error.Code != tc.wantCode {
					t.Fatalf("unexpected result: %+v (error=%+v)", result, result.Error)
				}
			}
		})
	}

	t.Run("413 empty body uses fallback reason", func(t *testing.T) {
		server, _ := newRecordingServer(t, func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusRequestEntityTooLarge)
		})
		result := newTestClient(t, server.URL).EnforceToolCall(context.Background(), sdkShellInput())
		if result.Decision != DecisionDeny || !result.Failed ||
			result.Reason != "Tool call is too large for guardrail evaluation." ||
			result.Status != "413" || result.Error == nil || result.Error.Status != 413 {
			t.Fatalf("unexpected 413 result: %+v (error=%+v)", result, result.Error)
		}
	})
}

func TestEnforceNotEvaluatedAppliesFailMode(t *testing.T) {
	t.Run("open keeps server decision", func(t *testing.T) {
		input := sdkShellInput()
		payload := sdkPayloadForInput(t, input, map[string]any{
			"status":             "not_evaluated",
			"decision":           "allow",
			"reason":             "No root instruction.",
			"notEvaluatedReason": "missing_root_instruction",
			"evaluationId":       "rev_not_eval",
		})
		server, _ := newRecordingServer(t, jsonHandler(t, payload, http.StatusOK))
		result := newTestClient(t, server.URL).EnforceToolCall(context.Background(), input)
		if result.Decision != DecisionAllow || !result.Allowed() || !result.Failed ||
			result.Status != "not_evaluated" || result.Reason != "No root instruction." || result.Result == nil {
			t.Fatalf("unexpected open not_evaluated: %+v", result)
		}
		if result.Result.Allowed() {
			t.Fatal("EvaluateResult.Allowed must require completed status")
		}
	})

	t.Run("open with empty reason", func(t *testing.T) {
		input := sdkShellInput()
		payload := sdkPayloadForInput(t, input, map[string]any{
			"status":   "not_evaluated",
			"decision": "allow",
			"reason":   nil,
		})
		server, _ := newRecordingServer(t, jsonHandler(t, payload, http.StatusOK))
		result := newTestClient(t, server.URL).EnforceToolCall(context.Background(), input)
		if result.Decision != DecisionAllow || !result.Failed || result.Reason != "" || result.Status != "not_evaluated" {
			t.Fatalf("unexpected open not_evaluated: %+v", result)
		}
	})

	t.Run("closed denies with reason fallback", func(t *testing.T) {
		input := sdkShellInput()
		for name, reason := range map[string]any{"empty": nil, "present": "No root instruction."} {
			payload := sdkPayloadForInput(t, input, map[string]any{
				"status":   "not_evaluated",
				"decision": "allow",
				"reason":   reason,
			})
			server, _ := newRecordingServer(t, jsonHandler(t, payload, http.StatusOK))
			result := newTestClient(t, server.URL, WithFailMode(FailModeClosed)).EnforceToolCall(context.Background(), input)
			wantReason := "Guardrail evaluation did not run."
			if name == "present" {
				wantReason = "No root instruction."
			}
			if result.Decision != DecisionDeny || result.Allowed() || !result.Failed ||
				result.Status != "not_evaluated" || result.Reason != wantReason {
				t.Fatalf("%s: unexpected closed not_evaluated: %+v", name, result)
			}
		}
	})
}

func TestEnforceFailedStatusesHonorServerDecision(t *testing.T) {
	cases := []struct {
		name       string
		overrides  map[string]any
		wantDec    Decision
		wantReason string
	}{
		{
			name: "failed deny with reason",
			overrides: map[string]any{
				"status":   "failed",
				"decision": "deny",
				"reason":   "Guardrail review failed.",
				"failure":  map[string]any{"kind": "unavailable", "retryable": true, "message": "model down"},
			},
			wantDec:    DecisionDeny,
			wantReason: "Guardrail review failed.",
		},
		{
			name: "timed_out allow with failure message fallback",
			overrides: map[string]any{
				"status":   "timed_out",
				"decision": "allow",
				"reason":   nil,
				"failure":  map[string]any{"kind": "timeout", "retryable": true, "message": "deadline"},
			},
			wantDec:    DecisionAllow,
			wantReason: "deadline",
		},
		{
			name: "aborted deny with empty reason",
			overrides: map[string]any{
				"status":   "aborted",
				"decision": "deny",
				"reason":   nil,
				"failure":  nil,
			},
			wantDec:    DecisionDeny,
			wantReason: "",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			input := sdkShellInput()
			payload := sdkPayloadForInput(t, input, tc.overrides)
			server, _ := newRecordingServer(t, jsonHandler(t, payload, http.StatusOK))
			result := newTestClient(t, server.URL).EnforceToolCall(context.Background(), input)
			status, _ := tc.overrides["status"].(string)
			if result.Decision != tc.wantDec || !result.Failed || result.Status != status ||
				result.Reason != tc.wantReason || result.Result == nil || result.Error != nil {
				t.Fatalf("unexpected result: %+v", result)
			}
		})
	}
}

func TestEnforceAskPolicy(t *testing.T) {
	input := sdkShellInput()
	withReason := sdkPayloadForInput(t, input, map[string]any{
		"status":   "completed",
		"decision": "ask",
		"reason":   "Needs confirmation.",
	})
	server, _ := newRecordingServer(t, jsonHandler(t, withReason, http.StatusOK))
	client := newTestClient(t, server.URL)
	denied := client.EnforceToolCall(context.Background(), input)
	if denied.Decision != DecisionDeny || denied.Allowed() || denied.Failed ||
		denied.Status != "completed" || denied.Reason != "Needs confirmation." || denied.Result == nil {
		t.Fatalf("unexpected default ask result: %+v", denied)
	}
	returned := client.EnforceToolCall(context.Background(), input, CallOptions{OnAsk: AskPolicyReturn})
	if returned.Decision != DecisionAsk || returned.Allowed() || returned.Failed ||
		returned.Status != "completed" || returned.Reason != "Needs confirmation." {
		t.Fatalf("unexpected returned ask result: %+v", returned)
	}
	explicitDeny := client.Enforce(context.Background(), BuildEvaluationRequest(input), CallOptions{OnAsk: AskPolicyDeny})
	if explicitDeny.Decision != DecisionDeny || explicitDeny.Reason != "Needs confirmation." {
		t.Fatalf("unexpected explicit deny ask result: %+v", explicitDeny)
	}

	emptyReason := sdkPayloadForInput(t, input, map[string]any{
		"status":   "completed",
		"decision": "ask",
		"reason":   nil,
	})
	serverEmpty, _ := newRecordingServer(t, jsonHandler(t, emptyReason, http.StatusOK))
	clientEmpty := newTestClient(t, serverEmpty.URL)
	fallback := clientEmpty.EnforceToolCall(context.Background(), input)
	if fallback.Decision != DecisionDeny || fallback.Reason != "Confirmation required before running this tool call." {
		t.Fatalf("unexpected ask fallback: %+v", fallback)
	}
	retained := clientEmpty.EnforceToolCall(context.Background(), input, CallOptions{OnAsk: AskPolicyReturn})
	if retained.Decision != DecisionAsk || retained.Reason != "" {
		t.Fatalf("unexpected returned empty-reason ask: %+v", retained)
	}
}

func TestEnforceCursorRejectionRetry(t *testing.T) {
	cursorError := map[string]any{
		"error": map[string]any{
			"code":    "INVALID_GUARD_REQUEST",
			"message": "cursor does not match conversationId",
			"details": map[string]any{"field": "cursor"},
		},
	}

	t.Run("direct Enforce clears cursor and retries once", func(t *testing.T) {
		input := sdkShellInput()
		allowPayload := sdkPayloadForInput(t, input, map[string]any{"decision": "allow"})
		var attempts int
		server, requests := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
			attempts++
			if attempts == 1 {
				jsonHandler(t, cursorError, http.StatusBadRequest)(w, r)
				return
			}
			jsonHandler(t, allowPayload, http.StatusOK)(w, r)
		})
		client := newTestClient(t, server.URL)
		envelope := BuildEvaluationRequest(input)
		envelope.Cursor = "stale"
		result := client.Enforce(context.Background(), envelope, CallOptions{
			Headers: map[string]string{"x-call": "yes"},
		})
		if result.Decision != DecisionAllow || !result.Allowed() || result.Failed || result.Status != "completed" {
			t.Fatalf("unexpected retry result: %+v", result)
		}
		if len(*requests) != 2 {
			t.Fatalf("requests = %d, want 2", len(*requests))
		}
		first := sdkDecodeRequestBody(t, (*requests)[0])
		second := sdkDecodeRequestBody(t, (*requests)[1])
		if first["cursor"] != "stale" {
			t.Fatalf("first cursor = %v, want stale", first["cursor"])
		}
		if _, present := second["cursor"]; present {
			t.Fatalf("second request must omit cursor: %+v", second)
		}
		if (*requests)[0].headers.Get("x-call") != "yes" || (*requests)[1].headers.Get("x-call") != "yes" {
			t.Fatal("call headers must apply to both attempts")
		}
	})

	t.Run("EnforceToolCall uses the same retry", func(t *testing.T) {
		input := sdkShellInput()
		input.Cursor = "stale"
		allowPayload := sdkPayloadForInput(t, input, map[string]any{"decision": "allow"})
		var attempts int
		server, requests := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
			attempts++
			if attempts == 1 {
				jsonHandler(t, cursorError, http.StatusBadRequest)(w, r)
				return
			}
			jsonHandler(t, allowPayload, http.StatusOK)(w, r)
		})
		client := newTestClient(t, server.URL)
		result := client.EnforceToolCall(context.Background(), input)
		if result.Decision != DecisionAllow || len(*requests) != 2 {
			t.Fatalf("unexpected result: %+v requests=%d", result, len(*requests))
		}
	})

	t.Run("empty cursor does not retry", func(t *testing.T) {
		server, requests := newRecordingServer(t, jsonHandler(t, cursorError, http.StatusBadRequest))
		client := newTestClient(t, server.URL)
		result := client.Enforce(context.Background(), BuildEvaluationRequest(sdkShellInput()))
		if result.Decision != DecisionAllow || !result.Failed || result.Status != "api_error" ||
			result.Error == nil || result.Error.Code != "INVALID_GUARD_REQUEST" {
			t.Fatalf("unexpected result: %+v", result)
		}
		if len(*requests) != 1 {
			t.Fatalf("requests = %d, want 1", len(*requests))
		}
	})

	t.Run("retry failure does not loop", func(t *testing.T) {
		settingsError := map[string]any{
			"error": map[string]any{"code": "SETTINGS_UNAVAILABLE", "message": "Settings down."},
		}
		var attempts int
		server, requests := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
			attempts++
			if attempts == 1 {
				jsonHandler(t, cursorError, http.StatusBadRequest)(w, r)
				return
			}
			jsonHandler(t, settingsError, http.StatusServiceUnavailable)(w, r)
		})
		client := newTestClient(t, server.URL, WithFailMode(FailModeClosed))
		envelope := BuildEvaluationRequest(sdkShellInput())
		envelope.Cursor = "stale"
		result := client.Enforce(context.Background(), envelope)
		if result.Decision != DecisionDeny || !result.Failed || result.Status != "api_error" ||
			result.Reason != "Settings down." || result.Error == nil || result.Error.Code != "SETTINGS_UNAVAILABLE" {
			t.Fatalf("unexpected result: %+v", result)
		}
		if len(*requests) != 2 {
			t.Fatalf("requests = %d, want 2", len(*requests))
		}
	})

	t.Run("other 400 field cursor does not retry", func(t *testing.T) {
		otherError := map[string]any{
			"error": map[string]any{
				"code":    "INVALID_REQUEST",
				"message": "bad cursor field",
				"details": map[string]any{"field": "cursor"},
			},
		}
		server, requests := newRecordingServer(t, jsonHandler(t, otherError, http.StatusBadRequest))
		client := newTestClient(t, server.URL)
		envelope := BuildEvaluationRequest(sdkShellInput())
		envelope.Cursor = "stale"
		result := client.Enforce(context.Background(), envelope)
		if result.Decision != DecisionAllow || !result.Failed || result.Error == nil || result.Error.Code != "INVALID_REQUEST" {
			t.Fatalf("unexpected result: %+v", result)
		}
		if len(*requests) != 1 {
			t.Fatalf("requests = %d, want 1", len(*requests))
		}
	})

	t.Run("forced closed applies when cursor rejection has no retry", func(t *testing.T) {
		server, _ := newRecordingServer(t, jsonHandler(t, cursorError, http.StatusBadRequest))
		client := newTestClient(t, server.URL, WithFailMode(FailModeClosed))
		result := client.Enforce(context.Background(), BuildEvaluationRequest(sdkShellInput()))
		if result.Decision != DecisionDeny || !result.Failed || result.Status != "api_error" ||
			result.Reason != "cursor does not match conversationId" {
			t.Fatalf("unexpected result: %+v", result)
		}
	})
}

func TestEnforcePreservesErrorChain(t *testing.T) {
	server, _ := newRecordingServer(t, func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(300 * time.Millisecond)
	})
	client := newTestClient(t, server.URL, WithTimeout(20*time.Millisecond))
	result := client.EnforceToolCall(context.Background(), sdkShellInput())
	if result.Error == nil || !errors.Is(result.Error, context.DeadlineExceeded) {
		t.Fatalf("expected deadline exceeded chain, got %+v", result.Error)
	}
}
