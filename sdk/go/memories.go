package provon

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	defaultMemoryContextTimeout = 4 * time.Second
	defaultRecallLimit          = 8
	maxMemoryQueryChars         = 200
)

var (
	memoryKinds    = []string{"user_preference", "project_convention", "architecture_decision", "environment_fact", "workflow"}
	memoryStatuses = []string{"active", "invalid"}
	memoryLayers   = []string{"baseline", "recall"}
)

// MemoriesAPI implements the /v1/memories... route family.
type MemoriesAPI struct {
	transport *transport
}

func newMemoriesAPI(httpTransport *transport) *MemoriesAPI {
	return &MemoriesAPI{transport: httpTransport}
}

// Context fetches the bounded, pre-framed project memory context.
func (m *MemoriesAPI) Context(ctx context.Context, request MemoryContextRequest, options ...ProjectOptions) (*MemoryContext, error) {
	callOptions := firstProjectOptions(options)
	layer := request.Layer
	if layer == "" {
		layer = MemoryLayerRecall
	}
	if layer != MemoryLayerBaseline && layer != MemoryLayerRecall {
		return nil, invalidRequest("layer must be \"baseline\" or \"recall\".")
	}
	query := url.Values{}
	query.Set("layer", string(layer))
	if trimmed := optionalMemoryQuery(request.Query); trimmed != "" {
		query.Set("q", trimmed)
	}
	if request.Limit != nil {
		limit, err := validatePositiveInt(*request.Limit, "limit")
		if err != nil {
			return nil, err
		}
		query.Set("limit", strconv.Itoa(limit))
	} else if layer == MemoryLayerRecall {
		query.Set("limit", strconv.Itoa(defaultRecallLimit))
	}

	response, err := m.transport.requestJSON(ctx, transportInput{
		method:         http.MethodGet,
		path:           memoriesPath(callOptions.ProjectID, "/context"),
		query:          query,
		headers:        callOptions.Headers,
		defaultTimeout: defaultMemoryContextTimeout,
	})
	if err != nil {
		return nil, err
	}
	payload, err := parseRecord(response, "response")
	if err != nil {
		return nil, err
	}
	contextText, err := requireNullableString(payload, "context", "response")
	if err != nil {
		return nil, err
	}
	if contextText != nil && strings.TrimSpace(*contextText) == "" {
		contextText = nil
	}
	memories, err := parseMemoryListBody(payload)
	if err != nil {
		return nil, err
	}
	return &MemoryContext{Context: contextText, Memories: memories}, nil
}

// List lists project memories.
func (m *MemoriesAPI) List(ctx context.Context, request MemoryListRequest, options ...ProjectOptions) (*MemoryList, error) {
	callOptions := firstProjectOptions(options)
	query := url.Values{}
	if request.Kind != "" {
		kind, err := validateMemoryKind(request.Kind)
		if err != nil {
			return nil, err
		}
		query.Set("kind", kind)
	}
	if request.Status != "" {
		if request.Status != "all" && request.Status != "active" && request.Status != "invalid" {
			return nil, invalidRequest("status must be \"active\", \"invalid\" or \"all\".")
		}
		query.Set("status", request.Status)
	}
	if trimmed := optionalMemoryQuery(request.Query); trimmed != "" {
		query.Set("q", trimmed)
	}
	if request.Limit != nil {
		limit, err := validatePositiveInt(*request.Limit, "limit")
		if err != nil {
			return nil, err
		}
		query.Set("limit", strconv.Itoa(limit))
	}
	if request.Offset != nil {
		if *request.Offset < 0 {
			return nil, invalidRequest("offset must be a non-negative integer.")
		}
		query.Set("offset", strconv.Itoa(*request.Offset))
	}
	response, err := m.transport.requestJSON(ctx, transportInput{
		method:  http.MethodGet,
		path:    memoriesPath(callOptions.ProjectID, ""),
		query:   query,
		headers: callOptions.Headers,
	})
	if err != nil {
		return nil, err
	}
	payload, err := parseRecord(response, "response")
	if err != nil {
		return nil, err
	}
	memories, err := parseMemoryListBody(payload)
	if err != nil {
		return nil, err
	}
	return &MemoryList{Memories: memories}, nil
}

// Search searches project memories.
func (m *MemoriesAPI) Search(ctx context.Context, request MemorySearchRequest, options ...ProjectOptions) (*MemoryList, error) {
	callOptions := firstProjectOptions(options)
	query := url.Values{}
	if request.Kind != "" {
		kind, err := validateMemoryKind(request.Kind)
		if err != nil {
			return nil, err
		}
		query.Set("kind", kind)
	}
	if trimmed := optionalMemoryQuery(request.Query); trimmed != "" {
		query.Set("q", trimmed)
	}
	if request.Limit != nil {
		limit, err := validatePositiveInt(*request.Limit, "limit")
		if err != nil {
			return nil, err
		}
		query.Set("limit", strconv.Itoa(limit))
	}
	response, err := m.transport.requestJSON(ctx, transportInput{
		method:  http.MethodGet,
		path:    memoriesPath(callOptions.ProjectID, "/search"),
		query:   query,
		headers: callOptions.Headers,
	})
	if err != nil {
		return nil, err
	}
	payload, err := parseRecord(response, "response")
	if err != nil {
		return nil, err
	}
	memories, err := parseMemoryListBody(payload)
	if err != nil {
		return nil, err
	}
	return &MemoryList{Memories: memories}, nil
}

// Sync upserts memory entries through POST /v1/memories/sync.
func (m *MemoriesAPI) Sync(ctx context.Context, request MemorySyncRequest, options ...ProjectOptions) (*MemorySyncResult, error) {
	callOptions := firstProjectOptions(options)
	if request.Entries == nil {
		return nil, invalidRequest("entries must be an array.")
	}
	body, err := normalizeJSONObject(map[string]any{"entries": request.Entries}, "sync request")
	if err != nil {
		return nil, err
	}
	response, err := m.transport.requestJSON(ctx, transportInput{
		method:      http.MethodPost,
		path:        memoriesPath(callOptions.ProjectID, "/sync"),
		hasJSONBody: true,
		jsonBody:    body,
		headers:     callOptions.Headers,
	})
	if err != nil {
		return nil, err
	}
	payload, err := parseRecord(response, "response")
	if err != nil {
		return nil, err
	}
	syncedItems, err := requireArray(payload, "synced", "response")
	if err != nil {
		return nil, err
	}
	synced := make([]MemorySynced, 0, len(syncedItems))
	for index, item := range syncedItems {
		itemPath := "response.synced[" + strconv.Itoa(index) + "]"
		record, err := parseRecord(item, itemPath)
		if err != nil {
			return nil, err
		}
		id, err := requireString(record, "id", itemPath)
		if err != nil {
			return nil, err
		}
		fingerprint, err := requireString(record, "fingerprint", itemPath)
		if err != nil {
			return nil, err
		}
		synced = append(synced, MemorySynced{ID: id, Fingerprint: fingerprint})
	}
	created, err := requireInt64(payload, "created", "response")
	if err != nil {
		return nil, err
	}
	updated, err := requireInt64(payload, "updated", "response")
	if err != nil {
		return nil, err
	}
	upserted, err := requireInt64(payload, "upserted", "response")
	if err != nil {
		return nil, err
	}
	tombstoned, err := requireStringArray(payload, "tombstonedFingerprints", "response")
	if err != nil {
		return nil, err
	}
	conflicted, err := requireStringArray(payload, "conflictedFingerprints", "response")
	if err != nil {
		return nil, err
	}
	return &MemorySyncResult{
		Created:                int(created),
		Updated:                int(updated),
		Upserted:               int(upserted),
		Synced:                 synced,
		TombstonedFingerprints: tombstoned,
		ConflictedFingerprints: conflicted,
	}, nil
}

// Get fetches one memory record.
func (m *MemoriesAPI) Get(ctx context.Context, memoryID string, options ...ProjectOptions) (*MemoryRecord, error) {
	callOptions := firstProjectOptions(options)
	if memoryID == "" {
		return nil, invalidRequest("memoryId must be a non-empty string.")
	}
	response, err := m.transport.requestJSON(ctx, transportInput{
		method:  http.MethodGet,
		path:    memoriesPath(callOptions.ProjectID, "/"+encodePathSegment(memoryID)),
		headers: callOptions.Headers,
	})
	if err != nil {
		return nil, err
	}
	payload, err := parseRecord(response, "response")
	if err != nil {
		return nil, err
	}
	return parseMemoryRecordField(payload, "memory")
}

// Update patches one memory record.
func (m *MemoriesAPI) Update(ctx context.Context, memoryID string, request MemoryUpdateRequest, options ...ProjectOptions) (*MemoryRecord, error) {
	callOptions := firstProjectOptions(options)
	if memoryID == "" {
		return nil, invalidRequest("memoryId must be a non-empty string.")
	}
	patch := map[string]any{}
	if request.Content != nil {
		patch["content"] = *request.Content
	}
	if request.Title.Set {
		if request.Title.Value == nil {
			patch["title"] = nil
		} else {
			patch["title"] = *request.Title.Value
		}
	}
	if request.Status != "" {
		if request.Status != MemoryStatusActive && request.Status != MemoryStatusInvalid {
			return nil, invalidRequest("status must be \"active\" or \"invalid\".")
		}
		patch["status"] = string(request.Status)
	}
	body, err := normalizeJSONObject(patch, "memory update")
	if err != nil {
		return nil, err
	}
	response, err := m.transport.requestJSON(ctx, transportInput{
		method:      http.MethodPatch,
		path:        memoriesPath(callOptions.ProjectID, "/"+encodePathSegment(memoryID)),
		hasJSONBody: true,
		jsonBody:    body,
		headers:     callOptions.Headers,
	})
	if err != nil {
		return nil, err
	}
	payload, err := parseRecord(response, "response")
	if err != nil {
		return nil, err
	}
	return parseMemoryRecordField(payload, "memory")
}

// Delete deletes one memory record.
func (m *MemoriesAPI) Delete(ctx context.Context, memoryID string, options ...ProjectOptions) (*MemoryDeleteResult, error) {
	callOptions := firstProjectOptions(options)
	if memoryID == "" {
		return nil, invalidRequest("memoryId must be a non-empty string.")
	}
	response, err := m.transport.requestJSON(ctx, transportInput{
		method:  http.MethodDelete,
		path:    memoriesPath(callOptions.ProjectID, "/"+encodePathSegment(memoryID)),
		headers: callOptions.Headers,
	})
	if err != nil {
		return nil, err
	}
	payload, err := parseRecord(response, "response")
	if err != nil {
		return nil, err
	}
	deleted, err := requireBool(payload, "deleted", "response")
	if err != nil {
		return nil, err
	}
	return &MemoryDeleteResult{Deleted: deleted}, nil
}

func firstProjectOptions(options []ProjectOptions) ProjectOptions {
	if len(options) > 0 {
		return options[0]
	}
	return ProjectOptions{}
}

func memoriesPath(projectID, suffix string) string {
	if projectID != "" {
		return "/v1/projects/" + encodePathSegment(projectID) + "/memories" + suffix
	}
	return "/v1/memories" + suffix
}

func optionalMemoryQuery(value string) string {
	trimmed := strings.TrimSpace(value)
	characters := []rune(trimmed)
	if len(characters) > maxMemoryQueryChars {
		characters = characters[:maxMemoryQueryChars]
	}
	return string(characters)
}

func validateMemoryKind(kind MemoryKind) (string, error) {
	text := string(kind)
	for _, candidate := range memoryKinds {
		if text == candidate {
			return text, nil
		}
	}
	return "", invalidRequest("kind must be one of: " + strings.Join(memoryKinds, ", ") + ".")
}

func validatePositiveInt(value int, name string) (int, error) {
	if value <= 0 {
		return 0, invalidRequest(name + " must be a positive integer.")
	}
	return value, nil
}

func parseMemoryRecordField(record map[string]any, key string) (*MemoryRecord, error) {
	value, err := requireField(record, key, "response")
	if err != nil {
		return nil, err
	}
	parsed, err := parseMemoryRecord(value, "response."+key)
	if err != nil {
		return nil, err
	}
	return &parsed, nil
}

func parseMemoryListBody(payload map[string]any) ([]MemoryRecord, error) {
	items, err := requireArray(payload, "memories", "response")
	if err != nil {
		return nil, err
	}
	memories := make([]MemoryRecord, 0, len(items))
	for index, item := range items {
		record, err := parseMemoryRecord(item, "response.memories["+strconv.Itoa(index)+"]")
		if err != nil {
			return nil, err
		}
		memories = append(memories, record)
	}
	return memories, nil
}

func parseMemoryRecord(value any, path string) (MemoryRecord, error) {
	record, err := parseRecord(value, path)
	if err != nil {
		return MemoryRecord{}, err
	}
	id, err := requireString(record, "id", path)
	if err != nil {
		return MemoryRecord{}, err
	}
	projectID, err := requireString(record, "projectId", path)
	if err != nil {
		return MemoryRecord{}, err
	}
	ruleID, err := requireString(record, "ruleId", path)
	if err != nil {
		return MemoryRecord{}, err
	}
	kind, err := requireEnum(record, "kind", path, memoryKinds)
	if err != nil {
		return MemoryRecord{}, err
	}
	status, err := requireEnum(record, "status", path, memoryStatuses)
	if err != nil {
		return MemoryRecord{}, err
	}
	content, err := requireString(record, "content", path)
	if err != nil {
		return MemoryRecord{}, err
	}
	title := ""
	if rawTitle, ok := record["title"]; ok && rawTitle != nil {
		parsed, err := parseStringValue(rawTitle, path+".title")
		if err != nil {
			return MemoryRecord{}, err
		}
		title = parsed
	}
	topics, err := requireStringArray(record, "topics", path)
	if err != nil {
		return MemoryRecord{}, err
	}
	confidence, err := requireNumber(record, "confidence", path)
	if err != nil {
		return MemoryRecord{}, err
	}
	fingerprint, err := requireString(record, "fingerprint", path)
	if err != nil {
		return MemoryRecord{}, err
	}
	citations, err := parseMemoryCitations(record, path)
	if err != nil {
		return MemoryRecord{}, err
	}
	createdAt, err := requireInt64(record, "createdAt", path)
	if err != nil {
		return MemoryRecord{}, err
	}
	updatedAt, err := requireInt64(record, "updatedAt", path)
	if err != nil {
		return MemoryRecord{}, err
	}
	revision, err := requireInt64(record, "revision", path)
	if err != nil {
		return MemoryRecord{}, err
	}
	return MemoryRecord{
		ID:          id,
		ProjectID:   projectID,
		RuleID:      ruleID,
		Kind:        MemoryKind(kind),
		Status:      MemoryStatus(status),
		Content:     content,
		Title:       title,
		Topics:      topics,
		Confidence:  confidence,
		Fingerprint: fingerprint,
		Citations:   citations,
		CreatedAt:   createdAt,
		UpdatedAt:   updatedAt,
		Revision:    revision,
	}, nil
}

func parseMemoryCitations(record map[string]any, path string) ([]MemoryCitation, error) {
	items, err := requireArray(record, "citations", path)
	if err != nil {
		return nil, err
	}
	citations := make([]MemoryCitation, 0, len(items))
	for index, item := range items {
		itemPath := path + ".citations[" + strconv.Itoa(index) + "]"
		citationRecord, err := parseRecord(item, itemPath)
		if err != nil {
			return nil, err
		}
		conversationID, err := requireString(citationRecord, "conversationId", itemPath)
		if err != nil {
			return nil, err
		}
		citation := MemoryCitation{ConversationID: conversationID}
		if value, ok, err := optionalString(citationRecord, "traceId", itemPath); err != nil {
			return nil, err
		} else if ok {
			citation.TraceID = value
		}
		if value, ok, err := optionalString(citationRecord, "spanId", itemPath); err != nil {
			return nil, err
		} else if ok {
			citation.SpanID = value
		}
		if value, ok, err := optionalString(citationRecord, "evidenceRef", itemPath); err != nil {
			return nil, err
		} else if ok {
			citation.EvidenceRef = value
		}
		if value, ok, err := optionalString(citationRecord, "excerpt", itemPath); err != nil {
			return nil, err
		} else if ok {
			citation.Excerpt = value
		}
		citations = append(citations, citation)
	}
	return citations, nil
}
