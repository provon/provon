package provon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

// Client is the official Provon guardrail evaluation client.
//
// A Client is safe for concurrent use by multiple goroutines. Create one per
// project API key and reuse it across calls.
type Client struct {
	apiKey         string
	baseURL        string
	timeout        time.Duration
	httpClient     *http.Client
	headers        map[string]string
	failMode       FailMode
	recordDecision bool
	projectID      string
}

// Option configures a Client at construction.
type Option func(*clientConfig)

type clientConfig struct {
	baseURL        string
	timeout        time.Duration
	httpClient     *http.Client
	headers        map[string]string
	failMode       FailMode
	recordDecision bool
	projectID      string
}

// WithBaseURL overrides the default https://api.provon.dev origin. Pass a
// self-hosted or local API origin. A trailing slash is normalized away.
func WithBaseURL(baseURL string) Option {
	return func(config *clientConfig) {
		config.baseURL = baseURL
	}
}

// WithTimeout sets the per-request deadline. Defaults to 8 seconds. A
// non-positive duration disables the SDK-level deadline; the supplied
// context.Context and any custom http.Client timeout still apply.
func WithTimeout(timeout time.Duration) Option {
	return func(config *clientConfig) {
		config.timeout = timeout
	}
}

// WithHTTPClient injects a custom *http.Client, for example to install a
// RoundTripper stub in tests or to configure proxies and transport tuning.
func WithHTTPClient(httpClient *http.Client) Option {
	return func(config *clientConfig) {
		config.httpClient = httpClient
	}
}

// WithHeaders sets static headers merged into every request after the
// Authorization, Content-Type, Accept, and User-Agent defaults. Repeated
// options merge, with later values replacing earlier ones.
func WithHeaders(headers map[string]string) Option {
	return func(config *clientConfig) {
		if len(headers) == 0 {
			return
		}
		if config.headers == nil {
			config.headers = make(map[string]string, len(headers))
		}
		for name, value := range headers {
			config.headers[name] = value
		}
	}
}

// WithFailMode sets the failure policy used by Enforce and EnforceToolCall.
// Defaults to FailModeOpen. Auth and payload-size rejections always deny.
func WithFailMode(failMode FailMode) Option {
	return func(config *clientConfig) {
		config.failMode = failMode
	}
}

// WithRecordDecision controls whether requests ask the server to record a
// decision span for Trace visibility via x-provon-record-decision: 1. Defaults
// to true. An explicit x-provon-record-decision header in static or call
// headers is respected as an override.
func WithRecordDecision(recordDecision bool) Option {
	return func(config *clientConfig) {
		config.recordDecision = recordDecision
	}
}

// WithProjectID sets the default project id used by project-qualified helpers
// such as MemoryContext.
func WithProjectID(projectID string) Option {
	return func(config *clientConfig) {
		config.projectID = projectID
	}
}

// NewClient creates a Client for the given project API key, which needs the
// guard:invoke capability. It returns an *Error with code
// invalid_configuration when apiKey is empty or failMode is invalid.
func NewClient(apiKey string, options ...Option) (*Client, error) {
	if apiKey == "" {
		return nil, newError(CodeInvalidConfiguration, "Provon requires a non-empty apiKey.")
	}

	config := clientConfig{
		baseURL:        DefaultBaseURL,
		timeout:        DefaultTimeout,
		failMode:       FailModeOpen,
		recordDecision: true,
	}
	for _, option := range options {
		option(&config)
	}
	if config.failMode != FailModeOpen && config.failMode != FailModeClosed {
		return nil, newError(CodeInvalidConfiguration, "Provon fail mode must be \"open\" or \"closed\".")
	}

	config.baseURL = strings.TrimRight(config.baseURL, "/")

	httpClient := config.httpClient
	if httpClient == nil {
		httpClient = &http.Client{}
	}

	headers := make(map[string]string, len(config.headers))
	for name, value := range config.headers {
		headers[name] = value
	}

	return &Client{
		apiKey:         apiKey,
		baseURL:        config.baseURL,
		timeout:        config.timeout,
		httpClient:     httpClient,
		headers:        headers,
		failMode:       config.failMode,
		recordDecision: config.recordDecision,
		projectID:      config.projectID,
	}, nil
}

// EvaluateToolCall evaluates the pending tool call described by the friendly
// input and returns the allow/deny/ask decision.
func (c *Client) EvaluateToolCall(ctx context.Context, input EvaluateToolCallInput) (*EvaluateResult, error) {
	return c.EvaluateToolCallWithOptions(ctx, input, CallOptions{})
}

// EvaluateToolCallWithOptions is EvaluateToolCall with per-call trace,
// header, and ask-policy options.
func (c *Client) EvaluateToolCallWithOptions(ctx context.Context, input EvaluateToolCallInput, options CallOptions) (*EvaluateResult, error) {
	return c.EvaluateWithOptions(ctx, BuildEvaluationRequest(input), options)
}

// Evaluate sends a fully assembled evaluation request unchanged to
// POST /v1/guard. Use it as an escape hatch when a host adapter already builds
// the request envelope.
func (c *Client) Evaluate(ctx context.Context, envelope EvaluationRequest) (*EvaluateResult, error) {
	return c.EvaluateWithOptions(ctx, envelope, CallOptions{})
}

// EvaluateWithOptions is Evaluate with per-call trace, header, and ask-policy
// options.
func (c *Client) EvaluateWithOptions(ctx context.Context, envelope EvaluationRequest, options CallOptions) (*EvaluateResult, error) {
	payload, err := json.Marshal(envelope)
	if err != nil {
		return nil, newError(CodeInvalidRequest, "Provon could not serialize the evaluation envelope.").
			withCause(err)
	}

	if c.timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, c.timeout)
		defer cancel()
	}

	requestURL := c.baseURL + "/v1/guard"
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, requestURL, bytes.NewReader(payload))
	if err != nil {
		return nil, newError(CodeInvalidRequest, "Provon could not build the evaluation request.").
			withCause(err)
	}
	c.applyRequestHeaders(request, options)

	response, err := c.httpClient.Do(request)
	if err != nil {
		return nil, c.transportError(err)
	}
	defer response.Body.Close()

	body, err := io.ReadAll(response.Body)
	if err != nil {
		return nil, newError(CodeNetworkError, "Unable to read the Provon guardrail API response.").
			withCause(err)
	}

	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, c.apiError(response.StatusCode, body)
	}

	return decodeResult(body)
}

func (c *Client) applyRequestHeaders(request *http.Request, options CallOptions) {
	headers := request.Header
	headers.Set("Authorization", "Bearer "+c.apiKey)
	headers.Set("Content-Type", "application/json")
	headers.Set("Accept", "application/json")
	headers.Set("User-Agent", userAgent)

	recordDecisionOverridden := false
	for name, value := range c.headers {
		headers.Set(name, value)
		if strings.EqualFold(name, "x-provon-record-decision") {
			recordDecisionOverridden = true
		}
	}
	if options.TraceID != "" {
		headers.Set("x-otel-trace-id", options.TraceID)
	}
	if options.ParentSpanID != "" {
		headers.Set("x-otel-parent-span-id", options.ParentSpanID)
	}
	for name, value := range options.Headers {
		headers.Set(name, value)
		if strings.EqualFold(name, "x-provon-record-decision") {
			recordDecisionOverridden = true
		}
	}
	if c.recordDecision && !recordDecisionOverridden {
		headers.Set("x-provon-record-decision", "1")
	}
}

func (c *Client) transportError(err error) *Error {
	if isTimeout(err) {
		return newError(CodeTimeout, fmt.Sprintf("Provon guardrail evaluation timed out after %s.", c.timeout)).
			withCause(err)
	}
	return newError(CodeNetworkError, "Unable to reach the Provon guardrail API.").withCause(err)
}

func isTimeout(err error) bool {
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return true
	}
	return errors.Is(err, context.DeadlineExceeded)
}

func (c *Client) apiError(status int, body []byte) *Error {
	code, message, field := parseErrorBody(body)
	if message == "" {
		message = fmt.Sprintf("Provon guardrail evaluation failed with HTTP %d.", status)
	}
	if code == "" {
		code = fmt.Sprintf("HTTP_%d", status)
	}
	return &Error{
		Code:    code,
		Message: message,
		Status:  status,
		Field:   field,
	}
}

func decodeResult(body []byte) (*EvaluateResult, error) {
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return nil, newError(CodeInvalidResponse, "Provon returned an invalid or empty evaluation response.")
	}

	var raw map[string]any
	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	decoder.UseNumber()
	if err := decoder.Decode(&raw); err != nil || raw == nil {
		return nil, newError(CodeInvalidResponse, "Provon returned an invalid or empty evaluation response.").
			withCause(err)
	}

	var result EvaluateResult
	if err := json.Unmarshal(trimmed, &result); err != nil {
		return nil, newError(CodeInvalidResponse, "Provon returned an evaluation response with an unexpected shape.").
			withCause(err)
	}
	result.Raw = raw
	return &result, nil
}
