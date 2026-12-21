package provon

import (
	"context"
	"encoding/json"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

func TestFriendlyInputMapsMCPNetworkFilesAndTruncation(t *testing.T) {
	server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
	client := newTestClient(t, server.URL)

	ctx := context.Background()
	cases := []struct {
		input        EvaluateToolCallInput
		expectedCall map[string]any
	}{
		{
			input: EvaluateToolCallInput{
				Name:           "mcp__srv__search",
				ConversationID: "conv_mcp",
				Kind:           KindMCP,
				MCP:            &McpTarget{Server: "srv", Tool: "search", Connector: "github"},
			},
			expectedCall: map[string]any{
				"kind": "mcp",
				"name": "mcp__srv__search",
				"mcp":  map[string]any{"server": "srv", "tool": "search", "connector": "github"},
			},
		},
		{
			input: EvaluateToolCallInput{
				Name:           "fetch",
				ConversationID: "conv_network",
				Kind:           KindNetwork,
				Network: &NetworkTarget{
					Host:          "example.com",
					Protocol:      "https",
					Port:          sdkIntPtr(443),
					TriggerCallID: "c1",
				},
			},
			expectedCall: map[string]any{
				"kind": "network",
				"name": "fetch",
				"network": map[string]any{
					"host":          "example.com",
					"protocol":      "https",
					"port":          443,
					"triggerCallId": "c1",
				},
			},
		},
		{
			input: EvaluateToolCallInput{
				Name:               "Write",
				ConversationID:     "conv_write",
				Kind:               KindFileWrite,
				Files:              []string{"/repo/a.ts", "/repo/b.ts"},
				ArgumentsTruncated: true,
			},
			expectedCall: map[string]any{
				"kind":               "file_write",
				"name":               "Write",
				"files":              []any{"/repo/a.ts", "/repo/b.ts"},
				"argumentsTruncated": true,
			},
		},
	}

	for _, tc := range cases {
		if _, err := client.EvaluateToolCall(ctx, tc.input); err != nil {
			t.Fatalf("EvaluateToolCall(%s): %v", tc.input.Name, err)
		}
	}
	if len(*requests) != len(cases) {
		t.Fatalf("requests = %d, want %d", len(*requests), len(cases))
	}
	for index, tc := range cases {
		body := sdkDecodeRequestBody(t, (*requests)[index])
		toolCall, ok := body["toolCall"].(map[string]any)
		if !ok {
			t.Fatalf("request %d missing toolCall: %+v", index, body)
		}
		if !sdkJSONMapsEqual(toolCall, tc.expectedCall) {
			t.Fatalf("request %d toolCall = %#v, want %#v", index, toolCall, tc.expectedCall)
		}
		if tc.input.Kind != KindMCP {
			if _, present := toolCall["mcp"]; present {
				t.Fatalf("request %d unexpectedly carried mcp: %#v", index, toolCall)
			}
		}
		if tc.input.Kind != KindNetwork {
			if _, present := toolCall["network"]; present {
				t.Fatalf("request %d unexpectedly carried network: %#v", index, toolCall)
			}
		}
		if tc.input.Kind != KindFileWrite {
			if _, present := toolCall["files"]; present {
				t.Fatalf("request %d unexpectedly carried files: %#v", index, toolCall)
			}
		}
	}
}

func TestBuildEvaluationRequestCopiesConditionalTargets(t *testing.T) {
	port := 8443
	mcp := &McpTarget{Server: "srv", Tool: "tool"}
	network := &NetworkTarget{Host: "example.com", Protocol: "https", Port: &port}
	files := []string{"/repo/one"}
	input := EvaluateToolCallInput{
		Name:               "Write",
		ConversationID:     "conv_copy",
		Kind:               KindNetwork,
		MCP:                mcp,
		Network:            network,
		Files:              files,
		ArgumentsTruncated: true,
	}
	envelope := BuildEvaluationRequest(input)
	mcp.Server = "mutated"
	port = 1
	files[0] = "/mutated"

	if envelope.ToolCall.MCP == nil || envelope.ToolCall.MCP.Server != "srv" {
		t.Fatalf("MCP was aliased: %+v", envelope.ToolCall.MCP)
	}
	if envelope.ToolCall.Network == nil || envelope.ToolCall.Network.Port == nil || *envelope.ToolCall.Network.Port != 8443 {
		t.Fatalf("Network was aliased: %+v", envelope.ToolCall.Network)
	}
	if len(envelope.ToolCall.Files) != 1 || envelope.ToolCall.Files[0] != "/repo/one" {
		t.Fatalf("Files was aliased: %+v", envelope.ToolCall.Files)
	}
	if !envelope.ToolCall.ArgumentsTruncated {
		t.Fatal("ArgumentsTruncated was not mapped")
	}
}

func TestRawEnvelopeSendsFullToolCallFieldsUnchanged(t *testing.T) {
	server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
	client := newTestClient(t, server.URL)

	envelope := EvaluationRequest{
		ConversationID: "conv_raw",
		Source:         SourceClaude,
		ToolCall: PendingToolCall{
			Kind:               KindNetwork,
			Name:               "fetch",
			Network:            &NetworkTarget{Host: "example.com", Protocol: "https", Port: sdkIntPtr(443), TriggerCallID: "call_1"},
			Files:              []string{"/repo/a.ts"},
			ArgumentsTruncated: true,
		},
	}
	if _, err := client.Evaluate(context.Background(), envelope); err != nil {
		t.Fatal(err)
	}
	assertJSONEqual(t, (*requests)[0].body, map[string]any{
		"conversationId": "conv_raw",
		"source":         "claude",
		"toolCall": map[string]any{
			"kind": "network",
			"name": "fetch",
			"network": map[string]any{
				"host":          "example.com",
				"protocol":      "https",
				"port":          443,
				"triggerCallId": "call_1",
			},
			"files":              []any{"/repo/a.ts"},
			"argumentsTruncated": true,
		},
	})
}

func TestEvaluateWithOptionsMergesHeaders(t *testing.T) {
	server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
	staticHeaders := map[string]string{"x-client": "base", "x-override": "base"}
	client := newTestClient(t, server.URL, WithHeaders(staticHeaders))
	staticHeaders["x-client"] = "mutated-after-construction"

	traceID := strings.Repeat("a", 32)
	spanID := strings.Repeat("b", 16)
	_, err := client.EvaluateToolCallWithOptions(context.Background(), EvaluateToolCallInput{
		Name:           "bash",
		ConversationID: "conv_headers",
	}, CallOptions{
		TraceID:      traceID,
		ParentSpanID: spanID,
		Headers:      map[string]string{"x-override": "call", "x-call": "yes"},
	})
	if err != nil {
		t.Fatal(err)
	}

	headers := (*requests)[0].headers
	expected := map[string]string{
		"Authorization":            "Bearer " + testAPIKey,
		"Content-Type":             "application/json",
		"Accept":                   "application/json",
		"X-Client":                 "base",
		"X-Override":               "call",
		"X-Call":                   "yes",
		"X-Otel-Trace-Id":          traceID,
		"X-Otel-Parent-Span-Id":    spanID,
		"X-Provon-Record-Decision": "1",
	}
	for name, value := range expected {
		if got := headers.Get(name); got != value {
			t.Fatalf("header %s = %q, want %q", name, got, value)
		}
	}
	if !strings.HasPrefix(headers.Get("User-Agent"), "provon-go/") {
		t.Fatalf("User-Agent = %q", headers.Get("User-Agent"))
	}
}

func TestRecordDecisionHeaderConfigurableAndOverridable(t *testing.T) {
	t.Run("default sends 1", func(t *testing.T) {
		server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
		client := newTestClient(t, server.URL)
		if _, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{Name: "bash"}); err != nil {
			t.Fatal(err)
		}
		if got := (*requests)[0].headers.Get("x-provon-record-decision"); got != "1" {
			t.Fatalf("x-provon-record-decision = %q, want 1", got)
		}
	})

	t.Run("disabled omits header", func(t *testing.T) {
		server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
		client := newTestClient(t, server.URL, WithRecordDecision(false))
		if _, err := client.EvaluateToolCall(context.Background(), EvaluateToolCallInput{Name: "bash"}); err != nil {
			t.Fatal(err)
		}
		if values, present := (*requests)[0].headers[http.CanonicalHeaderKey("x-provon-record-decision")]; present {
			t.Fatalf("x-provon-record-decision should be absent, got %v", values)
		}
	})

	t.Run("call header overrides", func(t *testing.T) {
		server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
		client := newTestClient(t, server.URL)
		if _, err := client.EvaluateWithOptions(context.Background(), EvaluationRequest{
			ConversationID: "conv_override",
			ToolCall:       PendingToolCall{Kind: KindNativeTool, Name: "bash"},
		}, CallOptions{Headers: map[string]string{"x-provon-record-decision": "0"}}); err != nil {
			t.Fatal(err)
		}
		if got := (*requests)[0].headers.Get("x-provon-record-decision"); got != "0" {
			t.Fatalf("x-provon-record-decision = %q, want 0", got)
		}
	})

	t.Run("disabled client can opt in per call", func(t *testing.T) {
		server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
		client := newTestClient(t, server.URL, WithRecordDecision(false))
		if _, err := client.EvaluateToolCallWithOptions(context.Background(), EvaluateToolCallInput{Name: "bash"}, CallOptions{
			Headers: map[string]string{"X-Provon-Record-Decision": "1"},
		}); err != nil {
			t.Fatal(err)
		}
		if got := (*requests)[0].headers.Get("x-provon-record-decision"); got != "1" {
			t.Fatalf("x-provon-record-decision = %q, want 1", got)
		}
	})

	t.Run("invalid fail mode rejected", func(t *testing.T) {
		_, err := NewClient(testAPIKey, WithFailMode(FailMode("sometimes")))
		provonErr, ok := AsError(err)
		if !ok || provonErr.Code != CodeInvalidConfiguration {
			t.Fatalf("expected invalid_configuration, got %v", err)
		}
	})
}

func sdkJSONMapsEqual(left, right map[string]any) bool {
	normalize := func(value map[string]any) any {
		encoded, err := json.Marshal(value)
		if err != nil {
			return nil
		}
		var decoded any
		if err := json.Unmarshal(encoded, &decoded); err != nil {
			return nil
		}
		return decoded
	}
	return reflect.DeepEqual(normalize(left), normalize(right))
}
