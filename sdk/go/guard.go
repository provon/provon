package provon

import (
	"context"
	"net/http"
	"net/url"
	"sync"
)

// GuardAPI implements the POST /v1/guard route family.
type GuardAPI struct {
	runtime *guardRuntime
}

func newGuardAPI(client *Client, runtime *guardRuntime) *GuardAPI {
	_ = client
	return &GuardAPI{runtime: runtime}
}

// FailureHandling reports the client default used when a guard options value
// is empty.
func (g *GuardAPI) FailureHandling() FailureHandling {
	return g.runtime.failureHandling
}

// Decide sends a guard request and returns the final host verdict. Validation,
// action-hash verification, failure handling and the ask policy happen here.
func (g *GuardAPI) Decide(ctx context.Context, request GuardRequest, options ...GuardOptions) (GuardVerdict, error) {
	return g.runtime.decide(ctx, request, firstGuardOptions(options))
}

// DecideEnvelope sends an already assembled JSON envelope through the same
// validation, hash verification and policy path as Decide.
func (g *GuardAPI) DecideEnvelope(ctx context.Context, envelope map[string]any, options ...GuardOptions) (GuardVerdict, error) {
	return g.runtime.decideEnvelope(ctx, envelope, firstGuardOptions(options))
}

// Session creates a conversation-scoped GuardSession sharing this client's
// default store and per-conversation serialization.
func (g *GuardAPI) Session(options GuardSessionOptions) (*GuardSession, error) {
	return newGuardSession(g.runtime, options)
}

func firstGuardOptions(options []GuardOptions) GuardOptions {
	if len(options) > 0 {
		return options[0]
	}
	return GuardOptions{}
}

type conversationLock struct {
	mu   sync.Mutex
	refs int
}

type guardRuntime struct {
	transport       *transport
	failureHandling FailureHandling
	recordDecision  bool
	sessionStore    GuardSessionStore

	locksMu sync.Mutex
	locks   map[string]*conversationLock
}

func newGuardRuntime(httpTransport *transport, handling FailureHandling, recordDecision bool, store GuardSessionStore) *guardRuntime {
	return &guardRuntime{
		transport:       httpTransport,
		failureHandling: handling,
		recordDecision:  recordDecision,
		sessionStore:    store,
		locks:           make(map[string]*conversationLock),
	}
}

func (r *guardRuntime) decide(ctx context.Context, request GuardRequest, options GuardOptions) (GuardVerdict, error) {
	resolved, err := resolveGuardOptions(options, r.failureHandling)
	if err != nil {
		return GuardVerdict{}, err
	}
	prepared, err := prepareGuardRequest(request)
	if err != nil {
		return handleGuardFailure(err, resolved.onFailure)
	}
	evaluation, _, err := r.evaluateBody(ctx, prepared.body, options)
	if err != nil {
		return handleGuardFailure(err, resolved.onFailure)
	}
	return classifyGuardEvaluation(evaluation, prepared.toolCall, resolved), nil
}

func (r *guardRuntime) decideEnvelope(ctx context.Context, envelope map[string]any, options GuardOptions) (GuardVerdict, error) {
	resolved, err := resolveGuardOptions(options, r.failureHandling)
	if err != nil {
		return GuardVerdict{}, err
	}
	prepared, err := prepareGuardEnvelope(envelope)
	if err != nil {
		return handleGuardFailure(err, resolved.onFailure)
	}
	evaluation, _, err := r.evaluateBody(ctx, prepared.body, options)
	if err != nil {
		return handleGuardFailure(err, resolved.onFailure)
	}
	return classifyGuardEvaluation(evaluation, prepared.toolCall, resolved), nil
}

// evaluateBody sends one normalized guard body and retries once without the
// cursor when the server rejects it. It reports whether the cursor was cleared.
func (r *guardRuntime) evaluateBody(ctx context.Context, body map[string]any, options GuardOptions) (*GuardEvaluation, bool, error) {
	recordDecision := r.recordDecision
	if options.RecordDecision != nil {
		recordDecision = *options.RecordDecision
	}
	input := transportInput{
		method:         http.MethodPost,
		path:           guardPath(options.ProjectID),
		hasJSONBody:    true,
		jsonBody:       body,
		headers:        options.Headers,
		traceID:        options.TraceID,
		parentSpanID:   options.ParentSpanID,
		recordDecision: recordDecision,
	}
	response, err := r.transport.requestJSON(ctx, input)
	if err != nil {
		if cursorValue, hasCursor := body["cursor"]; hasCursor && cursorValue != nil && isCursorRejectionError(err) {
			retried := make(map[string]any, len(body))
			for key, value := range body {
				if key != "cursor" {
					retried[key] = value
				}
			}
			input.jsonBody = retried
			response, err = r.transport.requestJSON(ctx, input)
			if err != nil {
				return nil, false, err
			}
			evaluation, parseErr := parseEvaluation(response)
			if parseErr != nil {
				return nil, false, parseErr
			}
			return evaluation, true, nil
		}
		return nil, false, err
	}
	evaluation, err := parseEvaluation(response)
	if err != nil {
		return nil, false, err
	}
	return evaluation, false, nil
}

func (r *guardRuntime) lockConversation(conversationID string) func() {
	r.locksMu.Lock()
	lock, ok := r.locks[conversationID]
	if !ok {
		lock = &conversationLock{}
		r.locks[conversationID] = lock
	}
	lock.refs++
	r.locksMu.Unlock()

	lock.mu.Lock()
	return func() {
		lock.mu.Unlock()
		r.locksMu.Lock()
		lock.refs--
		if lock.refs == 0 {
			delete(r.locks, conversationID)
		}
		r.locksMu.Unlock()
	}
}

func guardPath(projectID string) string {
	if projectID != "" {
		return "/v1/projects/" + url.PathEscape(projectID) + "/guard"
	}
	return "/v1/guard"
}
