package provon

import (
	"encoding/json"
	"testing"
)

func sdkDecodeRequestBody(t *testing.T, request recordedRequest) map[string]any {
	t.Helper()
	var decoded map[string]any
	if err := json.Unmarshal(request.body, &decoded); err != nil {
		t.Fatalf("decode request body: %v\n%s", err, string(request.body))
	}
	return decoded
}

func sdkAssertValueJSONEqual(t *testing.T, got any, want any) {
	t.Helper()
	encoded, err := json.Marshal(got)
	if err != nil {
		t.Fatalf("marshal actual value: %v", err)
	}
	assertJSONEqual(t, encoded, want)
}

func sdkIntPtr(value int) *int {
	return &value
}

func sdkEvaluationResponse(t *testing.T, toolCall PendingToolCall, overrides map[string]any) map[string]any {
	t.Helper()
	hash, err := ActionHash(toolCall.Kind, toolCall.Name, toolCall.Arguments)
	if err != nil {
		t.Fatalf("ActionHash: %v", err)
	}
	payload := map[string]any{
		"evaluationId":   "rev_test",
		"status":         "completed",
		"cursor":         "cur_next",
		"decision":       "allow",
		"mode":           "enforce",
		"callId":         "call_1",
		"actionHash":     hash,
		"matched":        false,
		"wouldBlock":     false,
		"wouldAsk":       false,
		"decisionSource": "rule",
		"assessment":     nil,
		"rule":           nil,
		"reason":         "",
		"failure":        nil,
		"durationMs":     5,
	}
	for key, value := range overrides {
		payload[key] = value
	}
	return payload
}
