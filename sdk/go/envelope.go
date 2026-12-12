package provon

// BuildEvaluationRequest maps the friendly camelCase-free EvaluateToolCallInput
// onto the snake_case EvaluationRequest envelope enforced by the server.
//
// It is pure and exported so host adapters and tests can inspect the exact wire
// payload without performing a request.
func BuildEvaluationRequest(input EvaluateToolCallInput) EvaluationRequest {
	kind := input.Kind
	if kind == "" {
		kind = KindNativeTool
	}

	request := EvaluationRequest{
		Stage: "pre_tool_use",
		PendingToolCall: PendingToolCall{
			Kind:          kind,
			Name:          input.Name,
			CallID:        input.CallID,
			Arguments:     input.Arguments,
			CWD:           input.CWD,
			Justification: input.Justification,
		},
		Source:    input.Source,
		SessionID: input.SessionID,
	}

	if conversation := buildConversation(input); conversation != nil {
		request.Conversation = conversation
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

func buildConversation(input EvaluateToolCallInput) *Conversation {
	if input.Transcript == nil && input.RetainedUserInstructions == nil && !input.IsCompacted {
		return nil
	}

	conversation := &Conversation{
		RetainedUserInstructions: input.RetainedUserInstructions,
		IsCompacted:              input.IsCompacted,
	}
	if len(input.Transcript) > 0 {
		conversation.Transcript = make([]TranscriptEntry, 0, len(input.Transcript))
		for _, message := range input.Transcript {
			conversation.Transcript = append(conversation.Transcript, TranscriptEntryFromMessage(message))
		}
	}
	return conversation
}

// TranscriptEntryFromMessage maps one friendly message to its wire transcript
// entry. User messages are tagged root_user because only direct human input is
// authoritative authorization evidence. Parent-agent or automation messages
// must be sent through the raw EvaluationRequest escape hatch.
func TranscriptEntryFromMessage(message ConversationMessage) TranscriptEntry {
	if message.Role == RoleUser {
		return TranscriptEntry{Kind: "user", Source: string(UserSourceRootUser), Text: message.Content}
	}
	return TranscriptEntry{Kind: "assistant", Text: message.Content}
}
