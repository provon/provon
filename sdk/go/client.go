package provon

import (
	"net/http"
	"strings"
	"time"
)

type clientConfig struct {
	baseURL         string
	timeout         time.Duration
	httpClient      *http.Client
	headers         map[string]string
	failureHandling FailureHandling
	recordDecision  bool
	sessionStore    GuardSessionStore
}

// Option configures a Client at construction.
type Option func(*clientConfig)

// WithBaseURL overrides the default https://api.provon.dev origin. Pass a
// self-hosted or local API origin. A trailing slash is normalized away.
func WithBaseURL(baseURL string) Option {
	return func(config *clientConfig) {
		config.baseURL = baseURL
	}
}

// WithTimeout sets the default per-request deadline. Defaults to 8 seconds. A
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

// WithFailureHandling sets how guard decisions handle request-level failures
// (transport, API, malformed response, session store). Defaults to
// FailureThrow. FailureOpen / FailureClosed return a verdict instead.
func WithFailureHandling(handling FailureHandling) Option {
	return func(config *clientConfig) {
		config.failureHandling = handling
	}
}

// WithRecordDecision controls whether guard requests ask the server to record
// a decision span for Trace visibility via x-provon-record-decision: 1.
// Defaults to true. An explicit x-provon-record-decision header in static or
// call headers is respected as an override.
func WithRecordDecision(recordDecision bool) Option {
	return func(config *clientConfig) {
		config.recordDecision = recordDecision
	}
}

// WithSessionStore sets the default GuardSessionStore shared by sessions
// created from this client when they do not pass their own Store.
func WithSessionStore(store GuardSessionStore) Option {
	return func(config *clientConfig) {
		config.sessionStore = store
	}
}

// NewClient creates a Client for the given project API key. It returns an
// *Error with code invalid_configuration when apiKey is empty or the
// configuration is invalid.
//
// The client is the official Go client for the Provon public HTTP API. Methods
// are grouped by HTTP route family on Guard, Memories and Traces; each takes
// per-call options to target /v1/projects/:projectId/... routes where the API
// provides one.
func NewClient(apiKey string, options ...Option) (*Client, error) {
	if apiKey == "" {
		return nil, newError(CodeInvalidConfiguration, "Provon requires a non-empty apiKey.")
	}

	config := clientConfig{
		baseURL:         DefaultBaseURL,
		timeout:         DefaultTimeout,
		failureHandling: FailureThrow,
		recordDecision:  true,
	}
	for _, option := range options {
		option(&config)
	}
	if strings.TrimSpace(config.baseURL) == "" {
		return nil, newError(CodeInvalidConfiguration, "baseUrl must be a non-empty string.")
	}
	if config.failureHandling != FailureThrow && config.failureHandling != FailureOpen && config.failureHandling != FailureClosed {
		return nil, newError(CodeInvalidConfiguration, "failureHandling must be \"throw\", \"open\" or \"closed\".")
	}
	if config.sessionStore == nil {
		config.sessionStore = NewMemoryGuardSessionStore()
	}
	if config.httpClient == nil {
		config.httpClient = &http.Client{}
	}

	baseURL := strings.TrimRight(config.baseURL, "/")
	if baseURL == "" {
		return nil, newError(CodeInvalidConfiguration, "baseUrl must be a non-empty string.")
	}
	headers := make(map[string]string, len(config.headers))
	for name, value := range config.headers {
		headers[name] = value
	}

	httpTransport := &transport{
		apiKey:     apiKey,
		baseURL:    baseURL,
		timeout:    config.timeout,
		httpClient: config.httpClient,
		headers:    headers,
	}
	runtime := newGuardRuntime(httpTransport, config.failureHandling, config.recordDecision, config.sessionStore)

	client := &Client{
		failureHandling: config.failureHandling,
		recordDecision:  config.recordDecision,
		sessionStore:    config.sessionStore,
	}
	client.Guard = newGuardAPI(client, runtime)
	client.Memories = newMemoriesAPI(httpTransport)
	client.Traces = newTracesAPI(httpTransport)
	return client, nil
}

// Client is the official Provon client. A Client is safe for concurrent use
// by multiple goroutines. Create one per project API key and reuse it.
type Client struct {
	// Guard exposes POST /v1/guard decisions and GuardSession.
	Guard *GuardAPI
	// Memories exposes /v1/memories... routes.
	Memories *MemoriesAPI
	// Traces exposes /v1/traces... routes.
	Traces *TracesAPI

	failureHandling FailureHandling
	recordDecision  bool
	sessionStore    GuardSessionStore
}
