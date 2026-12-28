package provon

import (
	"context"
	"net/http"
	"testing"
)

func memoryRecordFixture(overrides map[string]any) map[string]any {
	record := map[string]any{
		"id":          "mmem_1",
		"projectId":   "proj_1",
		"kind":        "workflow",
		"status":      "active",
		"content":     "Run the release steps in order.",
		"title":       "Release",
		"topics":      []any{"release"},
		"fingerprint": "fp_1",
		"citations": []any{
			map[string]any{"conversationId": "conv_1"},
		},
		"createdAt": 1700000000000,
		"updatedAt": 1700000000001,
	}
	for key, value := range overrides {
		if value == nil {
			delete(record, key)
		} else {
			record[key] = value
		}
	}
	return record
}

func TestMemoriesContextSendsLimitAndParsesRecords(t *testing.T) {
	server, rec := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{
		"context":  "framed context",
		"memories": []any{memoryRecordFixture(nil)},
	}))
	client := newTestClient(t, server.URL)
	ctx := context.Background()

	contextResult, err := client.Memories.Context(ctx, MemoryContextRequest{Limit: intPtr(20)})
	if err != nil {
		t.Fatalf("Context: %v", err)
	}
	sent := rec.at(t, 0)
	if sent.method != http.MethodGet || sent.path != "/v1/memories/context" {
		t.Fatalf("request = %s %s", sent.method, sent.path)
	}
	query := queryValues(t, sent.rawQuery)
	if query["limit"] != "20" {
		t.Fatalf("query = %#v", query)
	}
	if _, ok := query["layer"]; ok {
		t.Fatalf("unexpected layer param: %#v", query)
	}
	if contextResult.Context == nil || *contextResult.Context != "framed context" {
		t.Fatalf("context = %+v", contextResult.Context)
	}
	if len(contextResult.Memories) != 1 {
		t.Fatalf("memories = %d, want 1", len(contextResult.Memories))
	}
	record := contextResult.Memories[0]
	if record.ID != "mmem_1" || record.Kind != MemoryKindWorkflow || record.Title != "Release" {
		t.Fatalf("record = %+v", record)
	}

	if _, err := client.Memories.Context(ctx, MemoryContextRequest{}, ProjectOptions{ProjectID: "proj 1"}); err != nil {
		t.Fatalf("Context project: %v", err)
	}
	projectRequest := rec.at(t, 1)
	if projectRequest.path != "/v1/projects/proj%201/memories/context" {
		t.Fatalf("project path = %q", projectRequest.path)
	}
	if _, ok := queryValues(t, projectRequest.rawQuery)["limit"]; ok {
		t.Fatalf("project context unexpectedly has limit")
	}
}

func TestMemoriesContextEmptyResultErrorsAndValidation(t *testing.T) {
	emptyServer, _ := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{
		"context":  nil,
		"memories": []any{},
	}))
	empty := newTestClient(t, emptyServer.URL)
	result, err := empty.Memories.Context(context.Background(), MemoryContextRequest{})
	if err != nil {
		t.Fatalf("Context: %v", err)
	}
	if result.Context != nil || len(result.Memories) != 0 {
		t.Fatalf("result = %+v", result)
	}

	failingServer, _ := newRecordingServer(t, jsonHandler(http.StatusForbidden, map[string]any{
		"error": map[string]any{"code": "FORBIDDEN", "message": "missing memory:read"},
	}))
	failing := newTestClient(t, failingServer.URL)
	_, err = failing.Memories.Context(context.Background(), MemoryContextRequest{})
	provonErr := assertErrorCode(t, err, "FORBIDDEN")
	if provonErr.Status != http.StatusForbidden || provonErr.Message != "missing memory:read" {
		t.Fatalf("error = %+v", provonErr)
	}

	invalidServer, rec := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{"context": nil, "memories": []any{}}))
	invalid := newTestClient(t, invalidServer.URL)
	_, err = invalid.Memories.Context(context.Background(), MemoryContextRequest{Limit: intPtr(0)})
	assertErrorCode(t, err, CodeInvalidRequest)
	if rec.len() != 0 {
		t.Fatalf("requests = %d, want 0", rec.len())
	}
}

func TestMemoriesListMapsQueryParams(t *testing.T) {
	server, rec := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{
		"memories": []any{memoryRecordFixture(map[string]any{"title": nil})},
	}))
	client := newTestClient(t, server.URL)
	ctx := context.Background()

	list, err := client.Memories.List(ctx, MemoryListRequest{
		Kind:   MemoryKindWorkflow,
		Status: "active",
		Query:  "  release  ",
		Limit:  intPtr(5),
		Offset: intPtr(10),
	})
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	listRequest := rec.at(t, 0)
	if listRequest.path != "/v1/memories" {
		t.Fatalf("path = %q", listRequest.path)
	}
	listQuery := queryValues(t, listRequest.rawQuery)
	if listQuery["kind"] != "workflow" || listQuery["status"] != "active" || listQuery["q"] != "release" || listQuery["limit"] != "5" || listQuery["offset"] != "10" {
		t.Fatalf("list query = %#v", listQuery)
	}
	if list.Memories[0].Title != "" {
		t.Fatalf("title = %q, want empty", list.Memories[0].Title)
	}

	_, err = client.Memories.List(ctx, MemoryListRequest{Status: "gone"})
	assertErrorCode(t, err, CodeInvalidRequest)
}

func TestMemoriesCreateGetUpdateDeleteRoutes(t *testing.T) {
	server, recorder := newRecordingServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"memory": memoryRecordFixture(nil)})
	})
	client := newTestClient(t, server.URL)
	ctx := context.Background()

	title := "Release"
	created, err := client.Memories.Create(ctx, MemoryCreateRequest{
		Kind:    MemoryKindWorkflow,
		Content: "Run the release steps in order.",
		Title:   &title,
		Topics:  []string{"release"},
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if created.ID != "mmem_1" {
		t.Fatalf("created = %+v", created)
	}
	createRequest := recorder.at(t, 0)
	if createRequest.method != http.MethodPost || createRequest.path != "/v1/memories" {
		t.Fatalf("create request = %s %s", createRequest.method, createRequest.path)
	}
	assertJSONEqual(t, createRequest.body, map[string]any{
		"kind":    "workflow",
		"content": "Run the release steps in order.",
		"title":   "Release",
		"topics":  []any{"release"},
	})

	fetched, err := client.Memories.Get(ctx, "mmem_1", ProjectOptions{ProjectID: "proj_1"})
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if fetched.ID != "mmem_1" {
		t.Fatalf("fetched = %+v", fetched)
	}
	getRequest := recorder.at(t, 1)
	if getRequest.method != http.MethodGet || getRequest.path != "/v1/projects/proj_1/memories/mmem_1" {
		t.Fatalf("get request = %s %s", getRequest.method, getRequest.path)
	}

	updated, err := client.Memories.Update(ctx, "mmem_1", MemoryUpdateRequest{
		Content: stringPtr("Use pnpm release after CI is green."),
		Title:   NullString(),
		Status:  MemoryStatusArchived,
	})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.ID != "mmem_1" {
		t.Fatalf("updated = %+v", updated)
	}
	updateRequest := recorder.at(t, 2)
	if updateRequest.method != http.MethodPatch || updateRequest.path != "/v1/memories/mmem_1" {
		t.Fatalf("update request = %s %s", updateRequest.method, updateRequest.path)
	}
	assertJSONEqual(t, updateRequest.body, map[string]any{
		"content": "Use pnpm release after CI is green.",
		"title":   nil,
		"status":  "archived",
	})

	deleted, err := client.Memories.Delete(ctx, "mmem_1")
	if err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if !deleted.Deleted {
		t.Fatalf("deleted = %+v", deleted)
	}
	deleteRequest := recorder.at(t, 3)
	if deleteRequest.method != http.MethodDelete || deleteRequest.path != "/v1/memories/mmem_1" {
		t.Fatalf("delete request = %s %s", deleteRequest.method, deleteRequest.path)
	}

	_, err = client.Memories.Create(ctx, MemoryCreateRequest{Kind: MemoryKind("nope"), Content: "valid statement"})
	assertErrorCode(t, err, CodeInvalidRequest)
}

func TestMemoriesStrictResponseValidation(t *testing.T) {
	missingListServer, _ := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{"context": "x"}))
	missingList := newTestClient(t, missingListServer.URL)
	_, err := missingList.Memories.Context(context.Background(), MemoryContextRequest{})
	assertErrorCode(t, err, CodeInvalidResponse)

	badRecordServer, _ := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{
		"memories": []any{memoryRecordFixture(map[string]any{"status": "invalid"})},
	}))
	badRecord := newTestClient(t, badRecordServer.URL)
	_, err = badRecord.Memories.List(context.Background(), MemoryListRequest{})
	assertErrorCode(t, err, CodeInvalidResponse)

	badGetServer, _ := newRecordingServer(t, jsonHandler(http.StatusOK, map[string]any{
		"memory": map[string]any{"id": "mmem_1"},
	}))
	badGet := newTestClient(t, badGetServer.URL)
	_, err = badGet.Memories.Get(context.Background(), "mmem_1")
	assertErrorCode(t, err, CodeInvalidResponse)
}
