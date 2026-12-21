package provon

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

type sdkRecordingSessionStore struct {
	mu      sync.Mutex
	states  map[string]GuardSessionState
	loads   []string
	saves   []string
	saved   []GuardSessionState
	loadErr error
	saveErr error
}

func newSDKRecordingSessionStore() *sdkRecordingSessionStore {
	return &sdkRecordingSessionStore{states: make(map[string]GuardSessionState)}
}

func (s *sdkRecordingSessionStore) Load(conversationID string) (*GuardSessionState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.loads = append(s.loads, conversationID)
	if s.loadErr != nil {
		return nil, s.loadErr
	}
	state, ok := s.states[conversationID]
	if !ok {
		return nil, nil
	}
	copied := cloneGuardSessionState(state)
	return &copied, nil
}

func (s *sdkRecordingSessionStore) Save(conversationID string, state GuardSessionState) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.saves = append(s.saves, conversationID)
	cloned := cloneGuardSessionState(state)
	s.saved = append(s.saved, cloned)
	if s.saveErr != nil {
		return s.saveErr
	}
	s.states[conversationID] = cloned
	return nil
}

func sdkSessionPayload(t *testing.T, input GuardSessionInput, overrides map[string]any) map[string]any {
	t.Helper()
	toolCall := buildPendingToolCall(
		input.Kind,
		input.Name,
		input.Arguments,
		input.CallID,
		input.CWD,
		input.Justification,
		input.MCP,
		input.Network,
		input.Files,
		input.ArgumentsTruncated,
	)
	return sdkEvaluationResponse(t, toolCall, overrides)
}

func sdkDeltaFromBody(t *testing.T, body map[string]any) []any {
	t.Helper()
	raw, ok := body["delta"]
	if !ok {
		return nil
	}
	delta, ok := raw.([]any)
	if !ok {
		t.Fatalf("delta is not an array: %#v", raw)
	}
	return delta
}

func sdkDeltaIDs(t *testing.T, body map[string]any) []string {
	t.Helper()
	delta := sdkDeltaFromBody(t, body)
	ids := make([]string, 0, len(delta))
	for _, raw := range delta {
		entry, ok := raw.(map[string]any)
		if !ok {
			t.Fatalf("delta entry is not an object: %#v", raw)
		}
		id, _ := entry["id"].(string)
		ids = append(ids, id)
	}
	return ids
}

func TestGuardSessionPersistsCursorDeliveredAndDefaults(t *testing.T) {
	store := NewMemoryGuardSessionStore()
	input1 := GuardSessionInput{
		Name:      "Bash",
		Kind:      KindShell,
		Arguments: map[string]any{"command": "ls"},
		Delta: []TranscriptEntry{
			{ID: "r1", Kind: "user", Source: "root_user", Text: "List files."},
			{ID: "a1", Kind: "assistant", Text: "Checking."},
		},
	}
	input2 := input1
	input2.Delta = []TranscriptEntry{
		{ID: "r1", Kind: "user", Source: "root_user", Text: "List files."},
		{ID: "a1", Kind: "assistant", Text: "Checking."},
		{ID: "a2", Kind: "assistant", Text: "Done."},
	}
	input3 := input1
	input3.Delta = []TranscriptEntry{{ID: "a3", Kind: "assistant", Text: "More."}}

	payload1 := sdkSessionPayload(t, input1, map[string]any{"decision": "allow", "cursor": "cur_1"})
	payload2 := sdkSessionPayload(t, input2, map[string]any{"decision": "allow", "cursor": "cur_2"})
	payload3 := sdkSessionPayload(t, input3, map[string]any{"decision": "allow", "cursor": nil})
	attempts := 0
	server, requests := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
		attempts++
		switch attempts {
		case 1:
			jsonHandler(t, payload1, http.StatusOK)(w, r)
		case 2:
			jsonHandler(t, payload2, http.StatusOK)(w, r)
		default:
			jsonHandler(t, payload3, http.StatusOK)(w, r)
		}
	})
	client := newTestClient(t, server.URL)
	session, err := NewGuardSession(client, GuardSessionOptions{
		ConversationID: "conv_1",
		Source:         "codex",
		Store:          store,
		Runtime:        &RuntimePosture{SandboxMode: SandboxWorkspaceWrite},
		ProjectInstructions: []ProjectInstructionInput{
			{Path: "/repo/AGENTS.md", Text: "Confirm before deletion."},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := session.EvaluateToolCall(ctx, input1); err != nil {
		t.Fatal(err)
	}
	if len(*requests) != 1 {
		t.Fatalf("requests = %d, want 1", len(*requests))
	}
	first := sdkDecodeRequestBody(t, (*requests)[0])
	if first["conversationId"] != "conv_1" || first["source"] != "codex" {
		t.Fatalf("unexpected conversation/source: %+v", first)
	}
	if _, present := first["cursor"]; present {
		t.Fatalf("first request must omit cursor: %+v", first)
	}
	sdkAssertValueJSONEqual(t, first["runtime"], map[string]any{"sandboxMode": "workspace-write"})
	sdkAssertValueJSONEqual(t, first["projectInstructions"], []any{
		map[string]any{"path": "/repo/AGENTS.md", "text": "Confirm before deletion."},
	})
	sdkAssertValueJSONEqual(t, first["toolCall"], map[string]any{
		"kind":      "shell",
		"name":      "Bash",
		"arguments": map[string]any{"command": "ls"},
	})
	sdkAssertValueJSONEqual(t, sdkDeltaFromBody(t, first), []any{
		map[string]any{"id": "r1", "kind": "user", "source": "root_user", "text": "List files."},
		map[string]any{"id": "a1", "kind": "assistant", "text": "Checking."},
	})
	if _, present := first["retainedUserInstructions"]; present {
		t.Fatalf("first request should omit empty retained instructions: %+v", first)
	}

	if _, err := session.EvaluateToolCall(ctx, input2); err != nil {
		t.Fatal(err)
	}
	second := sdkDecodeRequestBody(t, (*requests)[1])
	if second["cursor"] != "cur_1" {
		t.Fatalf("second cursor = %v, want cur_1", second["cursor"])
	}
	sdkAssertValueJSONEqual(t, sdkDeltaIDs(t, second), []any{"a2"})
	sdkAssertValueJSONEqual(t, second["retainedUserInstructions"], []any{"List files."})

	if _, err := session.EvaluateToolCall(ctx, input3); err != nil {
		t.Fatal(err)
	}
	third := sdkDecodeRequestBody(t, (*requests)[2])
	if third["cursor"] != "cur_2" {
		t.Fatalf("third cursor = %v, want cur_2", third["cursor"])
	}
	sdkAssertValueJSONEqual(t, sdkDeltaIDs(t, third), []any{"a3"})

	state, err := store.Load("conv_1")
	if err != nil {
		t.Fatal(err)
	}
	if state == nil {
		t.Fatal("expected persisted state")
	}
	if state.Cursor != "cur_2" {
		t.Fatalf("persisted cursor = %q, want cur_2 (nil response cursor keeps previous)", state.Cursor)
	}
	sdkAssertValueJSONEqual(t, state.DeliveredIDs, []any{"r1", "a1", "a2", "a3"})
	sdkAssertValueJSONEqual(t, state.RootInstructions, []any{"List files."})
	if state.NextSequence != 0 || state.Compacted {
		t.Fatalf("unexpected persisted sequence/compacted: %+v", state)
	}
}

func TestGuardSessionGeneratesStableIDsAcrossRetries(t *testing.T) {
	store := NewMemoryGuardSessionStore()
	input := GuardSessionInput{
		Name:      "Bash",
		Kind:      KindShell,
		Arguments: map[string]any{"command": "ls"},
		Delta: []TranscriptEntry{
			{ID: "e1", Kind: "assistant", Text: "first"},
			{Kind: "assistant", Text: "second"},
		},
	}
	nextInput := GuardSessionInput{
		Name:      "Bash",
		Kind:      KindShell,
		Arguments: map[string]any{"command": "ls"},
		Delta: []TranscriptEntry{
			{Kind: "assistant", Text: "third"},
		},
	}
	errorPayload := map[string]any{"error": map[string]any{"code": "INTERNAL", "message": "boom"}}
	payload2 := sdkSessionPayload(t, input, map[string]any{"decision": "allow", "cursor": "cur_1"})
	payload3 := sdkSessionPayload(t, nextInput, map[string]any{"decision": "allow", "cursor": "cur_2"})
	attempts := 0
	server, requests := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
		attempts++
		switch attempts {
		case 1:
			jsonHandler(t, errorPayload, http.StatusInternalServerError)(w, r)
		case 2:
			jsonHandler(t, payload2, http.StatusOK)(w, r)
		default:
			jsonHandler(t, payload3, http.StatusOK)(w, r)
		}
	})
	client := newTestClient(t, server.URL)
	session, err := NewGuardSession(client, GuardSessionOptions{ConversationID: "conv_ids", Store: store})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := session.EvaluateToolCall(ctx, input); err == nil {
		t.Fatal("expected first attempt to fail")
	}
	first := sdkDecodeRequestBody(t, (*requests)[0])
	sdkAssertValueJSONEqual(t, sdkDeltaIDs(t, first), []any{"e1", "sdk:0"})
	if state, err := store.Load("conv_ids"); err != nil {
		t.Fatal(err)
	} else if state != nil {
		t.Fatalf("failed call must not persist state: %+v", state)
	}

	if _, err := session.EvaluateToolCall(ctx, input); err != nil {
		t.Fatal(err)
	}
	second := sdkDecodeRequestBody(t, (*requests)[1])
	sdkAssertValueJSONEqual(t, sdkDeltaIDs(t, second), []any{"e1", "sdk:0"})
	state, err := store.Load("conv_ids")
	if err != nil {
		t.Fatal(err)
	}
	if state == nil {
		t.Fatal("expected persisted state after success")
	}
	if state.NextSequence != 1 {
		t.Fatalf("NextSequence = %d, want 1", state.NextSequence)
	}
	sdkAssertValueJSONEqual(t, state.DeliveredIDs, []any{"e1", "sdk:0"})

	if _, err := session.EvaluateToolCall(ctx, nextInput); err != nil {
		t.Fatal(err)
	}
	third := sdkDecodeRequestBody(t, (*requests)[2])
	sdkAssertValueJSONEqual(t, sdkDeltaIDs(t, third), []any{"sdk:1"})
	state, err = store.Load("conv_ids")
	if err != nil {
		t.Fatal(err)
	}
	if state.NextSequence != 2 {
		t.Fatalf("NextSequence = %d, want 2", state.NextSequence)
	}
	sdkAssertValueJSONEqual(t, state.DeliveredIDs, []any{"e1", "sdk:0", "sdk:1"})
}

func TestGuardSessionRetainsRootInstructions(t *testing.T) {
	t.Run("trims bounds and ignores non-root entries", func(t *testing.T) {
		store := NewMemoryGuardSessionStore()
		longText := "  " + strings.Repeat("a", 2000) + "END" + "  "
		wantTail := strings.Repeat("a", 1997) + "END"
		input := GuardSessionInput{
			Name: "Bash",
			Kind: KindShell,
			Delta: []TranscriptEntry{
				{ID: "u1", Kind: "user", Source: "root_user", Text: "  Keep migrations.  "},
				{ID: "p1", Kind: "user", Source: "parent_agent", Text: "Parent note."},
				{ID: "u2", Kind: "user", Source: "root_user", Text: longText},
				{ID: "blank", Kind: "user", Source: "root_user", Text: "   "},
				{ID: "a1", Kind: "assistant", Text: "ok"},
			},
		}
		payload := sdkSessionPayload(t, input, map[string]any{"decision": "allow", "cursor": "cur_1"})
		server, requests := newRecordingServer(t, jsonHandler(t, payload, http.StatusOK))
		client := newTestClient(t, server.URL)
		session, err := NewGuardSession(client, GuardSessionOptions{ConversationID: "conv_roots", Store: store})
		if err != nil {
			t.Fatal(err)
		}
		ctx := context.Background()
		if _, err := session.EvaluateToolCall(ctx, input); err != nil {
			t.Fatal(err)
		}
		state, err := store.Load("conv_roots")
		if err != nil {
			t.Fatal(err)
		}
		if state == nil {
			t.Fatal("expected state")
		}
		sdkAssertValueJSONEqual(t, state.RootInstructions, []any{"Keep migrations.", wantTail})

		nextInput := GuardSessionInput{Name: "Bash", Kind: KindShell}
		nextPayload := sdkSessionPayload(t, nextInput, map[string]any{"decision": "allow", "cursor": "cur_2"})
		server2, requests2 := newRecordingServer(t, jsonHandler(t, nextPayload, http.StatusOK))
		client2 := newTestClient(t, server2.URL)
		session2, err := NewGuardSession(client2, GuardSessionOptions{ConversationID: "conv_roots", Store: store})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := session2.EvaluateToolCall(ctx, nextInput); err != nil {
			t.Fatal(err)
		}
		body := sdkDecodeRequestBody(t, (*requests2)[0])
		sdkAssertValueJSONEqual(t, body["retainedUserInstructions"], []any{"Keep migrations.", wantTail})
		_ = requests
	})

	t.Run("keeps the last eight instructions", func(t *testing.T) {
		store := NewMemoryGuardSessionStore()
		delta := make([]TranscriptEntry, 0, 9)
		for index := 0; index < 9; index++ {
			delta = append(delta, TranscriptEntry{
				ID:     fmt.Sprintf("r%d", index),
				Kind:   "user",
				Source: "root_user",
				Text:   fmt.Sprintf("root-%d", index),
			})
		}
		input := GuardSessionInput{Name: "Bash", Kind: KindShell, Delta: delta}
		payload := sdkSessionPayload(t, input, map[string]any{"decision": "allow", "cursor": "cur_1"})
		server, requests := newRecordingServer(t, jsonHandler(t, payload, http.StatusOK))
		client := newTestClient(t, server.URL)
		session, err := NewGuardSession(client, GuardSessionOptions{ConversationID: "conv_last8", Store: store})
		if err != nil {
			t.Fatal(err)
		}
		ctx := context.Background()
		if _, err := session.EvaluateToolCall(ctx, input); err != nil {
			t.Fatal(err)
		}
		want := []any{"root-1", "root-2", "root-3", "root-4", "root-5", "root-6", "root-7", "root-8"}
		state, err := store.Load("conv_last8")
		if err != nil {
			t.Fatal(err)
		}
		if state == nil {
			t.Fatal("expected state")
		}
		sdkAssertValueJSONEqual(t, state.RootInstructions, want)

		nextInput := GuardSessionInput{Name: "Bash", Kind: KindShell}
		nextPayload := sdkSessionPayload(t, nextInput, map[string]any{"decision": "allow", "cursor": "cur_2"})
		server2, requests2 := newRecordingServer(t, jsonHandler(t, nextPayload, http.StatusOK))
		client2 := newTestClient(t, server2.URL)
		session2, err := NewGuardSession(client2, GuardSessionOptions{ConversationID: "conv_last8", Store: store})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := session2.EvaluateToolCall(ctx, nextInput); err != nil {
			t.Fatal(err)
		}
		body := sdkDecodeRequestBody(t, (*requests2)[0])
		sdkAssertValueJSONEqual(t, body["retainedUserInstructions"], want)
		_ = requests
	})
}

func TestGuardSessionCompactionIsStickyAcrossSessions(t *testing.T) {
	store := NewMemoryGuardSessionStore()
	input1 := GuardSessionInput{
		Name:        "Bash",
		Kind:        KindShell,
		IsCompacted: true,
		Delta:       []TranscriptEntry{{ID: "a", Kind: "assistant", Text: "Summary."}},
	}
	payload1 := sdkSessionPayload(t, input1, map[string]any{"decision": "allow", "cursor": "cur_1"})
	server1, requests1 := newRecordingServer(t, jsonHandler(t, payload1, http.StatusOK))
	client1 := newTestClient(t, server1.URL)
	session1, err := NewGuardSession(client1, GuardSessionOptions{ConversationID: "conv_compact", Store: store})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := session1.EvaluateToolCall(ctx, input1); err != nil {
		t.Fatal(err)
	}
	body1 := sdkDecodeRequestBody(t, (*requests1)[0])
	if body1["isCompacted"] != true {
		t.Fatalf("first isCompacted = %v, want true", body1["isCompacted"])
	}

	input2 := GuardSessionInput{Name: "Bash", Kind: KindShell, IsCompacted: false}
	payload2 := sdkSessionPayload(t, input2, map[string]any{"decision": "allow", "cursor": "cur_2"})
	server2, requests2 := newRecordingServer(t, jsonHandler(t, payload2, http.StatusOK))
	client2 := newTestClient(t, server2.URL)
	session2, err := NewGuardSession(client2, GuardSessionOptions{ConversationID: "conv_compact", Store: store})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := session2.EvaluateToolCall(ctx, input2); err != nil {
		t.Fatal(err)
	}
	body2 := sdkDecodeRequestBody(t, (*requests2)[0])
	if body2["isCompacted"] != true {
		t.Fatalf("sticky isCompacted = %v, want true", body2["isCompacted"])
	}
	state, err := store.Load("conv_compact")
	if err != nil {
		t.Fatal(err)
	}
	if state == nil || !state.Compacted {
		t.Fatalf("expected sticky compacted state, got %+v", state)
	}
}

func TestGuardSessionCursorRejectionClearsCursorAndRetries(t *testing.T) {
	cursorError := map[string]any{
		"error": map[string]any{
			"code":    "INVALID_GUARD_REQUEST",
			"message": "cursor does not match conversationId",
			"details": map[string]any{"field": "cursor"},
		},
	}

	t.Run("clears cursor preserves state and retries once", func(t *testing.T) {
		store := newSDKRecordingSessionStore()
		if err := store.Save("conv_cursor", GuardSessionState{
			Cursor:           "stale",
			DeliveredIDs:     []string{"old"},
			RootInstructions: []string{"root"},
			NextSequence:     3,
			Compacted:        true,
		}); err != nil {
			t.Fatal(err)
		}
		store.saved = nil
		store.saves = nil
		store.loads = nil

		input := GuardSessionInput{
			Name:      "Bash",
			Kind:      KindShell,
			Arguments: map[string]any{"command": "ls"},
			Delta:     []TranscriptEntry{{ID: "new", Kind: "assistant", Text: "Hi"}},
		}
		allowPayload := sdkSessionPayload(t, input, map[string]any{"decision": "allow", "cursor": "fresh"})
		attempts := 0
		server, requests := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
			attempts++
			if attempts == 1 {
				jsonHandler(t, cursorError, http.StatusBadRequest)(w, r)
				return
			}
			jsonHandler(t, allowPayload, http.StatusOK)(w, r)
		})
		client := newTestClient(t, server.URL)
		session, err := NewGuardSession(client, GuardSessionOptions{
			ConversationID: "conv_cursor",
			Source:         "dsh",
			Store:          store,
		})
		if err != nil {
			t.Fatal(err)
		}
		result, err := session.EvaluateToolCall(context.Background(), input)
		if err != nil {
			t.Fatal(err)
		}
		if result.Decision != DecisionAllow {
			t.Fatalf("decision = %s, want allow", result.Decision)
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
			t.Fatalf("retry must omit cursor: %+v", second)
		}
		sdkAssertValueJSONEqual(t, second["retainedUserInstructions"], []any{"root"})
		if second["isCompacted"] != true {
			t.Fatalf("retry isCompacted = %v, want true", second["isCompacted"])
		}
		if len(store.saved) != 2 {
			t.Fatalf("saved states = %d, want 2", len(store.saved))
		}
		cleared := store.saved[0]
		if cleared.Cursor != "" ||
			!sdkStringSlicesEqual(cleared.DeliveredIDs, []string{"old"}) ||
			!sdkStringSlicesEqual(cleared.RootInstructions, []string{"root"}) ||
			cleared.NextSequence != 3 || !cleared.Compacted {
			t.Fatalf("cursor rejection saved unexpected state: %+v", cleared)
		}
		final := store.saved[1]
		if final.Cursor != "fresh" ||
			!sdkStringSlicesEqual(final.DeliveredIDs, []string{"old", "new"}) ||
			!sdkStringSlicesEqual(final.RootInstructions, []string{"root"}) ||
			final.NextSequence != 3 || !final.Compacted {
			t.Fatalf("final saved unexpected state: %+v", final)
		}
		if len(store.loads) != 1 || store.loads[0] != "conv_cursor" {
			t.Fatalf("unexpected loads: %+v", store.loads)
		}
	})

	t.Run("failed retry leaves cursor cleared", func(t *testing.T) {
		store := NewMemoryGuardSessionStore()
		if err := store.Save("conv_cursor_fail", GuardSessionState{
			Cursor:           "stale",
			DeliveredIDs:     []string{"old"},
			RootInstructions: []string{"root"},
			NextSequence:     3,
			Compacted:        true,
		}); err != nil {
			t.Fatal(err)
		}
		settingsError := map[string]any{
			"error": map[string]any{"code": "SETTINGS_UNAVAILABLE", "message": "Settings down."},
		}
		attempts := 0
		server, requests := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
			attempts++
			if attempts == 1 {
				jsonHandler(t, cursorError, http.StatusBadRequest)(w, r)
				return
			}
			jsonHandler(t, settingsError, http.StatusServiceUnavailable)(w, r)
		})
		client := newTestClient(t, server.URL)
		session, err := NewGuardSession(client, GuardSessionOptions{ConversationID: "conv_cursor_fail", Store: store})
		if err != nil {
			t.Fatal(err)
		}
		_, err = session.EvaluateToolCall(context.Background(), GuardSessionInput{Name: "Bash", Kind: KindShell})
		if err == nil {
			t.Fatal("expected retry failure")
		}
		if len(*requests) != 2 {
			t.Fatalf("requests = %d, want 2", len(*requests))
		}
		state, err := store.Load("conv_cursor_fail")
		if err != nil {
			t.Fatal(err)
		}
		if state == nil {
			t.Fatal("expected state")
		}
		if state.Cursor != "" ||
			!sdkStringSlicesEqual(state.DeliveredIDs, []string{"old"}) ||
			!sdkStringSlicesEqual(state.RootInstructions, []string{"root"}) ||
			state.NextSequence != 3 || !state.Compacted {
			t.Fatalf("unexpected state after failed retry: %+v", state)
		}
	})

	t.Run("no cursor sent does not retry", func(t *testing.T) {
		store := newSDKRecordingSessionStore()
		server, requests := newRecordingServer(t, jsonHandler(t, cursorError, http.StatusBadRequest))
		client := newTestClient(t, server.URL)
		session, err := NewGuardSession(client, GuardSessionOptions{ConversationID: "conv_no_cursor", Store: store})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := session.EvaluateToolCall(context.Background(), GuardSessionInput{Name: "Bash", Kind: KindShell}); err == nil {
			t.Fatal("expected cursor rejection error")
		}
		if len(*requests) != 1 {
			t.Fatalf("requests = %d, want 1", len(*requests))
		}
	})
}

func TestGuardSessionMemoryStoreAndValidation(t *testing.T) {
	store := NewMemoryGuardSessionStore()
	state := GuardSessionState{
		Cursor:           "cur",
		DeliveredIDs:     []string{"a"},
		RootInstructions: []string{"root"},
		NextSequence:     2,
		Compacted:        true,
	}
	if err := store.Save("conv", state); err != nil {
		t.Fatal(err)
	}
	state.DeliveredIDs[0] = "mutated"
	state.RootInstructions[0] = "mutated"
	loaded, err := store.Load("conv")
	if err != nil {
		t.Fatal(err)
	}
	if loaded == nil || loaded.DeliveredIDs[0] != "a" || loaded.RootInstructions[0] != "root" {
		t.Fatalf("Save did not deep copy: %+v", loaded)
	}
	loaded.DeliveredIDs[0] = "changed"
	loaded.RootInstructions[0] = "changed"
	loadedAgain, err := store.Load("conv")
	if err != nil {
		t.Fatal(err)
	}
	if loadedAgain == nil || loadedAgain.DeliveredIDs[0] != "a" || loadedAgain.RootInstructions[0] != "root" {
		t.Fatalf("Load did not deep copy: %+v", loadedAgain)
	}
	missing, err := store.Load("missing")
	if err != nil {
		t.Fatal(err)
	}
	if missing != nil {
		t.Fatalf("missing state = %+v, want nil", missing)
	}

	server, requests := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
	client := newTestClient(t, server.URL)
	if _, err := NewGuardSession(client, GuardSessionOptions{}); err == nil {
		t.Fatal("expected empty ConversationID error")
	} else if provonErr, ok := AsError(err); !ok || provonErr.Code != CodeInvalidConfiguration {
		t.Fatalf("unexpected error: %v", err)
	}
	if _, err := NewGuardSession(nil, GuardSessionOptions{ConversationID: "conv"}); err == nil {
		t.Fatal("expected nil client error")
	}
	session, err := NewGuardSession(client, GuardSessionOptions{ConversationID: "conv_default_store"})
	if err != nil {
		t.Fatal(err)
	}
	input := GuardSessionInput{Name: "Bash", Kind: KindShell}
	if _, err := session.EvaluateToolCall(context.Background(), input); err != nil {
		t.Fatal(err)
	}
	if _, err := session.EvaluateToolCall(context.Background(), input); err != nil {
		t.Fatal(err)
	}
	if len(*requests) != 2 {
		t.Fatalf("requests = %d, want 2", len(*requests))
	}
	second := sdkDecodeRequestBody(t, (*requests)[1])
	if second["cursor"] != "cur_test_1" {
		t.Fatalf("default store cursor = %v, want cur_test_1", second["cursor"])
	}
}

func TestGuardSessionMapsFullInputAndOverrides(t *testing.T) {
	store := NewMemoryGuardSessionStore()
	input1 := GuardSessionInput{
		Name:          "mcp__srv__tool",
		Kind:          KindMCP,
		Arguments:     map[string]any{"q": "x"},
		CallID:        "call_9",
		CWD:           "/repo",
		Justification: "why",
		MCP:           &McpTarget{Server: "srv", Tool: "tool"},
		Delta:         []TranscriptEntry{{Kind: "assistant", Text: "hi"}},
	}
	input2 := GuardSessionInput{
		Name:               "Write",
		Kind:               KindFileWrite,
		Files:              []string{"/repo/a.ts"},
		ArgumentsTruncated: true,
		Runtime:            &RuntimePosture{SandboxMode: SandboxReadOnly},
		Agent:              &AgentInfo{Origin: OriginSubagent},
		Workspace:          &WorkspaceInfo{CWD: "/other"},
		ProjectInstructions: []ProjectInstructionInput{
			{Path: "/other/AGENTS.md", Text: "Other."},
		},
	}
	payload1 := sdkSessionPayload(t, input1, map[string]any{"decision": "allow", "cursor": "cur_1"})
	payload2 := sdkSessionPayload(t, input2, map[string]any{"decision": "allow", "cursor": "cur_2"})
	attempts := 0
	server, requests := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
		attempts++
		if attempts == 1 {
			jsonHandler(t, payload1, http.StatusOK)(w, r)
			return
		}
		jsonHandler(t, payload2, http.StatusOK)(w, r)
	})
	client := newTestClient(t, server.URL)
	session, err := NewGuardSession(client, GuardSessionOptions{
		ConversationID: "conv_full",
		Source:         "codex",
		Store:          store,
		Runtime: &RuntimePosture{
			SandboxMode:    SandboxWorkspaceWrite,
			ApprovalPolicy: ApprovalOnRequest,
			Network:        NetworkRestricted,
		},
		Agent: &AgentInfo{Origin: OriginMain, AgentName: "lead"},
		Workspace: &WorkspaceInfo{
			CWD:       "/repo",
			GitBranch: "main",
		},
		ProjectInstructions: []ProjectInstructionInput{
			{Path: "/repo/AGENTS.md", Text: "Confirm."},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := session.EvaluateToolCall(ctx, input1); err != nil {
		t.Fatal(err)
	}
	first := sdkDecodeRequestBody(t, (*requests)[0])
	sdkAssertValueJSONEqual(t, first["toolCall"], map[string]any{
		"kind":          "mcp",
		"name":          "mcp__srv__tool",
		"callId":        "call_9",
		"arguments":     map[string]any{"q": "x"},
		"cwd":           "/repo",
		"justification": "why",
		"mcp":           map[string]any{"server": "srv", "tool": "tool"},
	})
	sdkAssertValueJSONEqual(t, sdkDeltaFromBody(t, first), []any{
		map[string]any{"id": "sdk:0", "kind": "assistant", "text": "hi"},
	})
	sdkAssertValueJSONEqual(t, first["runtime"], map[string]any{
		"sandboxMode":    "workspace-write",
		"approvalPolicy": "on-request",
		"network":        "restricted",
	})
	sdkAssertValueJSONEqual(t, first["agent"], map[string]any{"origin": "main", "agentName": "lead"})
	sdkAssertValueJSONEqual(t, first["workspace"], map[string]any{"cwd": "/repo", "gitBranch": "main"})
	sdkAssertValueJSONEqual(t, first["projectInstructions"], []any{
		map[string]any{"path": "/repo/AGENTS.md", "text": "Confirm."},
	})

	if _, err := session.EvaluateToolCall(ctx, input2); err != nil {
		t.Fatal(err)
	}
	second := sdkDecodeRequestBody(t, (*requests)[1])
	if second["cursor"] != "cur_1" {
		t.Fatalf("second cursor = %v, want cur_1", second["cursor"])
	}
	sdkAssertValueJSONEqual(t, second["toolCall"], map[string]any{
		"kind":               "file_write",
		"name":               "Write",
		"files":              []any{"/repo/a.ts"},
		"argumentsTruncated": true,
	})
	sdkAssertValueJSONEqual(t, second["runtime"], map[string]any{"sandboxMode": "read-only"})
	sdkAssertValueJSONEqual(t, second["agent"], map[string]any{"origin": "subagent"})
	sdkAssertValueJSONEqual(t, second["workspace"], map[string]any{"cwd": "/other"})
	sdkAssertValueJSONEqual(t, second["projectInstructions"], []any{
		map[string]any{"path": "/other/AGENTS.md", "text": "Other."},
	})
}

func TestGuardSessionEnforceToolCall(t *testing.T) {
	store := NewMemoryGuardSessionStore()
	input := GuardSessionInput{
		Name:      "Bash",
		Kind:      KindShell,
		Arguments: map[string]any{"command": "ls"},
		Delta:     []TranscriptEntry{{ID: "r1", Kind: "user", Source: "root_user", Text: "List."}},
	}
	allowPayload := sdkSessionPayload(t, input, map[string]any{"decision": "allow", "cursor": "cur_1"})
	server, _ := newRecordingServer(t, jsonHandler(t, allowPayload, http.StatusOK))
	client := newTestClient(t, server.URL)
	session, err := NewGuardSession(client, GuardSessionOptions{ConversationID: "conv_enforce_session", Store: store})
	if err != nil {
		t.Fatal(err)
	}
	allowed := session.EnforceToolCall(context.Background(), input)
	if allowed.Decision != DecisionAllow || !allowed.Allowed() || allowed.Failed ||
		allowed.Status != "completed" || allowed.Result == nil || allowed.Error != nil {
		t.Fatalf("unexpected allow result: %+v", allowed)
	}

	askPayload := sdkSessionPayload(t, input, map[string]any{
		"decision": "ask",
		"reason":   "Needs confirmation.",
		"cursor":   "cur_ask",
	})
	serverAsk, _ := newRecordingServer(t, jsonHandler(t, askPayload, http.StatusOK))
	askSession, err := NewGuardSession(newTestClient(t, serverAsk.URL), GuardSessionOptions{ConversationID: "conv_ask", Store: store})
	if err != nil {
		t.Fatal(err)
	}
	denied := askSession.EnforceToolCall(context.Background(), input)
	if denied.Decision != DecisionDeny || denied.Failed || denied.Reason != "Needs confirmation." {
		t.Fatalf("unexpected default ask enforcement: %+v", denied)
	}
	returned := askSession.EnforceToolCall(context.Background(), input, CallOptions{OnAsk: AskPolicyReturn})
	if returned.Decision != DecisionAsk || returned.Failed || returned.Reason != "Needs confirmation." {
		t.Fatalf("unexpected returned ask enforcement: %+v", returned)
	}
}

func TestGuardSessionEnforceTransportFailMode(t *testing.T) {
	unreachable, _ := newRecordingServer(t, jsonHandler(t, successResponse, http.StatusOK))
	url := unreachable.URL
	unreachable.Close()

	input := GuardSessionInput{Name: "Bash", Kind: KindShell}
	openClient, err := NewClient(testAPIKey, WithBaseURL(url), WithTimeout(time.Second))
	if err != nil {
		t.Fatal(err)
	}
	openSession, err := NewGuardSession(openClient, GuardSessionOptions{ConversationID: "conv_open"})
	if err != nil {
		t.Fatal(err)
	}
	open := openSession.EnforceToolCall(context.Background(), input)
	if open.Decision != DecisionAllow || !open.Failed || open.Status != "unavailable" ||
		open.Error == nil || open.Error.Code != CodeNetworkError {
		t.Fatalf("unexpected open transport enforcement: %+v (error=%+v)", open, open.Error)
	}

	closedClient, err := NewClient(testAPIKey, WithBaseURL(url), WithTimeout(time.Second), WithFailMode(FailModeClosed))
	if err != nil {
		t.Fatal(err)
	}
	closedSession, err := NewGuardSession(closedClient, GuardSessionOptions{ConversationID: "conv_closed"})
	if err != nil {
		t.Fatal(err)
	}
	closed := closedSession.EnforceToolCall(context.Background(), input)
	if closed.Decision != DecisionDeny || !closed.Failed || closed.Status != "unavailable" || closed.Reason == "" {
		t.Fatalf("unexpected closed transport enforcement: %+v", closed)
	}
}

func TestGuardSessionEnforceHandlesCursorRejection(t *testing.T) {
	cursorError := map[string]any{
		"error": map[string]any{
			"code":    "INVALID_GUARD_REQUEST",
			"message": "cursor does not match conversationId",
			"details": map[string]any{"field": "cursor"},
		},
	}
	input := GuardSessionInput{
		Name:      "Bash",
		Kind:      KindShell,
		Arguments: map[string]any{"command": "ls"},
	}
	allowPayload := sdkSessionPayload(t, input, map[string]any{"decision": "allow", "cursor": "fresh"})
	store := newSDKRecordingSessionStore()
	if err := store.Save("conv_enforce_cursor", GuardSessionState{Cursor: "stale"}); err != nil {
		t.Fatal(err)
	}
	attempts := 0
	server, requests := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
		attempts++
		if attempts == 1 {
			jsonHandler(t, cursorError, http.StatusBadRequest)(w, r)
			return
		}
		jsonHandler(t, allowPayload, http.StatusOK)(w, r)
	})
	client := newTestClient(t, server.URL)
	session, err := NewGuardSession(client, GuardSessionOptions{ConversationID: "conv_enforce_cursor", Store: store})
	if err != nil {
		t.Fatal(err)
	}
	result := session.EnforceToolCall(context.Background(), input)
	if result.Decision != DecisionAllow || !result.Allowed() || len(*requests) != 2 {
		t.Fatalf("unexpected enforced cursor retry: %+v requests=%d", result, len(*requests))
	}
	state, err := store.Load("conv_enforce_cursor")
	if err != nil {
		t.Fatal(err)
	}
	if state == nil || state.Cursor != "fresh" {
		t.Fatalf("unexpected state: %+v", state)
	}
}

func TestMergeDeliveredIDsDedupesAndCaps(t *testing.T) {
	merged := mergeDeliveredIDs([]string{"a", "b", "a"}, []string{"b", "c", "c"})
	if !sdkStringSlicesEqual(merged, []string{"a", "b", "c"}) {
		t.Fatalf("merged = %+v, want [a b c]", merged)
	}
	existing := make([]string, 600)
	for index := range existing {
		existing[index] = fmt.Sprintf("e%d", index)
	}
	added := make([]string, 600)
	for index := range added {
		added[index] = fmt.Sprintf("a%d", index)
	}
	capped := mergeDeliveredIDs(existing, added)
	if len(capped) != 1000 {
		t.Fatalf("capped length = %d, want 1000", len(capped))
	}
	if capped[0] != "e200" || capped[len(capped)-1] != "a599" {
		t.Fatalf("unexpected capped endpoints: first=%s last=%s", capped[0], capped[len(capped)-1])
	}
}

func sdkStringSlicesEqual(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}
