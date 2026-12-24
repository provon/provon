package provon

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
)

const testAPIKey = "pvk_test"

type recordedRequest struct {
	method   string
	path     string
	rawQuery string
	headers  http.Header
	body     []byte
}

type recorder struct {
	mu       sync.Mutex
	requests []recordedRequest
}

func (r *recorder) add(req recordedRequest) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.requests = append(r.requests, req)
}

func (r *recorder) snapshot() []recordedRequest {
	r.mu.Lock()
	defer r.mu.Unlock()
	copied := make([]recordedRequest, len(r.requests))
	copy(copied, r.requests)
	return copied
}

func (r *recorder) at(t *testing.T, index int) recordedRequest {
	t.Helper()
	requests := r.snapshot()
	if index >= len(requests) {
		t.Fatalf("requests = %d, want index %d", len(requests), index)
	}
	return requests[index]
}

func (r *recorder) len() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.requests)
}

func newRecordingServer(t *testing.T, handler http.HandlerFunc) (*httptest.Server, *recorder) {
	t.Helper()
	rec := &recorder{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Errorf("read request body: %v", err)
			return
		}
		rec.add(recordedRequest{
			method:   r.Method,
			path:     r.URL.EscapedPath(),
			rawQuery: r.URL.RawQuery,
			headers:  r.Header.Clone(),
			body:     body,
		})
		r.Body = io.NopCloser(bytes.NewReader(body))
		handler(w, r)
	}))
	t.Cleanup(server.Close)
	return server, rec
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if payload != nil {
		_ = json.NewEncoder(w).Encode(payload)
	}
}

func jsonHandler(status int, payload any) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, status, payload)
	}
}

func newTestClient(t *testing.T, serverURL string, options ...Option) *Client {
	t.Helper()
	allOptions := []Option{WithBaseURL(serverURL)}
	allOptions = append(allOptions, options...)
	client, err := NewClient(testAPIKey, allOptions...)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	return client
}

func decodeJSONMap(t *testing.T, body []byte) map[string]any {
	t.Helper()
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	var decoded map[string]any
	if err := decoder.Decode(&decoded); err != nil {
		t.Fatalf("decode JSON body: %v\n%s", err, string(body))
	}
	return decoded
}

func readRequestBodyMap(t *testing.T, r *http.Request) map[string]any {
	t.Helper()
	body, err := io.ReadAll(r.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	return decodeJSONMap(t, body)
}

func toolCallFromBody(t *testing.T, body map[string]any) map[string]any {
	t.Helper()
	toolCall, ok := body["toolCall"].(map[string]any)
	if !ok {
		t.Fatalf("toolCall = %#v, want object", body["toolCall"])
	}
	return toolCall
}

func actionHashForBody(t *testing.T, body map[string]any) string {
	t.Helper()
	toolCall := toolCallFromBody(t, body)
	kind, _ := toolCall["kind"].(string)
	name, _ := toolCall["name"].(string)
	hash, err := computeActionHash(kind, name, toolCall["arguments"])
	if err != nil {
		t.Fatalf("computeActionHash: %v", err)
	}
	return hash
}

func evaluationPayload(actionHash string, overrides map[string]any) map[string]any {
	payload := map[string]any{
		"evaluationId":   "ev_1",
		"status":         "completed",
		"cursor":         "cur_1",
		"decision":       "allow",
		"mode":           "enforce",
		"callId":         "call_1",
		"actionHash":     actionHash,
		"matched":        false,
		"wouldBlock":     false,
		"wouldAsk":       false,
		"decisionSource": "none",
		"assessment":     nil,
		"rule":           nil,
		"reason":         nil,
		"failure":        nil,
		"durationMs":     12,
	}
	for key, value := range overrides {
		payload[key] = value
	}
	return payload
}

func signedGuardHandler(t *testing.T, overrides map[string]any) http.HandlerFunc {
	t.Helper()
	return func(w http.ResponseWriter, r *http.Request) {
		body := readRequestBodyMap(t, r)
		writeJSON(w, http.StatusOK, evaluationPayload(actionHashForBody(t, body), overrides))
	}
}

func assertJSONEqual(t *testing.T, got []byte, want any) {
	t.Helper()
	gotValue := decodeAny(t, got)
	wantBytes, err := json.Marshal(want)
	if err != nil {
		t.Fatalf("marshal expected: %v", err)
	}
	wantValue := decodeAny(t, wantBytes)
	gotNormalized, _ := json.Marshal(gotValue)
	wantNormalized, _ := json.Marshal(wantValue)
	if string(gotNormalized) != string(wantNormalized) {
		t.Fatalf("JSON mismatch\n got: %s\nwant: %s", gotNormalized, wantNormalized)
	}
}

func decodeAny(t *testing.T, raw []byte) any {
	t.Helper()
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		t.Fatalf("decode JSON: %v\n%s", err, string(raw))
	}
	return value
}

func assertValueEqual(t *testing.T, got any, want any) {
	t.Helper()
	encoded, err := json.Marshal(got)
	if err != nil {
		t.Fatalf("marshal actual value: %v", err)
	}
	assertJSONEqual(t, encoded, want)
}

func intPtr(value int) *int { return &value }

func stringPtr(value string) *string { return &value }

func floatPtr(value float64) *float64 { return &value }

func boolPtr(value bool) *bool { return &value }

func assertErrorCode(t *testing.T, err error, code string) *Error {
	t.Helper()
	if err == nil {
		t.Fatalf("err = nil, want code %q", code)
	}
	provonErr, ok := AsError(err)
	if !ok {
		t.Fatalf("err = %T %v, want *provon.Error", err, err)
	}
	if provonErr.Code != code {
		t.Fatalf("code = %q, want %q (%s)", provonErr.Code, code, provonErr.Message)
	}
	return provonErr
}

func queryValues(t *testing.T, rawQuery string) map[string]string {
	t.Helper()
	parsed, err := url.ParseQuery(rawQuery)
	if err != nil {
		t.Fatalf("parse query: %v", err)
	}
	values := make(map[string]string, len(parsed))
	for key, list := range parsed {
		if len(list) > 0 {
			values[key] = list[0]
		}
	}
	return values
}
