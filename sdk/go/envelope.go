package provon

// BuildEvaluationRequest maps the friendly EvaluateToolCallInput onto the
// incremental EvaluationRequest envelope enforced by the server.
//
// It is pure and exported so host adapters and tests can inspect the exact
// request payload without performing a request. The request carries only the
// new Delta entries for ConversationID; cursor persistence stays with the
// caller.
func BuildEvaluationRequest(input EvaluateToolCallInput) EvaluationRequest {
	request := EvaluationRequest{
		ConversationID:           input.ConversationID,
		Cursor:                   input.Cursor,
		Source:                   input.Source,
		RetainedUserInstructions: input.RetainedUserInstructions,
		IsCompacted:              input.IsCompacted,
		ToolCall: buildPendingToolCall(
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
		),
		Runtime:             buildRuntimeRequest(input.Runtime),
		Agent:               buildAgentRequest(input.Agent),
		Workspace:           buildWorkspaceRequest(input.Workspace),
		ProjectInstructions: buildProjectInstructions(input.ProjectInstructions),
	}

	if len(input.Delta) > 0 {
		request.Delta = make([]TranscriptEntry, 0, len(input.Delta))
		for _, message := range input.Delta {
			request.Delta = append(request.Delta, TranscriptEntryFromMessage(message))
		}
	}

	return request
}

func buildPendingToolCall(
	kind ToolCallKind,
	name string,
	arguments any,
	callID string,
	cwd string,
	justification string,
	mcp *McpTarget,
	network *NetworkTarget,
	files []string,
	argumentsTruncated bool,
) PendingToolCall {
	if kind == "" {
		kind = KindNativeTool
	}
	toolCall := PendingToolCall{
		Kind:               kind,
		Name:               name,
		CallID:             callID,
		Arguments:          arguments,
		CWD:                cwd,
		Justification:      justification,
		MCP:                copyMcpTarget(mcp),
		Network:            copyNetworkTarget(network),
		Files:              copyStrings(files),
		ArgumentsTruncated: argumentsTruncated,
	}
	return toolCall
}

func copyMcpTarget(target *McpTarget) *McpTarget {
	if target == nil {
		return nil
	}
	copied := *target
	return &copied
}

func copyNetworkTarget(target *NetworkTarget) *NetworkTarget {
	if target == nil {
		return nil
	}
	copied := *target
	if target.Port != nil {
		port := *target.Port
		copied.Port = &port
	}
	return &copied
}

func copyStrings(values []string) []string {
	if len(values) == 0 {
		return nil
	}
	copied := make([]string, len(values))
	copy(copied, values)
	return copied
}

func buildRuntimeRequest(runtime *RuntimePosture) *Runtime {
	if runtime == nil {
		return nil
	}
	return &Runtime{
		SandboxMode:    runtime.SandboxMode,
		ApprovalPolicy: runtime.ApprovalPolicy,
		Network:        runtime.Network,
	}
}

func buildAgentRequest(agent *AgentInfo) *Agent {
	if agent == nil {
		return nil
	}
	return &Agent{
		Origin:          agent.Origin,
		RootSessionID:   agent.RootSessionID,
		ParentSessionID: agent.ParentSessionID,
		AgentID:         agent.AgentID,
		AgentName:       agent.AgentName,
		DelegationDepth: agent.DelegationDepth,
	}
}

func buildWorkspaceRequest(workspace *WorkspaceInfo) *Workspace {
	if workspace == nil {
		return nil
	}
	return &Workspace{
		CWD:       workspace.CWD,
		GitBranch: workspace.GitBranch,
		GitHead:   workspace.GitHead,
	}
}

func buildProjectInstructions(instructions []ProjectInstructionInput) []ProjectInstruction {
	if len(instructions) == 0 {
		return nil
	}
	projectInstructions := make([]ProjectInstruction, 0, len(instructions))
	for _, instruction := range instructions {
		projectInstructions = append(projectInstructions, ProjectInstruction{
			Path: instruction.Path,
			Text: instruction.Text,
		})
	}
	return projectInstructions
}

// TranscriptEntryFromMessage maps one friendly delta message to its request
// entry. User messages are tagged root_user because only direct human input
// is authoritative authorization evidence. Parent-agent or automation
// messages must be sent through the raw EvaluationRequest escape hatch.
// The stable message ID is forwarded when present.
func TranscriptEntryFromMessage(message ConversationMessage) TranscriptEntry {
	entry := TranscriptEntry{ID: message.ID}
	if message.Role == RoleUser {
		entry.Kind = "user"
		entry.Source = string(UserSourceRootUser)
		entry.Text = message.Content
		return entry
	}
	entry.Kind = "assistant"
	entry.Text = message.Content
	return entry
}
