package provon

import (
	"context"
	"errors"
	"net/http"
	"sync/atomic"
	"testing"
	"time"
)

func shellTestCall() ToolCall {
	return ToolCall{Kind: KindShell, Name: "Bash", Arguments: map[string]any{"command": "npm test"}}
}

func TestGuardSessionTracksCursorDeliveredIDsInstructionsAndCompaction(t *testing.T) {
	store := NewMemoryGuardSessionStore()
	cursors := []string{"cur_1", "cur_2", "cur_3"}
	var index int32
	server, rec := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
		call := int(atomic.AddInt32(&index, 1)) - 1
		body := readRequestBodyMap(t, r)
		cursor := ""
		if call < len(cursors) {
			cursor = cursors[call]
		}
		writeJSON(w, http.StatusOK, evaluationPayload(actionHashForBody(t, body), map[string]any{"cursor": cursor}))
	})
	client := newTestClient(t, server.URL)
	session, err := client.Guard.Session(GuardSessionOptions{
		ConversationID: "conv_1",
		Store:          store,
		Source:         SourceClaude,
		Workspace:      &WorkspaceInfo{CWD: "/repo"},
	})
	if err != nil {
		t.Fatalf("Session: %v", err)
	}
	ctx := context.Background()

	first, err := session.Decide(ctx, SessionRequest{
		ToolCall: shellTestCall(),
		Delta: []TranscriptEntry{
			UserMessage("hi", WithEntryID("m1")),
			UserMessage("duplicate", WithEntryID("m1")),
			AssistantMessage("sure"),
		},
	})
	if err != nil {
		t.Fatalf("first Decide: %v", err)
	}
	if first.Decision != DecisionAllow {
		t.Fatalf("first verdict = %+v", first)
	}
	firstBody := decodeJSONMap(t, rec.at(t, 0).body)
	assertValueEqual(t, firstBody["conversationId"], "conv_1")
	assertValueEqual(t, firstBody["source"], "claude")
	assertValueEqual(t, firstBody["workspace"], map[string]any{"cwd": "/repo"})
	assertValueEqual(t, firstBody["isCompacted"], false)
	assertValueEqual(t, firstBody["retainedUserInstructions"], []any{})
	assertValueEqual(t, firstBody["delta"], []any{
		map[string]any{"kind": "user", "source": "root_user", "text": "hi", "id": "m1"},
		map[string]any{"kind": "assistant", "text": "sure", "id": "sdk:0"},
	})
	if _, ok := firstBody["cursor"]; ok {
		t.Fatalf("first request has cursor: %#v", firstBody)
	}
	afterFirst, err := store.Load("conv_1")
	if err != nil || afterFirst == nil {
		t.Fatalf("store load: %v, %+v", err, afterFirst)
	}
	if afterFirst.Revision != 1 {
		t.Fatalf("revision = %d, want 1", afterFirst.Revision)
	}
	if afterFirst.State.SchemaVersion != 1 || afterFirst.State.Cursor == nil || *afterFirst.State.Cursor != "cur_1" {
		t.Fatalf("state cursor = %+v", afterFirst.State)
	}
	assertValueEqual(t, afterFirst.State.DeliveredIDs, []any{"m1", "sdk:0"})
	assertValueEqual(t, afterFirst.State.RetainedInstructions, []any{"hi"})
	if afterFirst.State.NextSequence != 1 || afterFirst.State.Compacted {
		t.Fatalf("state = %+v", afterFirst.State)
	}

	_, err = session.Decide(ctx, SessionRequest{
		ToolCall:    shellTestCall(),
		IsCompacted: true,
		Delta: []TranscriptEntry{
			UserMessage("hi", WithEntryID("m1")),
			UserMessage("Do not delete", WithEntryID("m2")),
			AssistantMessage("ok", WithEntryID("m3")),
		},
	})
	if err != nil {
		t.Fatalf("second Decide: %v", err)
	}
	secondBody := decodeJSONMap(t, rec.at(t, 1).body)
	assertValueEqual(t, secondBody["cursor"], "cur_1")
	assertValueEqual(t, secondBody["isCompacted"], true)
	assertValueEqual(t, secondBody["retainedUserInstructions"], []any{"hi"})
	assertValueEqual(t, secondBody["delta"], []any{
		map[string]any{"kind": "user", "source": "root_user", "text": "Do not delete", "id": "m2"},
		map[string]any{"kind": "assistant", "text": "ok", "id": "m3"},
	})
	afterSecond, _ := store.Load("conv_1")
	if afterSecond.Revision != 2 {
		t.Fatalf("revision = %d, want 2", afterSecond.Revision)
	}
	assertValueEqual(t, afterSecond.State.RetainedInstructions, []any{"hi", "Do not delete"})
	if !afterSecond.State.Compacted {
		t.Fatalf("compacted = false, want true")
	}

	_, err = session.Decide(ctx, SessionRequest{
		ToolCall: shellTestCall(),
		Delta:    []TranscriptEntry{UserMessage("next", WithEntryID("m4"))},
	})
	if err != nil {
		t.Fatalf("third Decide: %v", err)
	}
	thirdBody := decodeJSONMap(t, rec.at(t, 2).body)
	assertValueEqual(t, thirdBody["cursor"], "cur_2")
	assertValueEqual(t, thirdBody["isCompacted"], true)
	assertValueEqual(t, thirdBody["retainedUserInstructions"], []any{"hi", "Do not delete"})
	assertValueEqual(t, thirdBody["delta"], []any{
		map[string]any{"kind": "user", "source": "root_user", "text": "next", "id": "m4"},
	})
	afterThird, _ := store.Load("conv_1")
	if afterThird.Revision != 3 {
		t.Fatalf("revision = %d, want 3", afterThird.Revision)
	}
	assertValueEqual(t, afterThird.State.RetainedInstructions, []any{"hi", "Do not delete", "next"})
}

func TestGuardSessionClearsRejectedCursorAndRetriesOnce(t *testing.T) {
	store := NewMemoryGuardSessionStore()
	initial := GuardSessionState{
		SchemaVersion:        1,
		Cursor:               stringPtr("stale"),
		DeliveredIDs:         []string{},
		RetainedInstructions: []string{},
		NextSequence:         0,
		Compacted:            false,
	}
	if saved, err := store.Save("conv_1", initial, nil); err != nil || !saved {
		t.Fatalf("seed store: saved=%v err=%v", saved, err)
	}
	var count int32
	server, rec := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
		if atomic.AddInt32(&count, 1) == 1 {
			writeJSON(w, http.StatusBadRequest, map[string]any{
				"error": map[string]any{
					"code":    "INVALID_GUARD_REQUEST",
					"message": "cursor mismatch",
					"details": map[string]any{"field": "cursor"},
				},
			})
			return
		}
		body := readRequestBodyMap(t, r)
		writeJSON(w, http.StatusOK, evaluationPayload(actionHashForBody(t, body), map[string]any{"cursor": nil}))
	})
	client := newTestClient(t, server.URL)
	session, err := client.Guard.Session(GuardSessionOptions{ConversationID: "conv_1", Store: store})
	if err != nil {
		t.Fatal(err)
	}
	verdict, err := session.Decide(context.Background(), SessionRequest{
		ToolCall: shellTestCall(),
		Delta:    []TranscriptEntry{UserMessage("hello", WithEntryID("m1"))},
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
	assertValueEqual(t, decodeJSONMap(t, rec.at(t, 0).body)["cursor"], "stale")
	if _, ok := decodeJSONMap(t, rec.at(t, 1).body)["cursor"]; ok {
		t.Fatalf("retry body still has cursor")
	}
	record, _ := store.Load("conv_1")
	if record.Revision != 2 {
		t.Fatalf("revision = %d, want 2", record.Revision)
	}
	if record.State.Cursor != nil {
		t.Fatalf("cursor = %q, want nil", *record.State.Cursor)
	}
	assertValueEqual(t, record.State.DeliveredIDs, []any{"m1"})
}

func TestGuardSessionValidationErrorsAlwaysReturnInvalidRequest(t *testing.T) {
	server, rec := newRecordingServer(t, signedGuardHandler(t, nil))
	client := newTestClient(t, server.URL)
	session, err := client.Guard.Session(GuardSessionOptions{ConversationID: "conv_1"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = session.Decide(context.Background(), SessionRequest{
		ToolCall: ToolCall{Kind: KindMCP, Name: "tool"},
	}, GuardOptions{OnFailure: FailureOpen})
	assertErrorCode(t, err, CodeInvalidRequest)
	if rec.len() != 0 {
		t.Fatalf("requests = %d, want 0", rec.len())
	}
}

type funcStore struct {
	load func(string) (*GuardSessionRecord, error)
	save func(string, GuardSessionState, *int) (bool, error)
}

func (s funcStore) Load(conversationID string) (*GuardSessionRecord, error) {
	return s.load(conversationID)
}

func (s funcStore) Save(conversationID string, state GuardSessionState, expectedRevision *int) (bool, error) {
	return s.save(conversationID, state, expectedRevision)
}

func TestGuardSessionStoreFailuresAndConflictsUseFailureHandling(t *testing.T) {
	server, _ := newRecordingServer(t, signedGuardHandler(t, map[string]any{"cursor": "cur"}))
	client := newTestClient(t, server.URL)

	throwingLoad := funcStore{
		load: func(string) (*GuardSessionRecord, error) { return nil, errors.New("disk down") },
		save: func(string, GuardSessionState, *int) (bool, error) { return true, nil },
	}
	loadSession, err := client.Guard.Session(GuardSessionOptions{ConversationID: "conv_1", Store: throwingLoad})
	if err != nil {
		t.Fatal(err)
	}
	_, err = loadSession.Decide(context.Background(), SessionRequest{ToolCall: shellTestCall()})
	assertErrorCode(t, err, CodeSessionStoreError)
	openVerdict, err := loadSession.Decide(context.Background(), SessionRequest{ToolCall: shellTestCall()}, GuardOptions{OnFailure: FailureOpen})
	if err != nil {
		t.Fatalf("open Decide: %v", err)
	}
	if openVerdict.Decision != DecisionAllow || !openVerdict.Failed || openVerdict.Error == nil || openVerdict.Error.Code != CodeSessionStoreError {
		t.Fatalf("open verdict = %+v", openVerdict)
	}

	conflictStore := funcStore{
		load: func(string) (*GuardSessionRecord, error) { return nil, nil },
		save: func(string, GuardSessionState, *int) (bool, error) { return false, nil },
	}
	conflictSession, err := client.Guard.Session(GuardSessionOptions{ConversationID: "conv_1", Store: conflictStore})
	if err != nil {
		t.Fatal(err)
	}
	_, err = conflictSession.Decide(context.Background(), SessionRequest{ToolCall: shellTestCall()})
	assertErrorCode(t, err, CodeSessionConflict)
	closedVerdict, err := conflictSession.Decide(context.Background(), SessionRequest{ToolCall: shellTestCall()}, GuardOptions{OnFailure: FailureClosed})
	if err != nil {
		t.Fatalf("closed Decide: %v", err)
	}
	if closedVerdict.Decision != DecisionDeny || !closedVerdict.Failed || closedVerdict.Error == nil || closedVerdict.Error.Code != CodeSessionConflict {
		t.Fatalf("closed verdict = %+v", closedVerdict)
	}

	invalidStore := funcStore{
		load: func(string) (*GuardSessionRecord, error) {
			return &GuardSessionRecord{
				Revision: 1,
				State:    GuardSessionState{SchemaVersion: 2},
			}, nil
		},
		save: func(string, GuardSessionState, *int) (bool, error) { return true, nil },
	}
	invalidSession, err := client.Guard.Session(GuardSessionOptions{ConversationID: "conv_1", Store: invalidStore})
	if err != nil {
		t.Fatal(err)
	}
	_, err = invalidSession.Decide(context.Background(), SessionRequest{ToolCall: shellTestCall()})
	assertErrorCode(t, err, CodeSessionStoreError)
}

func TestGuardSessionsShareDefaultStoreAndSerializePerConversation(t *testing.T) {
	var calls int32
	firstStarted := make(chan struct{})
	releaseFirst := make(chan struct{})
	server, rec := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
		call := atomic.AddInt32(&calls, 1)
		body := readRequestBodyMap(t, r)
		hash := actionHashForBody(t, body)
		if call == 1 {
			close(firstStarted)
			<-releaseFirst
			writeJSON(w, http.StatusOK, evaluationPayload(hash, map[string]any{"cursor": "cur_1"}))
			return
		}
		writeJSON(w, http.StatusOK, evaluationPayload(hash, map[string]any{"cursor": "cur_2"}))
	})
	client := newTestClient(t, server.URL)
	first, err := client.Guard.Session(GuardSessionOptions{ConversationID: "conv_shared"})
	if err != nil {
		t.Fatal(err)
	}
	second, err := client.Guard.Session(GuardSessionOptions{ConversationID: "conv_shared"})
	if err != nil {
		t.Fatal(err)
	}

	errs := make(chan error, 2)
	go func() {
		_, err := first.Decide(context.Background(), SessionRequest{
			ToolCall: shellTestCall(),
			Delta:    []TranscriptEntry{UserMessage("a", WithEntryID("m1"))},
		})
		errs <- err
	}()
	<-firstStarted
	go func() {
		_, err := second.Decide(context.Background(), SessionRequest{
			ToolCall: shellTestCall(),
			Delta:    []TranscriptEntry{UserMessage("b", WithEntryID("m2"))},
		})
		errs <- err
	}()
	time.Sleep(30 * time.Millisecond)
	if got := atomic.LoadInt32(&calls); got != 1 {
		t.Fatalf("second request started before first finished: calls=%d", got)
	}
	close(releaseFirst)
	for i := 0; i < 2; i++ {
		if err := <-errs; err != nil {
			t.Fatalf("Decide: %v", err)
		}
	}
	if rec.len() != 2 {
		t.Fatalf("requests = %d, want 2", rec.len())
	}
	secondBody := decodeJSONMap(t, rec.at(t, 1).body)
	assertValueEqual(t, secondBody["cursor"], "cur_1")
	assertValueEqual(t, secondBody["delta"], []any{
		map[string]any{"kind": "user", "source": "root_user", "text": "b", "id": "m2"},
	})
}

func TestGuardSessionValidatesConversationIDAndOverridesDefaults(t *testing.T) {
	server, rec := newRecordingServer(t, signedGuardHandler(t, nil))
	client := newTestClient(t, server.URL)
	if _, err := client.Guard.Session(GuardSessionOptions{ConversationID: ""}); err == nil {
		t.Fatal("expected invalid configuration error")
	} else {
		assertErrorCode(t, err, CodeInvalidConfiguration)
	}

	session, err := client.Guard.Session(GuardSessionOptions{
		ConversationID: "conv_override",
		Source:         SourceClaude,
		Workspace:      &WorkspaceInfo{CWD: "/default"},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = session.Decide(context.Background(), SessionRequest{
		ToolCall:  shellTestCall(),
		Source:    SourceCodex,
		Workspace: &WorkspaceInfo{CWD: "/override"},
	})
	if err != nil {
		t.Fatalf("Decide: %v", err)
	}
	body := decodeJSONMap(t, rec.at(t, 0).body)
	assertValueEqual(t, body["source"], "codex")
	assertValueEqual(t, body["workspace"], map[string]any{"cwd": "/override"})
}

func TestGuardSessionUsesClientSessionStore(t *testing.T) {
	store := NewMemoryGuardSessionStore()
	server, _ := newRecordingServer(t, signedGuardHandler(t, map[string]any{"cursor": "cur"}))
	client := newTestClient(t, server.URL, WithSessionStore(store))
	session, err := client.Guard.Session(GuardSessionOptions{ConversationID: "conv_client_store"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = session.Decide(context.Background(), SessionRequest{
		ToolCall: shellTestCall(),
		Delta:    []TranscriptEntry{UserMessage("hi", WithEntryID("m1"))},
	})
	if err != nil {
		t.Fatalf("Decide: %v", err)
	}
	record, _ := store.Load("conv_client_store")
	if record == nil {
		t.Fatal("client session store was not used")
	}
	assertValueEqual(t, record.State.DeliveredIDs, []any{"m1"})
}
