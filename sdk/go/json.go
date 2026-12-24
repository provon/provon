package provon

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
)

func invalidRequest(message string) *Error {
	return newError(CodeInvalidRequest, message)
}

// normalizeJSONValue validates that value is JSON-serializable and returns the
// decoded copy with numbers preserved as json.Number. It rejects NaN/Inf,
// unsupported types and cyclic values before any request is sent.
func normalizeJSONValue(value any, path string) (any, error) {
	payload, err := json.Marshal(value)
	if err != nil {
		return nil, invalidRequest(fmt.Sprintf("%s is not JSON serializable.", path)).withCause(err)
	}
	decoder := json.NewDecoder(bytes.NewReader(payload))
	decoder.UseNumber()
	var normalized any
	if err := decoder.Decode(&normalized); err != nil {
		return nil, invalidRequest(fmt.Sprintf("%s is not JSON serializable.", path)).withCause(err)
	}
	if err := ensureDecoderEOF(decoder); err != nil {
		return nil, invalidRequest(fmt.Sprintf("%s is not JSON serializable.", path)).withCause(err)
	}
	return normalized, nil
}

func normalizeJSONObject(value any, path string) (map[string]any, error) {
	normalized, err := normalizeJSONValue(value, path)
	if err != nil {
		return nil, err
	}
	record, ok := normalized.(map[string]any)
	if !ok {
		return nil, invalidRequest(path + " must be a JSON object.")
	}
	return record, nil
}

func ensureDecoderEOF(decoder *json.Decoder) error {
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		if err == nil {
			return errors.New("unexpected trailing JSON value")
		}
		return err
	}
	return nil
}

func finiteNumber(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0)
}
