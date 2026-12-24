package provon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type transport struct {
	apiKey     string
	baseURL    string
	timeout    time.Duration
	httpClient *http.Client
	headers    map[string]string
}

type transportInput struct {
	method          string
	path            string
	query           url.Values
	jsonBody        any
	hasJSONBody     bool
	bytesBody       []byte
	contentType     string
	contentEncoding string
	headers         map[string]string
	traceID         string
	parentSpanID    string
	recordDecision  bool
	defaultTimeout  time.Duration
}

func (t *transport) requestJSON(ctx context.Context, input transportInput) (any, error) {
	body, status, err := t.do(ctx, input)
	if err != nil {
		return nil, err
	}
	return decodeJSONBody(body, status)
}

func (t *transport) do(ctx context.Context, input transportInput) ([]byte, int, error) {
	requestURL := t.baseURL + input.path
	if len(input.query) > 0 {
		requestURL += "?" + input.query.Encode()
	}

	var bodyReader io.Reader
	if input.hasJSONBody || input.jsonBody != nil {
		encoded, err := json.Marshal(input.jsonBody)
		if err != nil {
			return nil, 0, invalidRequest("Provon could not serialize the request body.").withCause(err)
		}
		bodyReader = bytes.NewReader(encoded)
	} else if input.bytesBody != nil {
		bodyReader = bytes.NewReader(input.bytesBody)
	}

	effectiveTimeout := input.defaultTimeout
	if effectiveTimeout <= 0 {
		effectiveTimeout = t.timeout
	}
	requestCtx := ctx
	var cancel context.CancelFunc
	if effectiveTimeout > 0 {
		requestCtx, cancel = context.WithTimeout(ctx, effectiveTimeout)
		defer cancel()
	}

	request, err := http.NewRequestWithContext(requestCtx, input.method, requestURL, bodyReader)
	if err != nil {
		return nil, 0, invalidRequest("Provon could not build the request.").withCause(err)
	}
	request.Header = t.buildHeaders(input)

	response, err := t.httpClient.Do(request)
	if err != nil {
		return nil, 0, t.transportError(ctx, requestCtx, err, effectiveTimeout)
	}
	defer response.Body.Close()

	body, err := io.ReadAll(response.Body)
	if err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return nil, 0, contextError(ctxErr, err)
		}
		if requestErr := requestCtx.Err(); requestErr != nil {
			return nil, 0, contextError(requestErr, err)
		}
		return nil, 0, newError(CodeNetworkError, "Unable to read the Provon API response.").withCause(err)
	}

	if response.StatusCode < 200 || response.StatusCode >= 300 {
		code, message, field := parseErrorBody(body)
		if message == "" {
			message = fmt.Sprintf("Provon request failed with HTTP %d.", response.StatusCode)
		}
		if code == "" {
			code = fmt.Sprintf("HTTP_%d", response.StatusCode)
		}
		return nil, 0, &Error{
			Code:    code,
			Message: message,
			Status:  response.StatusCode,
			Field:   field,
		}
	}
	return body, response.StatusCode, nil
}

func (t *transport) buildHeaders(input transportInput) http.Header {
	headers := make(http.Header)
	headers.Set("Authorization", "Bearer "+t.apiKey)
	headers.Set("Accept", "application/json")
	headers.Set("User-Agent", userAgent)
	if input.hasJSONBody || input.jsonBody != nil {
		contentType := input.contentType
		if contentType == "" {
			contentType = "application/json"
		}
		headers.Set("Content-Type", contentType)
	} else if input.bytesBody != nil {
		headers.Set("Content-Type", input.contentType)
		if input.contentEncoding != "" && input.contentEncoding != "identity" {
			headers.Set("Content-Encoding", input.contentEncoding)
		}
	}

	for name, value := range t.headers {
		headers.Set(name, value)
	}
	if input.traceID != "" {
		headers.Set("x-otel-trace-id", input.traceID)
	}
	if input.parentSpanID != "" {
		headers.Set("x-otel-parent-span-id", input.parentSpanID)
	}
	for name, value := range input.headers {
		headers.Set(name, value)
	}
	if input.recordDecision && !headerPresent(headers, "x-provon-record-decision") {
		headers.Set("x-provon-record-decision", "1")
	}
	return headers
}

func headerPresent(headers http.Header, name string) bool {
	_, ok := headers[http.CanonicalHeaderKey(name)]
	return ok
}

func contextError(ctxErr, cause error) *Error {
	if errors.Is(ctxErr, context.Canceled) {
		return newError(CodeAborted, "Provon request was aborted.").withCause(cause)
	}
	return newError(CodeTimeout, "Provon request timed out.").withCause(cause)
}

func (t *transport) transportError(parentCtx, requestCtx context.Context, err error, timeout time.Duration) *Error {
	if parentErr := parentCtx.Err(); parentErr != nil {
		return contextError(parentErr, err)
	}
	if errors.Is(requestCtx.Err(), context.DeadlineExceeded) || isTimeout(err) {
		if timeout > 0 {
			return newError(CodeTimeout, fmt.Sprintf("Provon request timed out after %s.", timeout)).withCause(err)
		}
		return newError(CodeTimeout, "Provon request timed out.").withCause(err)
	}
	return newError(CodeNetworkError, "Unable to reach the Provon API.").withCause(err)
}

func isTimeout(err error) bool {
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return true
	}
	return errors.Is(err, context.DeadlineExceeded)
}

func decodeJSONBody(body []byte, status int) (any, error) {
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		provonErr := newError(CodeInvalidResponse, "Provon returned an empty response.")
		provonErr.Status = status
		return nil, provonErr
	}
	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	decoder.UseNumber()
	var decoded any
	if err := decoder.Decode(&decoded); err != nil {
		provonErr := newError(CodeInvalidResponse, "Provon returned a response that is not valid JSON.").withCause(err)
		provonErr.Status = status
		return nil, provonErr
	}
	if err := ensureDecoderEOF(decoder); err != nil {
		provonErr := newError(CodeInvalidResponse, "Provon returned a response that is not valid JSON.").withCause(err)
		provonErr.Status = status
		return nil, provonErr
	}
	return decoded, nil
}

func encodePathSegment(value string) string {
	return url.PathEscape(value)
}

func joinComma(values []string) string {
	return strings.Join(values, ",")
}
