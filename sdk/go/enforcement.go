package provon

import (
	"context"
	"fmt"
	"strconv"
)

const (
	codeInvalidGuardRequest = "INVALID_GUARD_REQUEST"

	reasonHashMismatch     = "Provon guard returned a decision for a different action."
	reasonHashUnverifiable = "Provon guard could not verify the reviewed action."
	reasonNotEvaluated     = "Guardrail evaluation did not run."
	reasonAskDenied        = "Confirmation required before running this tool call."
	reasonTooLarge         = "Tool call is too large for guardrail evaluation."
)

// EnforcementResult is the safe host action derived from one guard evaluation
// or failure. Decision is the final action after fail mode, status handling and
// ask policy are applied.
type EnforcementResult struct {
	Decision Decision
	Reason   string
	Failed   bool
	Status   string
	Result   *EvaluateResult
	Error    *Error
}

// Allowed reports whether the final decision is allow.
func (r EnforcementResult) Allowed() bool { return r.Decision == DecisionAllow }

// Enforce evaluates the envelope and classifies the outcome into a safe
// decision. Never returns an error: API, transport, timeout and decode failures
// are mapped through the client fail mode, while auth and oversized-payload
// rejections always deny. A rejected cursor is cleared and retried once.
func (c *Client) Enforce(ctx context.Context, envelope EvaluationRequest, options ...CallOptions) EnforcementResult {
	callOptions := firstCallOptions(options)
	result, err := c.evaluateForEnforcement(ctx, envelope, callOptions)
	if err != nil {
		return ClassifyGuardError(err, c.failMode)
	}
	return ClassifyGuardResult(result, envelope.ToolCall, c.failMode, callOptions.OnAsk)
}

// EnforceToolCall is the friendly-input equivalent of Enforce.
func (c *Client) EnforceToolCall(ctx context.Context, input EvaluateToolCallInput, options ...CallOptions) EnforcementResult {
	return c.Enforce(ctx, BuildEvaluationRequest(input), options...)
}

func (c *Client) evaluateForEnforcement(ctx context.Context, envelope EvaluationRequest, options CallOptions) (*EvaluateResult, error) {
	result, err := c.EvaluateWithOptions(ctx, envelope, options)
	if err == nil {
		return result, nil
	}
	if envelope.Cursor != "" && isCursorRejectionError(err) {
		retried := envelope
		retried.Cursor = ""
		return c.EvaluateWithOptions(ctx, retried, options)
	}
	return nil, err
}

// ClassifyGuardResult maps a successful HTTP evaluation onto an enforceable
// decision: it verifies the echoed action hash, applies not_evaluated and
// failure statuses, and downgrades ask unless onAsk is AskPolicyReturn.
func ClassifyGuardResult(result *EvaluateResult, toolCall PendingToolCall, failMode FailMode, onAsk AskPolicy) EnforcementResult {
	if result == nil {
		return ClassifyGuardError(newError(CodeInvalidResponse, "Provon returned an invalid or empty evaluation response."), failMode)
	}

	expected, err := ActionHash(toolCall.Kind, toolCall.Name, toolCall.Arguments)
	if err != nil {
		return deniedResult(reasonHashUnverifiable, true, result, nil)
	}
	if result.ActionHash == "" || result.ActionHash != expected {
		return deniedResult(reasonHashMismatch, true, result, nil)
	}

	decision := result.Decision
	reason := result.Reason
	failed := false

	switch result.Status {
	case StatusNotEvaluated:
		failed = true
		if failMode == FailModeClosed {
			decision = DecisionDeny
			if reason == "" {
				reason = reasonNotEvaluated
			}
		}
	case StatusFailed, StatusTimedOut, StatusAborted:
		failed = true
		if reason == "" && result.Failure != nil {
			reason = result.Failure.Message
		}
	}

	if decision == DecisionAsk && onAsk != AskPolicyReturn {
		decision = DecisionDeny
		if reason == "" {
			reason = reasonAskDenied
		}
	}

	return EnforcementResult{
		Decision: decision,
		Reason:   reason,
		Failed:   failed,
		Status:   string(result.Status),
		Result:   result,
	}
}

// ClassifyGuardError maps an error returned by Evaluate into an enforceable
// decision using the fail mode. Auth rejections (401/403) and oversized
// requests (413) always deny regardless of fail mode.
func ClassifyGuardError(err error, failMode FailMode) EnforcementResult {
	if err == nil {
		err = newError(CodeInvalidResponse, "Provon returned an invalid or empty evaluation response.")
	}
	provonErr, ok := AsError(err)
	if !ok {
		provonErr = newError(CodeNetworkError, err.Error()).withCause(err)
	}

	switch provonErr.Status {
	case 401, 403:
		return EnforcementResult{
			Decision: DecisionDeny,
			Reason:   provonErr.Message,
			Failed:   true,
			Status:   strconv.Itoa(provonErr.Status),
			Error:    provonErr,
		}
	case 413:
		reason := provonErr.Message
		if reason == "" || reason == fmt.Sprintf("Provon guardrail evaluation failed with HTTP %d.", provonErr.Status) {
			reason = reasonTooLarge
		}
		return EnforcementResult{
			Decision: DecisionDeny,
			Reason:   reason,
			Failed:   true,
			Status:   strconv.Itoa(provonErr.Status),
			Error:    provonErr,
		}
	}

	status := guardErrorStatus(provonErr)
	if failMode == FailModeClosed {
		return EnforcementResult{
			Decision: DecisionDeny,
			Reason:   provonErr.Message,
			Failed:   true,
			Status:   status,
			Error:    provonErr,
		}
	}
	return EnforcementResult{
		Decision: DecisionAllow,
		Reason:   "",
		Failed:   true,
		Status:   status,
		Error:    provonErr,
	}
}

func deniedResult(reason string, failed bool, result *EvaluateResult, provonErr *Error) EnforcementResult {
	status := ""
	if result != nil {
		status = string(result.Status)
	}
	return EnforcementResult{
		Decision: DecisionDeny,
		Reason:   reason,
		Failed:   failed,
		Status:   status,
		Result:   result,
		Error:    provonErr,
	}
}

func guardErrorStatus(provonErr *Error) string {
	if provonErr.Status > 0 {
		return "api_error"
	}
	switch provonErr.Code {
	case CodeTimeout, CodeNetworkError:
		return "unavailable"
	case CodeInvalidResponse:
		return "invalid_response"
	case CodeInvalidRequest:
		return "invalid_request"
	case CodeInvalidConfiguration:
		return "invalid_configuration"
	default:
		return "unavailable"
	}
}

func isCursorRejectionError(err error) bool {
	provonErr, ok := AsError(err)
	return ok && provonErr.Status == 400 && provonErr.Code == codeInvalidGuardRequest && provonErr.Field == "cursor"
}

func firstCallOptions(options []CallOptions) CallOptions {
	if len(options) > 0 {
		return options[0]
	}
	return CallOptions{}
}
