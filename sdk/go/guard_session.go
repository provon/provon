package provon

import (
	"context"
	"fmt"
	"strings"
	"sync"
)

const (
	maxDeliveredIDs           = 1_000
	maxRetainedInstructions   = 8
	maxRetainedInstructionLen = 2_000
)

// GuardSessionState is the durable incremental position for one conversation.
type GuardSessionState struct {
	Cursor           string
	DeliveredIDs     []string
	RootInstructions []string
	NextSequence     int
	Compacted        bool
}

// GuardSessionStore persists GuardSessionState between calls. Store failures on
// save are non-fatal; the bounded window and stable entry ids replay safely.
type GuardSessionStore interface {
	Load(conversationID string) (*GuardSessionState, error)
	Save(conversationID string, state GuardSessionState) error
}

// MemoryGuardSessionStore is the default in-process GuardSessionStore.
type MemoryGuardSessionStore struct {
	mu     sync.RWMutex
	states map[string]GuardSessionState
}

// NewMemoryGuardSessionStore creates an empty in-process session store.
func NewMemoryGuardSessionStore() *MemoryGuardSessionStore {
	return &MemoryGuardSessionStore{states: make(map[string]GuardSessionState)}
}

// Load returns a deep copy of the saved state, or nil when the conversation has
// no saved state.
func (s *MemoryGuardSessionStore) Load(conversationID string) (*GuardSessionState, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	state, ok := s.states[conversationID]
	if !ok {
		return nil, nil
	}
	copied := cloneGuardSessionState(state)
	return &copied, nil
}

// Save stores a deep copy of the state.
func (s *MemoryGuardSessionStore) Save(conversationID string, state GuardSessionState) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.states == nil {
		s.states = make(map[string]GuardSessionState)
	}
	s.states[conversationID] = cloneGuardSessionState(state)
	return nil
}

// GuardSessionOptions configures a GuardSession.
type GuardSessionOptions struct {
	ConversationID      string
	Source              string
	Store               GuardSessionStore
	Runtime             *RuntimePosture
	Agent               *AgentInfo
	Workspace           *WorkspaceInfo
	ProjectInstructions []ProjectInstructionInput
}

// GuardSessionInput is the pending tool call plus any transcript entries and
// posture sent through a GuardSession.
type GuardSessionInput struct {
	Name                string
	Kind                ToolCallKind
	Arguments           any
	CallID              string
	CWD                 string
	Justification       string
	MCP                 *McpTarget
	Network             *NetworkTarget
	Files               []string
	ArgumentsTruncated  bool
	Delta               []TranscriptEntry
	IsCompacted         bool
	Runtime             *RuntimePosture
	Agent               *AgentInfo
	Workspace           *WorkspaceInfo
	ProjectInstructions []ProjectInstructionInput
}

// GuardSession owns the durable cursor, delivered entry ids, retained root
// instructions and compaction flag for one conversation, mirroring the agent
// hook runtime's incremental guard position.
type GuardSession struct {
	client              *Client
	conversationID      string
	source              string
	store               GuardSessionStore
	runtime             *RuntimePosture
	agent               *AgentInfo
	workspace           *WorkspaceInfo
	projectInstructions []ProjectInstructionInput
	mu                  sync.Mutex
}

// NewGuardSession creates a conversation-scoped guard session. It requires a
// non-empty ConversationID and defaults to a MemoryGuardSessionStore.
func NewGuardSession(client *Client, options GuardSessionOptions) (*GuardSession, error) {
	if client == nil {
		return nil, newError(CodeInvalidConfiguration, "Provon guard session requires a client.")
	}
	if strings.TrimSpace(options.ConversationID) == "" {
		return nil, newError(CodeInvalidConfiguration, "Provon guard session requires a non-empty ConversationID.")
	}
	store := options.Store
	if store == nil {
		store = NewMemoryGuardSessionStore()
	}

	session := &GuardSession{
		client:         client,
		conversationID: options.ConversationID,
		source:         options.Source,
		store:          store,
	}
	if options.Runtime != nil {
		copied := *options.Runtime
		session.runtime = &copied
	}
	if options.Agent != nil {
		copied := *options.Agent
		session.agent = &copied
	}
	if options.Workspace != nil {
		copied := *options.Workspace
		session.workspace = &copied
	}
	if len(options.ProjectInstructions) > 0 {
		session.projectInstructions = append([]ProjectInstructionInput(nil), options.ProjectInstructions...)
	}
	return session, nil
}

// EvaluateToolCall sends the not-yet-delivered delta and pending action through
// the session and persists the returned cursor, delivered ids, retained root
// instructions and compaction state.
func (s *GuardSession) EvaluateToolCall(ctx context.Context, input GuardSessionInput, options ...CallOptions) (*EvaluateResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	result, _, err := s.evaluateLocked(ctx, input, firstCallOptions(options))
	return result, err
}

// EnforceToolCall evaluates through the session and classifies the outcome with
// the client fail mode and ask policy, applying the action-hash check.
func (s *GuardSession) EnforceToolCall(ctx context.Context, input GuardSessionInput, options ...CallOptions) EnforcementResult {
	callOptions := firstCallOptions(options)
	s.mu.Lock()
	defer s.mu.Unlock()
	result, toolCall, err := s.evaluateLocked(ctx, input, callOptions)
	if err != nil {
		return ClassifyGuardError(err, s.client.failMode)
	}
	return ClassifyGuardResult(result, toolCall, s.client.failMode, callOptions.OnAsk)
}

func (s *GuardSession) evaluateLocked(ctx context.Context, input GuardSessionInput, options CallOptions) (*EvaluateResult, PendingToolCall, error) {
	state, err := s.loadState()
	if err != nil {
		return nil, PendingToolCall{}, err
	}

	delivered := make(map[string]struct{}, len(state.DeliveredIDs)+len(input.Delta))
	for _, id := range state.DeliveredIDs {
		delivered[id] = struct{}{}
	}
	sequence := state.NextSequence
	delta := make([]TranscriptEntry, 0, len(input.Delta))
	sentIDs := make([]string, 0, len(input.Delta))
	newRootTexts := make([]string, 0)

	for _, raw := range input.Delta {
		entry := raw
		if entry.ID == "" {
			for {
				candidate := fmt.Sprintf("sdk:%d", sequence)
				sequence++
				if _, already := delivered[candidate]; !already {
					entry.ID = candidate
					break
				}
			}
		} else if _, already := delivered[entry.ID]; already {
			continue
		}
		delivered[entry.ID] = struct{}{}
		delta = append(delta, entry)
		sentIDs = append(sentIDs, entry.ID)
		if entry.Kind == "user" && entry.Source == string(UserSourceRootUser) {
			text := boundTail(strings.TrimSpace(entry.Text), maxRetainedInstructionLen)
			if text != "" {
				newRootTexts = append(newRootTexts, text)
			}
		}
	}

	compacted := input.IsCompacted || state.Compacted
	runtime := input.Runtime
	if runtime == nil {
		runtime = s.runtime
	}
	agent := input.Agent
	if agent == nil {
		agent = s.agent
	}
	workspace := input.Workspace
	if workspace == nil {
		workspace = s.workspace
	}
	projectInstructions := input.ProjectInstructions
	if len(projectInstructions) == 0 {
		projectInstructions = s.projectInstructions
	}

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
	request := EvaluationRequest{
		ConversationID:           s.conversationID,
		Cursor:                   state.Cursor,
		Source:                   AgentHookSource(s.source),
		RetainedUserInstructions: retainedRootInstructions(state.RootInstructions),
		IsCompacted:              compacted,
		ToolCall:                 toolCall,
		Runtime:                  buildRuntimeRequest(runtime),
		Agent:                    buildAgentRequest(agent),
		Workspace:                buildWorkspaceRequest(workspace),
		ProjectInstructions:      buildProjectInstructions(projectInstructions),
	}
	if len(delta) > 0 {
		request.Delta = delta
	}

	baseState := state
	result, err := s.client.EvaluateWithOptions(ctx, request, options)
	if err != nil {
		if request.Cursor == "" || !isCursorRejectionError(err) {
			return nil, toolCall, err
		}
		baseState = cloneGuardSessionState(state)
		baseState.Cursor = ""
		s.persistState(baseState)
		request.Cursor = ""
		result, err = s.client.EvaluateWithOptions(ctx, request, options)
		if err != nil {
			return nil, toolCall, err
		}
	}

	nextState := GuardSessionState{
		Cursor:           baseState.Cursor,
		DeliveredIDs:     mergeDeliveredIDs(baseState.DeliveredIDs, sentIDs),
		RootInstructions: mergeRootInstructions(baseState.RootInstructions, newRootTexts),
		NextSequence:     sequence,
		Compacted:        compacted,
	}
	if result.Cursor != nil && *result.Cursor != "" {
		nextState.Cursor = *result.Cursor
	}
	s.persistState(nextState)
	return result, toolCall, nil
}

func (s *GuardSession) loadState() (GuardSessionState, error) {
	loaded, err := s.store.Load(s.conversationID)
	if err != nil {
		return GuardSessionState{}, err
	}
	if loaded == nil {
		return GuardSessionState{}, nil
	}
	return cloneGuardSessionState(*loaded), nil
}

func (s *GuardSession) persistState(state GuardSessionState) {
	// Persistence is an optimization: the bounded window and stable entry ids
	// replay safely, so a store failure must not block the decision.
	_ = s.store.Save(s.conversationID, state)
}

func cloneGuardSessionState(state GuardSessionState) GuardSessionState {
	copied := state
	if state.DeliveredIDs != nil {
		copied.DeliveredIDs = append([]string{}, state.DeliveredIDs...)
	}
	if state.RootInstructions != nil {
		copied.RootInstructions = append([]string{}, state.RootInstructions...)
	}
	return copied
}

func retainedRootInstructions(instructions []string) []string {
	if len(instructions) == 0 {
		return nil
	}
	start := 0
	if len(instructions) > maxRetainedInstructions {
		start = len(instructions) - maxRetainedInstructions
	}
	retained := make([]string, len(instructions)-start)
	copy(retained, instructions[start:])
	return retained
}

func mergeDeliveredIDs(existing, added []string) []string {
	seen := make(map[string]struct{}, len(existing)+len(added))
	merged := make([]string, 0, len(existing)+len(added))
	for _, id := range existing {
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		merged = append(merged, id)
	}
	for _, id := range added {
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		merged = append(merged, id)
	}
	if len(merged) == 0 {
		return nil
	}
	if len(merged) > maxDeliveredIDs {
		merged = merged[len(merged)-maxDeliveredIDs:]
	}
	copied := make([]string, len(merged))
	copy(copied, merged)
	return copied
}

func mergeRootInstructions(existing, added []string) []string {
	combined := make([]string, 0, len(existing)+len(added))
	combined = append(combined, existing...)
	combined = append(combined, added...)
	if len(combined) == 0 {
		return nil
	}
	if len(combined) > maxRetainedInstructions {
		combined = combined[len(combined)-maxRetainedInstructions:]
	}
	merged := make([]string, len(combined))
	for index, instruction := range combined {
		merged[index] = boundTail(instruction, maxRetainedInstructionLen)
	}
	return merged
}

func boundTail(text string, max int) string {
	if max <= 0 {
		return ""
	}
	characters := []rune(text)
	if len(characters) <= max {
		return text
	}
	return string(characters[len(characters)-max:])
}
