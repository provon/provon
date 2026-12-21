package provon

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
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
	layerBaseline               = "baseline"
	layerRecall                 = "recall"
)

// MemoryContextOptions configures a MemoryContext request.
type MemoryContextOptions struct {
	Layer     string
	Query     string
	Limit     *int
	ProjectID string
	Headers   map[string]string
	Timeout   time.Duration
}

// MemoryContext is the bounded project memory block for session-start or
// per-prompt injection. Context is nil when the server returns null, absent, or
// empty context.
type MemoryContext struct {
	Context  *string
	Memories []map[string]any
	Raw      map[string]any
}

// MemoryContext fetches the project's bounded, pre-framed memory context. It
// uses the key-derived GET /v1/memories/context route by default; an explicit
// project id from options.ProjectID or WithProjectID selects the
// project-qualified twin GET /v1/projects/:projectId/memories/context. Layer
// defaults to recall (with a default limit of 8); baseline sends a limit only
// when explicitly provided. Query is trimmed and capped to 200 characters.
func (c *Client) MemoryContext(ctx context.Context, options MemoryContextOptions) (*MemoryContext, error) {
	projectID := strings.TrimSpace(options.ProjectID)
	if projectID == "" {
		projectID = strings.TrimSpace(c.projectID)
	}

	layer := options.Layer
	if layer == "" {
		layer = layerRecall
	}
	if layer != layerBaseline && layer != layerRecall {
		return nil, newError(CodeInvalidRequest, "layer must be \"baseline\" or \"recall\".")
	}

	params := url.Values{}
	params.Set("layer", layer)
	query := strings.TrimSpace(options.Query)
	if query != "" {
		characters := []rune(query)
		if len(characters) > maxMemoryQueryChars {
			query = string(characters[:maxMemoryQueryChars])
		}
		params.Set("q", query)
	}
	if options.Limit != nil {
		params.Set("limit", strconv.Itoa(*options.Limit))
	} else if layer == layerRecall {
		params.Set("limit", strconv.Itoa(defaultRecallLimit))
	}

	contextPath := "/v1/memories/context"
	if projectID != "" {
		contextPath = "/v1/projects/" + url.PathEscape(projectID) + "/memories/context"
	}
	requestURL := c.baseURL + contextPath + "?" + params.Encode()

	timeout := options.Timeout
	if timeout <= 0 {
		timeout = defaultMemoryContextTimeout
	}
	requestContext, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	request, err := http.NewRequestWithContext(requestContext, http.MethodGet, requestURL, nil)
	if err != nil {
		return nil, newError(CodeInvalidRequest, "Provon could not build the memory context request.").
			withCause(err)
	}
	headers := request.Header
	headers.Set("Authorization", "Bearer "+c.apiKey)
	headers.Set("Accept", "application/json")
	headers.Set("User-Agent", userAgent)
	for name, value := range c.headers {
		headers.Set(name, value)
	}
	for name, value := range options.Headers {
		headers.Set(name, value)
	}

	response, err := c.httpClient.Do(request)
	if err != nil {
		if isTimeout(err) {
			return nil, newError(CodeTimeout, "Provon memory context request timed out.").withCause(err)
		}
		return nil, newError(CodeNetworkError, "Unable to reach the Provon guardrail API.").withCause(err)
	}
	defer response.Body.Close()

	body, err := io.ReadAll(response.Body)
	if err != nil {
		return nil, newError(CodeNetworkError, "Unable to read the Provon memory context response.").
			withCause(err)
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, c.apiError(response.StatusCode, body)
	}

	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return nil, newError(CodeInvalidResponse, "Provon returned an invalid or empty memory context response.")
	}
	var raw map[string]any
	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	decoder.UseNumber()
	if err := decoder.Decode(&raw); err != nil || raw == nil {
		return nil, newError(CodeInvalidResponse, "Provon returned an invalid or empty memory context response.").
			withCause(err)
	}

	var contextText *string
	if text, ok := raw["context"].(string); ok && strings.TrimSpace(text) != "" {
		value := text
		contextText = &value
	}
	var memories []map[string]any
	if rawMemories, ok := raw["memories"].([]any); ok {
		memories = make([]map[string]any, 0, len(rawMemories))
		for _, entry := range rawMemories {
			if record, ok := entry.(map[string]any); ok {
				memories = append(memories, record)
			}
		}
	}
	return &MemoryContext{
		Context:  contextText,
		Memories: memories,
		Raw:      raw,
	}, nil
}
