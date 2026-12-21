package provon

import (
	"context"
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestMemoryContextRecallQueryParamsAndHeaders(t *testing.T) {
	payload := map[string]any{
		"context": "Relevant memory block",
		"memories": []any{
			map[string]any{"id": "mmem_1", "content": "Deploy via pnpm release."},
		},
	}
	var requestURI string
	var query url.Values
	server, requests := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
		requestURI = r.URL.RequestURI()
		query = r.URL.Query()
		jsonHandler(t, payload, http.StatusOK)(w, r)
	})
	client := newTestClient(
		t,
		server.URL,
		WithHeaders(map[string]string{"x-static": "yes", "x-override": "static"}),
	)
	result, err := client.MemoryContext(context.Background(), MemoryContextOptions{
		Query: "  deploy now  ",
		Headers: map[string]string{
			"x-override": "call",
			"x-call":     "yes",
		},
	})
	if err != nil {
		t.Fatalf("MemoryContext: %v", err)
	}
	if result == nil {
		t.Fatal("result is nil")
	}
	if result.Context == nil || *result.Context != "Relevant memory block" {
		t.Fatalf("Context = %v", result.Context)
	}
	if len(result.Memories) != 1 || result.Memories[0]["id"] != "mmem_1" {
		t.Fatalf("Memories = %+v", result.Memories)
	}
	if result.Raw["context"] != "Relevant memory block" {
		t.Fatalf("Raw = %+v", result.Raw)
	}

	if len(*requests) != 1 {
		t.Fatalf("requests = %d, want 1", len(*requests))
	}
	request := (*requests)[0]
	if request.method != http.MethodGet {
		t.Fatalf("method = %s, want GET", request.method)
	}
	if want := "/v1/memories/context?layer=recall&limit=8&q=deploy+now"; requestURI != want {
		t.Fatalf("requestURI = %q, want %q", requestURI, want)
	}
	if got := query.Get("layer"); got != "recall" {
		t.Fatalf("layer = %q, want recall", got)
	}
	if got := query.Get("q"); got != "deploy now" {
		t.Fatalf("q = %q, want 'deploy now'", got)
	}
	if got := query.Get("limit"); got != "8" {
		t.Fatalf("limit = %q, want 8", got)
	}
	if got := request.headers.Get("Authorization"); got != "Bearer "+testAPIKey {
		t.Fatalf("Authorization = %q", got)
	}
	if got := request.headers.Get("x-static"); got != "yes" {
		t.Fatalf("x-static = %q", got)
	}
	if got := request.headers.Get("x-override"); got != "call" {
		t.Fatalf("x-override = %q, want call", got)
	}
	if got := request.headers.Get("x-call"); got != "yes" {
		t.Fatalf("x-call = %q", got)
	}
	if got := request.headers.Get("Content-Type"); got != "" {
		t.Fatalf("Content-Type = %q, want empty", got)
	}
}

func TestMemoryContextBaselineLimitAndQueryCap(t *testing.T) {
	payload := map[string]any{"context": "", "memories": []any{}}
	var requestURIs []string
	server, _ := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
		requestURIs = append(requestURIs, r.URL.RequestURI())
		jsonHandler(t, payload, http.StatusOK)(w, r)
	})
	client := newTestClient(t, server.URL, WithProjectID("proj_1"))
	ctx := context.Background()

	baseline, err := client.MemoryContext(ctx, MemoryContextOptions{Layer: "baseline"})
	if err != nil {
		t.Fatal(err)
	}
	if baseline.Context != nil {
		t.Fatalf("empty context should project to nil, got %q", *baseline.Context)
	}
	if len(baseline.Memories) != 0 {
		t.Fatalf("Memories = %+v, want empty", baseline.Memories)
	}
	if _, err := client.MemoryContext(ctx, MemoryContextOptions{
		Layer:     "baseline",
		Limit:     sdkIntPtr(12),
		ProjectID: "proj_2",
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := client.MemoryContext(ctx, MemoryContextOptions{Query: "   "}); err != nil {
		t.Fatal(err)
	}
	longQuery := strings.Repeat("x", 250)
	if _, err := client.MemoryContext(ctx, MemoryContextOptions{
		Layer: "recall",
		Limit: sdkIntPtr(3),
		Query: longQuery,
	}); err != nil {
		t.Fatal(err)
	}

	want := []string{
		"/v1/projects/proj_1/memories/context?layer=baseline",
		"/v1/projects/proj_2/memories/context?layer=baseline&limit=12",
		"/v1/projects/proj_1/memories/context?layer=recall&limit=8",
		"/v1/projects/proj_1/memories/context?layer=recall&limit=3&q=" + strings.Repeat("x", 200),
	}
	if !reflect.DeepEqual(requestURIs, want) {
		t.Fatalf("request URIs = %#v, want %#v", requestURIs, want)
	}
}

func TestMemoryContextResponseProjection(t *testing.T) {
	cases := []struct {
		name         string
		payload      map[string]any
		wantContext  *string
		wantMemories []map[string]any
	}{
		{
			name:         "null context and memories",
			payload:      map[string]any{"context": nil, "memories": nil},
			wantContext:  nil,
			wantMemories: nil,
		},
		{
			name:         "absent context",
			payload:      map[string]any{"memories": []any{}},
			wantContext:  nil,
			wantMemories: []map[string]any{},
		},
		{
			name: "whitespace context and mixed memories",
			payload: map[string]any{
				"context":  "   ",
				"memories": []any{map[string]any{"id": "m1"}, "skip", map[string]any{"id": "m2"}},
			},
			wantContext:  nil,
			wantMemories: []map[string]any{{"id": "m1"}, {"id": "m2"}},
		},
		{
			name: "present context keeps original text",
			payload: map[string]any{
				"context":  "  Block  ",
				"memories": []any{map[string]any{"id": "m1"}},
			},
			wantContext:  sdkStringPtr("  Block  "),
			wantMemories: []map[string]any{{"id": "m1"}},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server, _ := newRecordingServer(t, jsonHandler(t, tc.payload, http.StatusOK))
			client := newTestClient(t, server.URL, WithProjectID("proj_1"))
			result, err := client.MemoryContext(context.Background(), MemoryContextOptions{})
			if err != nil {
				t.Fatal(err)
			}
			if result == nil {
				t.Fatal("result is nil")
			}
			if tc.wantContext == nil {
				if result.Context != nil {
					t.Fatalf("Context = %q, want nil", *result.Context)
				}
			} else if result.Context == nil || *result.Context != *tc.wantContext {
				t.Fatalf("Context = %v, want %q", result.Context, *tc.wantContext)
			}
			if !reflect.DeepEqual(result.Memories, tc.wantMemories) {
				t.Fatalf("Memories = %#v, want %#v", result.Memories, tc.wantMemories)
			}
			sdkAssertValueJSONEqual(t, result.Raw, tc.payload)
		})
	}
}

func TestMemoryContextValidationAndErrors(t *testing.T) {
	t.Run("key-derived route without project id", func(t *testing.T) {
		var requestURIs []string
		server, requests := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
			requestURIs = append(requestURIs, r.URL.RequestURI())
			jsonHandler(t, map[string]any{"context": "x"}, http.StatusOK)(w, r)
		})
		client := newTestClient(t, server.URL)
		result, err := client.MemoryContext(context.Background(), MemoryContextOptions{})
		if err != nil {
			t.Fatal(err)
		}
		if result == nil || result.Context == nil || *result.Context != "x" {
			t.Fatalf("result = %+v, want context x", result)
		}
		if len(*requests) != 1 {
			t.Fatalf("requests = %d, want 1", len(*requests))
		}
		if want := "/v1/memories/context?layer=recall&limit=8"; requestURIs[0] != want {
			t.Fatalf("requestURI = %q, want %q", requestURIs[0], want)
		}
	})

	t.Run("invalid layer rejected", func(t *testing.T) {
		server, requests := newRecordingServer(t, jsonHandler(t, map[string]any{"context": "x"}, http.StatusOK))
		client := newTestClient(t, server.URL, WithProjectID("proj_1"))
		result, err := client.MemoryContext(context.Background(), MemoryContextOptions{Layer: "recent"})
		if result != nil {
			t.Fatalf("result = %+v, want nil", result)
		}
		provonErr, ok := AsError(err)
		if !ok || provonErr.Code != CodeInvalidRequest {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(*requests) != 0 {
			t.Fatalf("requests = %d, want 0", len(*requests))
		}
	})

	t.Run("non-2xx uses api error", func(t *testing.T) {
		body := map[string]any{
			"error": map[string]any{
				"code":    "SETTINGS_UNAVAILABLE",
				"message": "Settings could not load.",
			},
		}
		server, requests := newRecordingServer(t, jsonHandler(t, body, http.StatusServiceUnavailable))
		client := newTestClient(t, server.URL, WithProjectID("proj_1"))
		result, err := client.MemoryContext(context.Background(), MemoryContextOptions{})
		if result != nil {
			t.Fatalf("result = %+v, want nil", result)
		}
		provonErr, ok := AsError(err)
		if !ok || provonErr.Status != http.StatusServiceUnavailable ||
			provonErr.Code != "SETTINGS_UNAVAILABLE" || provonErr.Message != "Settings could not load." {
			t.Fatalf("unexpected error: %+v", provonErr)
		}
		if len(*requests) != 1 {
			t.Fatalf("requests = %d, want 1", len(*requests))
		}
	})

	t.Run("invalid response json", func(t *testing.T) {
		server, _ := newRecordingServer(t, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("not json"))
		})
		client := newTestClient(t, server.URL, WithProjectID("proj_1"))
		result, err := client.MemoryContext(context.Background(), MemoryContextOptions{})
		if result != nil {
			t.Fatalf("result = %+v, want nil", result)
		}
		provonErr, ok := AsError(err)
		if !ok || provonErr.Code != CodeInvalidResponse {
			t.Fatalf("unexpected error: %v", err)
		}
	})

	t.Run("transport and timeout errors", func(t *testing.T) {
		unreachable, _ := newRecordingServer(t, jsonHandler(t, map[string]any{}, http.StatusOK))
		url := unreachable.URL
		unreachable.Close()
		client, err := NewClient(testAPIKey, WithBaseURL(url), WithProjectID("proj_1"))
		if err != nil {
			t.Fatal(err)
		}
		result, err := client.MemoryContext(context.Background(), MemoryContextOptions{})
		if result != nil {
			t.Fatalf("result = %+v, want nil", result)
		}
		provonErr, ok := AsError(err)
		if !ok || provonErr.Code != CodeNetworkError {
			t.Fatalf("unexpected transport error: %v", err)
		}

		slow, _ := newRecordingServer(t, func(w http.ResponseWriter, _ *http.Request) {
			time.Sleep(300 * time.Millisecond)
			w.WriteHeader(http.StatusOK)
		})
		slowClient := newTestClient(t, slow.URL, WithProjectID("proj_1"))
		start := time.Now()
		result, err = slowClient.MemoryContext(context.Background(), MemoryContextOptions{Timeout: 20 * time.Millisecond})
		if time.Since(start) > 2*time.Second {
			t.Fatal("memory context timeout did not return promptly")
		}
		if result != nil {
			t.Fatalf("result = %+v, want nil", result)
		}
		provonErr, ok = AsError(err)
		if !ok || provonErr.Code != CodeTimeout {
			t.Fatalf("unexpected timeout error: %v", err)
		}
	})
}

func sdkStringPtr(value string) *string {
	return &value
}
