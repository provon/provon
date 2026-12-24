package provon

const (
	codeInvalidGuardRequest    = "INVALID_GUARD_REQUEST"
	codeActionHashMismatch     = "action_hash_mismatch"
	codeActionHashUnverifiable = "action_hash_unverifiable"

	reasonHashMismatch     = "Provon guard returned a decision for a different action."
	reasonHashUnverifiable = "Provon guard could not verify the reviewed action."
	reasonNotEvaluated     = "Guardrail evaluation did not run."
	reasonAskDenied        = "Confirmation required before running this tool call."
	reasonTooLarge         = "Tool call is too large for guardrail evaluation."
)

type resolvedGuardOptions struct {
	onAsk     AskPolicy
	onFailure FailureHandling
}

func resolveGuardOptions(options GuardOptions, defaultHandling FailureHandling) (resolvedGuardOptions, error) {
	onAsk := options.OnAsk
	if onAsk == "" {
		onAsk = AskPolicyDeny
	}
	if onAsk != AskPolicyDeny && onAsk != AskPolicyReturn {
		return resolvedGuardOptions{}, invalidRequest("OnAsk must be \"deny\" or \"return\".")
	}
	onFailure := options.OnFailure
	if onFailure == "" {
		onFailure = defaultHandling
	}
	if onFailure != FailureThrow && onFailure != FailureOpen && onFailure != FailureClosed {
		return resolvedGuardOptions{}, invalidRequest("OnFailure must be \"throw\", \"open\" or \"closed\".")
	}
	return resolvedGuardOptions{onAsk: onAsk, onFailure: onFailure}, nil
}

// classifyGuardEvaluation maps a hash-verified guard evaluation into the final
// host verdict.
func classifyGuardEvaluation(evaluation *GuardEvaluation, toolCall toolCallIdentity, policy resolvedGuardOptions) GuardVerdict {
	expected, err := computeActionHash(toolCall.kind, toolCall.name, toolCall.arguments)
	if err != nil {
		return deniedForHash(codeActionHashUnverifiable, reasonHashUnverifiable)
	}
	if evaluation.ActionHash == "" || evaluation.ActionHash != expected {
		return deniedForHash(codeActionHashMismatch, reasonHashMismatch)
	}

	decision := evaluation.Decision
	reason := evaluation.Reason
	failed := false

	switch evaluation.Status {
	case StatusNotEvaluated:
		failed = true
		if policy.onFailure == FailureClosed {
			decision = DecisionDeny
			if reason == "" {
				reason = reasonNotEvaluated
			}
		}
	case StatusFailed, StatusTimedOut, StatusAborted:
		failed = true
		if reason == "" && evaluation.Failure != nil {
			reason = evaluation.Failure.Message
		}
	}

	if decision == DecisionAsk && policy.onAsk != AskPolicyReturn {
		decision = DecisionDeny
		if reason == "" {
			reason = reasonAskDenied
		}
	}

	return GuardVerdict{
		Decision:   decision,
		Allowed:    decision == DecisionAllow,
		Failed:     failed,
		Reason:     reason,
		Evaluation: evaluation,
	}
}

func deniedForHash(code, reason string) GuardVerdict {
	return GuardVerdict{
		Decision: DecisionDeny,
		Allowed:  false,
		Failed:   true,
		Reason:   reason,
		Error:    &Error{Code: code, Message: reason},
	}
}

// classifyGuardError maps a handled request failure through the open/closed
// policy. 401/403/413 always deny.
func classifyGuardError(provonErr *Error, handling FailureHandling) GuardVerdict {
	deniedWithError := func(reason string) GuardVerdict {
		return GuardVerdict{
			Decision: DecisionDeny,
			Allowed:  false,
			Failed:   true,
			Reason:   reason,
			Error:    provonErr,
		}
	}

	switch provonErr.Status {
	case 401, 403:
		return deniedWithError(provonErr.Message)
	case 413:
		reason := provonErr.Message
		if reason == "" || reason == "Provon request failed with HTTP 413." {
			reason = reasonTooLarge
		}
		return deniedWithError(reason)
	}

	if handling == FailureClosed {
		return deniedWithError(provonErr.Message)
	}
	return GuardVerdict{
		Decision: DecisionAllow,
		Allowed:  true,
		Failed:   true,
		Reason:   "",
		Error:    provonErr,
	}
}

// handleGuardFailure applies onFailure. Caller errors and throw always return
// a Go error.
func handleGuardFailure(err error, handling FailureHandling) (GuardVerdict, error) {
	var provonErr *Error
	if existing, ok := AsError(err); ok {
		provonErr = existing
	} else {
		message := "Unknown error."
		if err != nil {
			message = err.Error()
		}
		provonErr = newError(CodeNetworkError, message).withCause(err)
	}
	if isCallerError(provonErr) {
		return GuardVerdict{}, provonErr
	}
	if handling == FailureThrow {
		return GuardVerdict{}, provonErr
	}
	return classifyGuardError(provonErr, handling), nil
}

func isCursorRejectionError(err error) bool {
	provonErr, ok := AsError(err)
	return ok && provonErr.Status == 400 && provonErr.Code == codeInvalidGuardRequest && provonErr.Field == "cursor"
}
