package provon

import (
	"encoding/json"
	"errors"
	"fmt"
)

// Stable SDK-level error codes. API errors carry the server code instead, for
// example INVALID_REQUEST, UNAUTHORIZED, or PAYLOAD_TOO_LARGE.
const (
	// CodeInvalidConfiguration is returned when the client is constructed
	// with an unusable configuration, such as an empty API key.
	CodeInvalidConfiguration = "invalid_configuration"
	// CodeInvalidRequest is returned when the caller's envelope cannot be
	// serialized for the wire.
	CodeInvalidRequest = "invalid_request"
	// CodeTimeout is returned when the evaluation exceeds the configured timeout.
	CodeTimeout = "timeout"
	// CodeNetworkError is returned when the API origin cannot be reached.
	CodeNetworkError = "network_error"
	// CodeInvalidResponse is returned when the server responds with a body that
	// is not a valid evaluation object.
	CodeInvalidResponse = "invalid_response"
)

// Error is the single error type returned by every Provon SDK call.
//
// Use errors.As to inspect it and switch on Code. Status and Field are set for
// non-2xx API responses; the underlying transport or parse error is available
// through Unwrap.
type Error struct {
	// Code is a stable SDK code or the server-provided error code.
	Code string
	// Message is a human-readable description.
	Message string
	// Status is the HTTP status for non-2xx responses, or zero otherwise.
	Status int
	// Field is the request field the server rejected, when reported.
	Field string

	cause error
}

// Error implements the error interface.
func (e *Error) Error() string {
	if e.Status > 0 {
		return fmt.Sprintf("provon: %s (code=%s, http=%d)", e.Message, e.Code, e.Status)
	}
	return fmt.Sprintf("provon: %s (code=%s)", e.Message, e.Code)
}

// Unwrap returns the underlying cause, when one is available. This lets
// callers use errors.Is(err, context.DeadlineExceeded) and similar checks.
func (e *Error) Unwrap() error {
	return e.cause
}

func newError(code, message string) *Error {
	return &Error{Code: code, Message: message}
}

func (e *Error) withCause(cause error) *Error {
	e.cause = cause
	return e
}

// AsError reports whether err is a *Error and returns it.
func AsError(err error) (*Error, bool) {
	var provonErr *Error
	if errors.As(err, &provonErr) {
		return provonErr, true
	}
	return nil, false
}

// parseErrorBody extracts (code, message, field) from an API error body.
//
// It tolerates the canonical
// {"error": {"code", "message", "details": {"field"}}} shape as well as the
// nested {"error": {"code", "message", "field"}} and flat
// {"code", "message", "field"} variants. Missing values are returned as empty
// strings.
func parseErrorBody(body []byte) (code, message, field string) {
	var root map[string]any
	if err := json.Unmarshal(body, &root); err != nil || root == nil {
		return "", "", ""
	}

	if rawError, ok := root["error"]; ok {
		switch errBody := rawError.(type) {
		case map[string]any:
			code = stringField(errBody, "code")
			message = stringField(errBody, "message")
			field = stringField(errBody, "field")
			if details, ok := errBody["details"].(map[string]any); ok && field == "" {
				field = stringField(details, "field")
			}
		case string:
			message = errBody
		}
	}

	if code == "" {
		code = stringField(root, "code")
	}
	if message == "" {
		message = stringField(root, "message")
	}
	if field == "" {
		field = stringField(root, "field")
	}
	return code, message, field
}

func stringField(object map[string]any, key string) string {
	value, _ := object[key].(string)
	return value
}
