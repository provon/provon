package provon

// BuildEvaluationRequest maps the friendly EvaluateToolCallInput onto the
// incremental EvaluationRequest envelope enforced by the server.
//
// It is pure and exported so host adapters and tests can inspect the exact
// wire payload without performing a request. The request carries only the
// new Delta entries for ConversationID; cursor persistence stays with the
// caller.
func BuildEvaluationRequest(input EvaluateToolCallInput) EvaluationRequest {
	kind := input.Kind
	if kind == "" {
		kind = KindNativeTool
	}

	request := EvaluationRequest{
		Stage:                    "tool_call_pre",
		ConversationID:           input.ConversationID,
		Cursor:                   input.Cursor,
		Source:                   input.Source,
		RetainedUserInstructions: input.RetainedUserInstructions,
		IsCompacted:              input.IsCompacted,
		ToolCall: PendingToolCall{
			Kind:          kind,
			Name:          input.Name,
			CallID:        input.CallID,
			Arguments:     input.Arguments,
			CWD:           input.CWD,
			Justification: input.Justification,
		},
	}

	if len(input.Delta) > 0 {
		request.Delta = make([]TranscriptEntry, 0, len(input.Delta))
		for _, message := range input.Delta {
			request.Delta = append(request.Delta, TranscriptEntryFromMessage(message))
		}
	}
	if input.Runtime != nil {
		request.Runtime = &Runtime{
			SandboxMode:    input.Runtime.SandboxMode,
			ApprovalPolicy: input.Runtime.ApprovalPolicy,
			Network:        input.Runtime.Network,
		}
	}
	if input.Agent != nil {
		request.Agent = &Agent{
			Origin:          input.Agent.Origin,
			RootSessionID:   input.Agent.RootSessionID,
			ParentSessionID: input.Agent.ParentSessionID,
			AgentID:         input.Agent.AgentID,
			AgentName:       input.Agent.AgentName,
			DelegationDepth: input.Agent.DelegationDepth,
		}
	}
	if input.Workspace != nil {
		request.Workspace = &Workspace{
			CWD:       input.Workspace.CWD,
			GitBranch: input.Workspace.GitBranch,
			GitHead:   input.Workspace.GitHead,
		}
	}
	if len(input.ProjectInstructions) > 0 {
		request.ProjectInstructions = make([]ProjectInstruction, 0, len(input.ProjectInstructions))
		for _, instruction := range input.ProjectInstructions {
			request.ProjectInstructions = append(request.ProjectInstructions, ProjectInstruction{
				Path: instruction.Path,
				Text: instruction.Text,
			})
		}
	}

	return request
}

// TranscriptEntryFromMessage maps one friendly delta message to its wire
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
