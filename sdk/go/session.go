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

// MemoryGuardSessionStore is the default in-process GuardSessionStore. It
// implements compare-and-set revisions and deep-copies state on load and save.
type MemoryGuardSessionStore struct {
	mu      sync.Mutex
	records map[string]GuardSessionRecord
}

// NewMemoryGuardSessionStore creates an empty in-process session store.
func NewMemoryGuardSessionStore() *MemoryGuardSessionStore {
	return &MemoryGuardSessionStore{records: make(map[string]GuardSessionRecord)}
}

// Load returns a deep copy of the stored record, or nil when the conversation
// has no stored state.
func (s *MemoryGuardSessionStore) Load(conversationID string) (*GuardSessionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	record, ok := s.records[conversationID]
	if !ok {
		return nil, nil
	}
	cloned := cloneSessionRecord(record)
	return &cloned, nil
}

// Save stores a deep copy of the state when expectedRevision matches the
// stored revision (or when expectedRevision is nil and no record exists).
func (s *MemoryGuardSessionStore) Save(conversationID string, state GuardSessionState, expectedRevision *int) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	current, exists := s.records[conversationID]
	if expectedRevision == nil {
		if exists {
			return false, nil
		}
		s.records[conversationID] = GuardSessionRecord{Revision: 1, State: cloneSessionState(state)}
		return true, nil
	}
	if !exists || current.Revision != *expectedRevision {
		return false, nil
	}
	s.records[conversationID] = GuardSessionRecord{
		Revision: *expectedRevision + 1,
		State:    cloneSessionState(state),
	}
	return true, nil
}

type guardSessionDefaults struct {
	source              AgentHookSource
	runtime             *RuntimeInfo
	agent               *AgentInfo
	workspace           *WorkspaceInfo
	projectInstructions []ProjectInstruction
}

// GuardSession owns the durable cursor, delivered entry ids, retained
// root-user instructions and sticky compaction flag for one conversation.
type GuardSession struct {
	runtime        *guardRuntime
	conversationID string
	store          GuardSessionStore
	defaults       guardSessionDefaults
}

func newGuardSession(runtime *guardRuntime, options GuardSessionOptions) (*GuardSession, error) {
	if strings.TrimSpace(options.ConversationID) == "" {
		return nil, newError(CodeInvalidConfiguration, "GuardSession requires a non-empty conversationId.")
	}
	store := options.Store
	if store == nil {
		store = runtime.sessionStore
	}
	return &GuardSession{
		runtime:        runtime,
		conversationID: options.ConversationID,
		store:          store,
		defaults: guardSessionDefaults{
			source:              options.Source,
			runtime:             copyRuntimeInfo(options.Runtime),
			agent:               copyAgentInfo(options.Agent),
			workspace:           copyWorkspaceInfo(options.Workspace),
			projectInstructions: copyProjectInstructions(options.ProjectInstructions),
		},
	}, nil
}

// Decide evaluates a pending tool call within this conversation session and
// persists the returned cursor, delivered ids, retained root instructions and
// compaction state through the session store.
func (s *GuardSession) Decide(ctx context.Context, request SessionRequest, options ...GuardOptions) (GuardVerdict, error) {
	guardOptions := firstGuardOptions(options)
	resolved, err := resolveGuardOptions(guardOptions, s.runtime.failureHandling)
	if err != nil {
		return GuardVerdict{}, err
	}
	unlock := s.runtime.lockConversation(s.conversationID)
	defer unlock()
	return s.decideQueued(ctx, request, guardOptions, resolved)
}

func (s *GuardSession) decideQueued(ctx context.Context, request SessionRequest, options GuardOptions, resolved resolvedGuardOptions) (GuardVerdict, error) {
	record, err := s.loadRecord()
	if err != nil {
		return handleGuardFailure(err, resolved.onFailure)
	}
	state := emptySessionState()
	if record != nil {
		state = cloneSessionState(record.State)
	}
	payload, sentIDs, newRootTexts, nextSequence, err := s.buildTurn(request, state)
	if err != nil {
		return handleGuardFailure(err, resolved.onFailure)
	}
	prepared, err := prepareGuardPayload(payload)
	if err != nil {
		return handleGuardFailure(err, resolved.onFailure)
	}

	evaluation, cursorCleared, err := s.runtime.evaluateBody(ctx, prepared.body, options)
	if err != nil {
		return handleGuardFailure(err, resolved.onFailure)
	}

	nextCursor := cloneStringPointer(state.Cursor)
	if evaluation.Cursor != nil && *evaluation.Cursor != "" {
		nextCursor = cloneStringPointer(evaluation.Cursor)
	} else if cursorCleared {
		nextCursor = nil
	}
	nextState := GuardSessionState{
		SchemaVersion:        1,
		Cursor:               nextCursor,
		DeliveredIDs:         mergeDeliveredIDs(state.DeliveredIDs, sentIDs),
		RetainedInstructions: mergeInstructions(state.RetainedInstructions, newRootTexts),
		NextSequence:         nextSequence,
		Compacted:            payload.isCompacted,
	}
	var expectedRevision *int
	if record != nil {
		revision := record.Revision
		expectedRevision = &revision
	}
	if err := s.saveState(nextState, expectedRevision); err != nil {
		return handleGuardFailure(err, resolved.onFailure)
	}
	return classifyGuardEvaluation(evaluation, prepared.toolCall, resolved), nil
}

// buildTurn builds the guard payload for one session turn and returns the
// sent entry ids, newly collected root texts and next generated-id sequence.
func (s *GuardSession) buildTurn(request SessionRequest, state GuardSessionState) (guardPayload, []string, []string, int, error) {
	delivered := make(map[string]struct{}, len(state.DeliveredIDs)+len(request.Delta))
	for _, id := range state.DeliveredIDs {
		delivered[id] = struct{}{}
	}
	sequence := state.NextSequence
	wireDelta := make([]TranscriptEntry, 0, len(request.Delta))
	sentIDs := make([]string, 0, len(request.Delta))
	newRootTexts := make([]string, 0)

	for _, raw := range request.Delta {
		entry := raw
		if entry.ID == "" {
			for {
				candidate := fmt.Sprintf("sdk:%d", sequence)
				sequence++
				if _, exists := delivered[candidate]; !exists {
					entry.ID = candidate
					break
				}
			}
		} else if _, exists := delivered[entry.ID]; exists {
			continue
		}
		delivered[entry.ID] = struct{}{}
		wireDelta = append(wireDelta, entry)
		sentIDs = append(sentIDs, entry.ID)
		if entry.Kind == "user" && entry.Source == UserSourceRootUser {
			text := boundTail(strings.TrimSpace(entry.Text), maxRetainedInstructionLen)
			if text != "" {
				newRootTexts = append(newRootTexts, text)
			}
		}
	}

	compacted := request.IsCompacted || state.Compacted
	source := request.Source
	if source == "" {
		source = s.defaults.source
	}
	runtimeInfo := request.Runtime
	if runtimeInfo == nil {
		runtimeInfo = s.defaults.runtime
	}
	agent := request.Agent
	if agent == nil {
		agent = s.defaults.agent
	}
	workspace := request.Workspace
	if workspace == nil {
		workspace = s.defaults.workspace
	}
	projectInstructions := request.ProjectInstructions
	if projectInstructions == nil {
		projectInstructions = s.defaults.projectInstructions
	}

	cursor := ""
	if state.Cursor != nil && *state.Cursor != "" {
		cursor = *state.Cursor
	}
	payload := guardPayload{
		conversationID:       s.conversationID,
		toolCall:             request.ToolCall,
		delta:                wireDelta,
		cursor:               cursor,
		source:               source,
		retainedInstructions: normalizeInstructions(state.RetainedInstructions),
		includeRetained:      true,
		isCompacted:          compacted,
		includeIsCompacted:   true,
		runtime:              runtimeInfo,
		agent:                agent,
		workspace:            workspace,
		projectInstructions:  projectInstructions,
	}
	return payload, sentIDs, newRootTexts, sequence, nil
}

func (s *GuardSession) loadRecord() (*GuardSessionRecord, error) {
	loaded, err := s.store.Load(s.conversationID)
	if err != nil {
		return nil, newError(CodeSessionStoreError, "Failed to load guard session state.").withCause(err)
	}
	if loaded == nil {
		return nil, nil
	}
	if loaded.Revision < 0 {
		return nil, newError(CodeSessionStoreError, "Guard session store returned an invalid revision.")
	}
	if loaded.State.SchemaVersion != 1 {
		return nil, newError(CodeSessionStoreError, "Guard session store returned an unsupported state schemaVersion.")
	}
	if loaded.State.NextSequence < 0 {
		return nil, newError(CodeSessionStoreError, "Guard session store returned an invalid nextSequence.")
	}
	cloned := cloneSessionRecord(*loaded)
	return &cloned, nil
}

func (s *GuardSession) saveState(state GuardSessionState, expectedRevision *int) error {
	saved, err := s.store.Save(s.conversationID, cloneSessionState(state), expectedRevision)
	if err != nil {
		return newError(CodeSessionStoreError, "Failed to save guard session state.").withCause(err)
	}
	if !saved {
		return newError(CodeSessionConflict, "Guard session state changed concurrently.")
	}
	return nil
}

func emptySessionState() GuardSessionState {
	return GuardSessionState{
		SchemaVersion:        1,
		DeliveredIDs:         []string{},
		RetainedInstructions: []string{},
	}
}

func cloneStringPointer(value *string) *string {
	if value == nil {
		return nil
	}
	copied := *value
	return &copied
}

func cloneStrings(values []string) []string {
	if values == nil {
		return nil
	}
	copied := make([]string, len(values))
	copy(copied, values)
	return copied
}

func cloneSessionState(state GuardSessionState) GuardSessionState {
	return GuardSessionState{
		SchemaVersion:        state.SchemaVersion,
		Cursor:               cloneStringPointer(state.Cursor),
		DeliveredIDs:         cloneStrings(state.DeliveredIDs),
		RetainedInstructions: cloneStrings(state.RetainedInstructions),
		NextSequence:         state.NextSequence,
		Compacted:            state.Compacted,
	}
}

func cloneSessionRecord(record GuardSessionRecord) GuardSessionRecord {
	return GuardSessionRecord{Revision: record.Revision, State: cloneSessionState(record.State)}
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

func normalizeInstructions(instructions []string) []string {
	normalized := make([]string, 0, len(instructions))
	for _, instruction := range instructions {
		trimmed := strings.TrimSpace(instruction)
		if trimmed == "" {
			continue
		}
		normalized = append(normalized, boundTail(trimmed, maxRetainedInstructionLen))
	}
	if len(normalized) > maxRetainedInstructions {
		normalized = normalized[len(normalized)-maxRetainedInstructions:]
	}
	return normalized
}

func mergeInstructions(existing, added []string) []string {
	combined := make([]string, 0, len(existing)+len(added))
	combined = append(combined, existing...)
	combined = append(combined, added...)
	return normalizeInstructions(combined)
}

func mergeDeliveredIDs(existing, added []string) []string {
	seen := make(map[string]struct{}, len(existing)+len(added))
	merged := make([]string, 0, len(existing)+len(added))
	for _, id := range append(append([]string{}, existing...), added...) {
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		merged = append(merged, id)
	}
	if len(merged) > maxDeliveredIDs {
		merged = merged[len(merged)-maxDeliveredIDs:]
	}
	return merged
}

func copyRuntimeInfo(value *RuntimeInfo) *RuntimeInfo {
	if value == nil {
		return nil
	}
	copied := *value
	return &copied
}

func copyAgentInfo(value *AgentInfo) *AgentInfo {
	if value == nil {
		return nil
	}
	copied := *value
	return &copied
}

func copyWorkspaceInfo(value *WorkspaceInfo) *WorkspaceInfo {
	if value == nil {
		return nil
	}
	copied := *value
	return &copied
}

func copyProjectInstructions(values []ProjectInstruction) []ProjectInstruction {
	if values == nil {
		return nil
	}
	copied := make([]ProjectInstruction, len(values))
	copy(copied, values)
	return copied
}
