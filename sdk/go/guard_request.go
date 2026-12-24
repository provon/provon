package provon

import (
	"strings"
)

type toolCallIdentity struct {
	kind      string
	name      string
	arguments any
}

type preparedGuardRequest struct {
	body     map[string]any
	toolCall toolCallIdentity
}

type guardPayload struct {
	conversationID       string
	toolCall             ToolCall
	delta                []TranscriptEntry
	cursor               string
	source               AgentHookSource
	retainedInstructions []string
	includeRetained      bool
	isCompacted          bool
	includeIsCompacted   bool
	runtime              *RuntimeInfo
	agent                *AgentInfo
	workspace            *WorkspaceInfo
	projectInstructions  []ProjectInstruction
}

var validToolCallKinds = map[ToolCallKind]struct{}{
	KindShell:         {},
	KindFileWrite:     {},
	KindNetwork:       {},
	KindMCP:           {},
	KindTerminalInput: {},
	KindPermissions:   {},
	KindNativeTool:    {},
}

func prepareGuardRequest(request GuardRequest) (preparedGuardRequest, error) {
	return prepareGuardPayload(guardPayload{
		conversationID:       request.ConversationID,
		toolCall:             request.ToolCall,
		delta:                request.Delta,
		cursor:               request.Cursor,
		source:               request.Source,
		retainedInstructions: request.RetainedUserInstructions,
		includeRetained:      request.RetainedUserInstructions != nil,
		isCompacted:          request.IsCompacted,
		includeIsCompacted:   request.IsCompacted,
		runtime:              request.Runtime,
		agent:                request.Agent,
		workspace:            request.Workspace,
		projectInstructions:  request.ProjectInstructions,
	})
}

func prepareGuardPayload(payload guardPayload) (preparedGuardRequest, error) {
	if payload.conversationID == "" {
		return preparedGuardRequest{}, invalidRequest("conversationId is required.")
	}
	toolCallBody, err := buildToolCallBody(payload.toolCall)
	if err != nil {
		return preparedGuardRequest{}, err
	}
	body := map[string]any{
		"conversationId": payload.conversationID,
		"toolCall":       toolCallBody,
	}
	if payload.delta != nil {
		entries := make([]any, 0, len(payload.delta))
		for _, entry := range payload.delta {
			entries = append(entries, transcriptEntryToMap(entry))
		}
		body["delta"] = entries
	}
	if payload.cursor != "" {
		body["cursor"] = payload.cursor
	}
	if payload.source != "" {
		body["source"] = string(payload.source)
	}
	if payload.includeRetained {
		retained := payload.retainedInstructions
		if retained == nil {
			retained = []string{}
		}
		body["retainedUserInstructions"] = retained
	}
	if payload.includeIsCompacted {
		body["isCompacted"] = payload.isCompacted
	}
	if payload.runtime != nil {
		body["runtime"] = payload.runtime
	}
	if payload.agent != nil {
		body["agent"] = payload.agent
	}
	if payload.workspace != nil {
		body["workspace"] = payload.workspace
	}
	if payload.projectInstructions != nil {
		body["projectInstructions"] = payload.projectInstructions
	}

	normalized, err := normalizeJSONObject(body, "Guard request")
	if err != nil {
		return preparedGuardRequest{}, err
	}
	normalizedToolCall, err := parseRecord(normalized["toolCall"], "toolCall")
	if err != nil {
		return preparedGuardRequest{}, invalidRequest("toolCall must be an object.")
	}
	identity, err := toolCallIdentityFromRecord(normalizedToolCall)
	if err != nil {
		return preparedGuardRequest{}, err
	}
	return preparedGuardRequest{body: normalized, toolCall: identity}, nil
}

func prepareGuardEnvelope(envelope map[string]any) (preparedGuardRequest, error) {
	if envelope == nil {
		return preparedGuardRequest{}, invalidRequest("Guard envelope must be a JSON object.")
	}
	normalized, err := normalizeJSONObject(envelope, "Guard envelope")
	if err != nil {
		return preparedGuardRequest{}, err
	}
	rawToolCall, ok := normalized["toolCall"]
	if !ok {
		return preparedGuardRequest{}, invalidRequest("envelope.toolCall must be an object.")
	}
	toolCallRecord, ok := rawToolCall.(map[string]any)
	if !ok {
		return preparedGuardRequest{}, invalidRequest("envelope.toolCall must be an object.")
	}
	identity, err := toolCallIdentityFromRecord(toolCallRecord)
	if err != nil {
		return preparedGuardRequest{}, err
	}
	return preparedGuardRequest{body: normalized, toolCall: identity}, nil
}

func toolCallIdentityFromRecord(record map[string]any) (toolCallIdentity, error) {
	rawKind, ok := record["kind"].(string)
	if !ok || rawKind == "" {
		return toolCallIdentity{}, invalidRequest("toolCall.kind is required.")
	}
	rawName, ok := record["name"].(string)
	if !ok || strings.TrimSpace(rawName) == "" {
		return toolCallIdentity{}, invalidRequest("toolCall.name is required.")
	}
	arguments := record["arguments"]
	if arguments == nil {
		arguments = map[string]any{}
	}
	return toolCallIdentity{kind: rawKind, name: strings.TrimSpace(rawName), arguments: arguments}, nil
}

func buildToolCallBody(toolCall ToolCall) (map[string]any, error) {
	if _, ok := validToolCallKinds[toolCall.Kind]; !ok {
		return nil, invalidRequest("toolCall.kind is invalid.")
	}
	name := strings.TrimSpace(toolCall.Name)
	if name == "" {
		return nil, invalidRequest("toolCall.name is required.")
	}
	arguments := any(map[string]any{})
	if toolCall.Arguments != nil {
		normalized, err := normalizeJSONValue(toolCall.Arguments, "toolCall.arguments")
		if err != nil {
			return nil, err
		}
		if normalized != nil {
			arguments = normalized
		}
	}
	body := map[string]any{
		"kind":      string(toolCall.Kind),
		"name":      name,
		"arguments": arguments,
	}
	if toolCall.CallID != "" {
		body["callId"] = toolCall.CallID
	}
	if toolCall.CWD != "" {
		body["cwd"] = toolCall.CWD
	}
	if toolCall.Justification != "" {
		body["justification"] = toolCall.Justification
	}
	if toolCall.ArgumentsTruncated {
		body["argumentsTruncated"] = true
	}

	if toolCall.Kind == KindMCP {
		if toolCall.MCP == nil {
			return nil, invalidRequest("toolCall.mcp is required when kind is mcp.")
		}
		server := strings.TrimSpace(toolCall.MCP.Server)
		if server == "" {
			return nil, invalidRequest("toolCall.mcp.server is required.")
		}
		mcp := map[string]any{"server": server}
		if toolCall.MCP.Tool != "" {
			mcp["tool"] = toolCall.MCP.Tool
		}
		if toolCall.MCP.Connector != "" {
			mcp["connector"] = toolCall.MCP.Connector
		}
		body["mcp"] = mcp
	} else if toolCall.MCP != nil {
		return nil, invalidRequest("toolCall.mcp is only valid when kind is mcp.")
	}

	if toolCall.Kind == KindNetwork {
		if toolCall.Network == nil {
			return nil, invalidRequest("toolCall.network is required when kind is network.")
		}
		host := strings.TrimSpace(toolCall.Network.Host)
		if host == "" {
			return nil, invalidRequest("toolCall.network.host is required.")
		}
		network := map[string]any{"host": host}
		if toolCall.Network.Protocol != "" {
			network["protocol"] = toolCall.Network.Protocol
		}
		if toolCall.Network.TriggerCallID != "" {
			network["triggerCallId"] = toolCall.Network.TriggerCallID
		}
		if toolCall.Network.Port != nil {
			port := *toolCall.Network.Port
			if port < 1 || port > 65535 {
				return nil, invalidRequest("toolCall.network.port must be an integer 1-65535.")
			}
			network["port"] = port
		}
		body["network"] = network
	} else if toolCall.Network != nil {
		return nil, invalidRequest("toolCall.network is only valid when kind is network.")
	}

	if toolCall.Files != nil {
		if toolCall.Kind != KindFileWrite {
			return nil, invalidRequest("toolCall.files is only valid when kind is file_write.")
		}
		files := make([]any, 0, len(toolCall.Files))
		for _, file := range toolCall.Files {
			files = append(files, file)
		}
		body["files"] = files
	}
	return body, nil
}

func transcriptEntryToMap(entry TranscriptEntry) map[string]any {
	record := map[string]any{"kind": entry.Kind}
	if entry.ID != "" {
		record["id"] = entry.ID
	}
	if entry.Source != "" {
		record["source"] = string(entry.Source)
	}
	if entry.Text != "" {
		record["text"] = entry.Text
	}
	if entry.Name != "" {
		record["name"] = entry.Name
	}
	if entry.CallID != "" {
		record["callId"] = entry.CallID
	}
	if entry.Arguments != nil {
		record["arguments"] = entry.Arguments
	}
	if entry.IsError {
		record["isError"] = true
	}
	return record
}
