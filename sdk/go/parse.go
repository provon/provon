package provon

import (
	"encoding/json"
	"math"
	"strconv"
	"strings"
)

func invalidResponse(message string) *Error {
	return newError(CodeInvalidResponse, "Provon returned an invalid response: "+message+".")
}

func parseRecord(value any, path string) (map[string]any, error) {
	record, ok := value.(map[string]any)
	if !ok {
		return nil, invalidResponse(path + " must be an object")
	}
	return record, nil
}

func requireField(record map[string]any, key, path string) (any, error) {
	value, ok := record[key]
	if !ok {
		return nil, invalidResponse(path + "." + key + " is required")
	}
	return value, nil
}

func requireString(record map[string]any, key, path string) (string, error) {
	value, err := requireField(record, key, path)
	if err != nil {
		return "", err
	}
	return parseStringValue(value, path+"."+key)
}

func requireNullableString(record map[string]any, key, path string) (*string, error) {
	value, err := requireField(record, key, path)
	if err != nil {
		return nil, err
	}
	if value == nil {
		return nil, nil
	}
	parsed, err := parseStringValue(value, path+"."+key)
	if err != nil {
		return nil, err
	}
	return &parsed, nil
}

func requireBool(record map[string]any, key, path string) (bool, error) {
	value, err := requireField(record, key, path)
	if err != nil {
		return false, err
	}
	return parseBoolValue(value, path+"."+key)
}

func requireNumber(record map[string]any, key, path string) (float64, error) {
	value, err := requireField(record, key, path)
	if err != nil {
		return 0, err
	}
	return parseNumberValue(value, path+"."+key)
}

func requireInt64(record map[string]any, key, path string) (int64, error) {
	value, err := requireField(record, key, path)
	if err != nil {
		return 0, err
	}
	return parseInt64Value(value, path+"."+key)
}

func requireNullableNumber(record map[string]any, key, path string) (*float64, error) {
	value, err := requireField(record, key, path)
	if err != nil {
		return nil, err
	}
	if value == nil {
		return nil, nil
	}
	parsed, err := parseNumberValue(value, path+"."+key)
	if err != nil {
		return nil, err
	}
	return &parsed, nil
}

func requireNullableInt64(record map[string]any, key, path string) (*int64, error) {
	value, err := requireField(record, key, path)
	if err != nil {
		return nil, err
	}
	if value == nil {
		return nil, nil
	}
	parsed, err := parseInt64Value(value, path+"."+key)
	if err != nil {
		return nil, err
	}
	return &parsed, nil
}

func requireEnum(record map[string]any, key, path string, allowed []string) (string, error) {
	value, err := requireField(record, key, path)
	if err != nil {
		return "", err
	}
	return parseEnumValue(value, path+"."+key, allowed)
}

func requireArray(record map[string]any, key, path string) ([]any, error) {
	value, err := requireField(record, key, path)
	if err != nil {
		return nil, err
	}
	items, ok := value.([]any)
	if !ok {
		return nil, invalidResponse(path + "." + key + " must be an array")
	}
	return items, nil
}

func requireStringArray(record map[string]any, key, path string) ([]string, error) {
	items, err := requireArray(record, key, path)
	if err != nil {
		return nil, err
	}
	result := make([]string, len(items))
	for index, item := range items {
		parsed, err := parseStringValue(item, path+"."+key+"["+strconv.Itoa(index)+"]")
		if err != nil {
			return nil, err
		}
		result[index] = parsed
	}
	return result, nil
}

func optionalString(record map[string]any, key, path string) (string, bool, error) {
	value, ok := record[key]
	if !ok {
		return "", false, nil
	}
	parsed, err := parseStringValue(value, path+"."+key)
	if err != nil {
		return "", false, err
	}
	return parsed, true, nil
}

func optionalBool(record map[string]any, key, path string) (bool, bool, error) {
	value, ok := record[key]
	if !ok {
		return false, false, nil
	}
	parsed, err := parseBoolValue(value, path+"."+key)
	if err != nil {
		return false, false, err
	}
	return parsed, true, nil
}

func optionalNumber(record map[string]any, key, path string) (*float64, error) {
	value, ok := record[key]
	if !ok {
		return nil, nil
	}
	parsed, err := parseNumberValue(value, path+"."+key)
	if err != nil {
		return nil, err
	}
	return &parsed, nil
}

func parseStringValue(value any, path string) (string, error) {
	parsed, ok := value.(string)
	if !ok {
		return "", invalidResponse(path + " must be a string")
	}
	return parsed, nil
}

func parseBoolValue(value any, path string) (bool, error) {
	parsed, ok := value.(bool)
	if !ok {
		return false, invalidResponse(path + " must be a boolean")
	}
	return parsed, nil
}

func parseNumberValue(value any, path string) (float64, error) {
	var parsed float64
	switch typed := value.(type) {
	case json.Number:
		number, err := strconv.ParseFloat(typed.String(), 64)
		if err != nil {
			return 0, invalidResponse(path + " must be a finite number")
		}
		parsed = number
	case float64:
		parsed = typed
	case int:
		parsed = float64(typed)
	case int64:
		parsed = float64(typed)
	default:
		return 0, invalidResponse(path + " must be a finite number")
	}
	if math.IsNaN(parsed) || math.IsInf(parsed, 0) {
		return 0, invalidResponse(path + " must be a finite number")
	}
	return parsed, nil
}

func parseInt64Value(value any, path string) (int64, error) {
	switch typed := value.(type) {
	case json.Number:
		text := typed.String()
		if !strings.ContainsAny(text, ".eE") {
			parsed, err := strconv.ParseInt(text, 10, 64)
			if err != nil {
				return 0, invalidResponse(path + " must be an integer")
			}
			return parsed, nil
		}
		number, err := strconv.ParseFloat(text, 64)
		if err != nil || math.IsNaN(number) || math.IsInf(number, 0) {
			return 0, invalidResponse(path + " must be an integer")
		}
		if math.Trunc(number) != number || number < math.MinInt64 || number > math.MaxInt64 {
			return 0, invalidResponse(path + " must be an integer")
		}
		return int64(number), nil
	case int:
		return int64(typed), nil
	case int64:
		return typed, nil
	case float64:
		if math.IsNaN(typed) || math.IsInf(typed, 0) || math.Trunc(typed) != typed {
			return 0, invalidResponse(path + " must be an integer")
		}
		return int64(typed), nil
	default:
		return 0, invalidResponse(path + " must be an integer")
	}
}

func parseEnumValue(value any, path string, allowed []string) (string, error) {
	parsed, ok := value.(string)
	if !ok {
		return "", invalidResponse(path + " must be one of: " + strings.Join(allowed, ", "))
	}
	for _, candidate := range allowed {
		if parsed == candidate {
			return parsed, nil
		}
	}
	return "", invalidResponse(path + " must be one of: " + strings.Join(allowed, ", "))
}

func parsePagination(value any, path string) (TracePagination, error) {
	record, err := parseRecord(value, path)
	if err != nil {
		return TracePagination{}, err
	}
	limit, err := requireInt64(record, "limit", path)
	if err != nil {
		return TracePagination{}, err
	}
	nextCursor, err := requireNullableString(record, "nextCursor", path)
	if err != nil {
		return TracePagination{}, err
	}
	return TracePagination{Limit: int(limit), NextCursor: nextCursor}, nil
}
