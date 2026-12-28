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
	maxMemoryQueryChars         = 200
)

var (
	memoryKinds    = []string{"user_preference", "project_convention", "architecture_decision", "environment_fact", "workflow"}
	memoryStatuses = []string{"active", "archived"}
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
	query := url.Values{}
	if request.Limit != nil {
		limit, err := validatePositiveInt(*request.Limit, "limit")
		if err != nil {
			return nil, err
		}
		query.Set("limit", strconv.Itoa(limit))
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
		if request.Status != "all" && request.Status != "active" && request.Status != "archived" {
			return nil, invalidRequest("status must be \"active\", \"archived\" or \"all\".")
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

// Create adds a statement to the shared project memory library.
func (m *MemoriesAPI) Create(ctx context.Context, request MemoryCreateRequest, options ...ProjectOptions) (*MemoryRecord, error) {
	callOptions := firstProjectOptions(options)
	kind, err := validateMemoryKind(request.Kind)
	if err != nil {
		return nil, err
	}
	body := map[string]any{"kind": kind, "content": request.Content}
	if request.Title != nil {
		body["title"] = *request.Title
	}
	if len(request.Topics) > 0 {
		body["topics"] = request.Topics
	}
	normalized, err := normalizeJSONObject(body, "memory create")
	if err != nil {
		return nil, err
	}
	response, err := m.transport.requestJSON(ctx, transportInput{
		method:      http.MethodPost,
		path:        memoriesPath(callOptions.ProjectID, ""),
		hasJSONBody: true,
		jsonBody:    normalized,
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
	if request.Kind != "" {
		kind, err := validateMemoryKind(request.Kind)
		if err != nil {
			return nil, err
		}
		patch["kind"] = kind
	}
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
		if request.Status != MemoryStatusActive && request.Status != MemoryStatusArchived {
			return nil, invalidRequest("status must be \"active\" or \"archived\".")
		}
		patch["status"] = string(request.Status)
	}
	if request.Topics != nil {
		patch["topics"] = *request.Topics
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

// Delete deletes one memory record for everyone.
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
	return MemoryRecord{
		ID:          id,
		ProjectID:   projectID,
		Kind:        MemoryKind(kind),
		Status:      MemoryStatus(status),
		Content:     content,
		Title:       title,
		Topics:      topics,
		Fingerprint: fingerprint,
		Citations:   citations,
		CreatedAt:   createdAt,
		UpdatedAt:   updatedAt,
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
