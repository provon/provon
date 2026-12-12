// Package provon is the official Go client for the Provon guardrail evaluation
// API. It evaluates a pending tool call before an agent executes it and returns
// an allow, deny, or ask decision.
//
// The client is a thin, dependency-free wrapper over
// POST /v1/guardrails/evaluate. Use Client.EvaluateToolCall with the friendly
// EvaluateToolCallInput shape, or Client.Evaluate with a fully assembled
// snake_case EvaluationRequest envelope.
package provon

import "time"

// Version is the released SDK version and is sent as the User-Agent suffix.
const Version = "0.1.0"

// DefaultBaseURL is the production API origin used when WithBaseURL is unset.
const DefaultBaseURL = "https://api.provon.dev"

// DefaultTimeout is the per-request deadline used when WithTimeout is unset.
const DefaultTimeout = 8 * time.Second

const evaluatePath = "/v1/guardrails/evaluate"
const userAgent = "provon-go/" + Version
