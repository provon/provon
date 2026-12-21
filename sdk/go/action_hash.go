package provon

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"unicode/utf16"
)

// ActionHash computes the server's canonical action identity for a pending
// tool call: sha256 of the compact JSON object with lexicographically sorted
// keys {"arguments":...,"kind":...,"name":...}. The name is trimmed and nil
// or null arguments are treated as {}.
func ActionHash(kind ToolCallKind, name string, arguments any) (string, error) {
	normalized, err := normalizeActionArguments(arguments)
	if err != nil {
		return "", fmt.Errorf("provon: could not serialize action arguments: %w", err)
	}

	var buffer bytes.Buffer
	buffer.WriteString(`{"arguments":`)
	if err := writeSortedJSON(&buffer, normalized); err != nil {
		return "", err
	}
	buffer.WriteString(`,"kind":`)
	writeJSONString(&buffer, string(kind))
	buffer.WriteString(`,"name":`)
	writeJSONString(&buffer, strings.TrimSpace(name))
	buffer.WriteString("}")

	digest := sha256.Sum256(buffer.Bytes())
	return "sha256:" + hex.EncodeToString(digest[:]), nil
}

func normalizeActionArguments(arguments any) (any, error) {
	if arguments == nil {
		return map[string]any{}, nil
	}
	encoded, err := json.Marshal(arguments)
	if err != nil {
		return nil, err
	}
	decoder := json.NewDecoder(bytes.NewReader(encoded))
	decoder.UseNumber()
	var normalized any
	if err := decoder.Decode(&normalized); err != nil {
		return nil, err
	}
	if normalized == nil {
		return map[string]any{}, nil
	}
	return normalized, nil
}

func writeSortedJSON(buffer *bytes.Buffer, value any) error {
	switch typed := value.(type) {
	case nil:
		buffer.WriteString("null")
	case bool:
		if typed {
			buffer.WriteString("true")
		} else {
			buffer.WriteString("false")
		}
	case string:
		writeJSONString(buffer, typed)
	case json.Number:
		buffer.WriteString(formatJSONNumber(typed))
	case []any:
		buffer.WriteByte('[')
		for index, item := range typed {
			if index > 0 {
				buffer.WriteByte(',')
			}
			if err := writeSortedJSON(buffer, item); err != nil {
				return err
			}
		}
		buffer.WriteByte(']')
	case map[string]any:
		keys := make([]string, 0, len(typed))
		for key := range typed {
			keys = append(keys, key)
		}
		// JavaScript Object.keys(...).sort() compares UTF-16 code units.
		sort.Slice(keys, func(left, right int) bool {
			return utf16Less(keys[left], keys[right])
		})
		buffer.WriteByte('{')
		for index, key := range keys {
			if index > 0 {
				buffer.WriteByte(',')
			}
			writeJSONString(buffer, key)
			buffer.WriteByte(':')
			if err := writeSortedJSON(buffer, typed[key]); err != nil {
				return err
			}
		}
		buffer.WriteByte('}')
	default:
		return fmt.Errorf("provon: unsupported JSON value %T in action arguments", value)
	}
	return nil
}

func utf16Less(left, right string) bool {
	leftUnits := utf16.Encode([]rune(left))
	rightUnits := utf16.Encode([]rune(right))
	for index := 0; index < len(leftUnits) && index < len(rightUnits); index++ {
		if leftUnits[index] != rightUnits[index] {
			return leftUnits[index] < rightUnits[index]
		}
	}
	return len(leftUnits) < len(rightUnits)
}

func formatJSONNumber(number json.Number) string {
	parsed, err := strconv.ParseFloat(number.String(), 64)
	if err != nil || math.IsNaN(parsed) || math.IsInf(parsed, 0) {
		return "null"
	}
	if parsed == 0 {
		return "0"
	}
	magnitude := math.Abs(parsed)
	if magnitude >= 1e-6 && magnitude < 1e21 {
		return strconv.FormatFloat(parsed, 'f', -1, 64)
	}
	formatted := strconv.FormatFloat(parsed, 'e', -1, 64)
	exponentIndex := strings.IndexByte(formatted, 'e')
	if exponentIndex < 0 {
		return formatted
	}
	mantissa := formatted[:exponentIndex]
	exponent := formatted[exponentIndex+1:]
	sign := ""
	if strings.HasPrefix(exponent, "+") || strings.HasPrefix(exponent, "-") {
		sign = exponent[:1]
		exponent = exponent[1:]
	}
	exponent = strings.TrimLeft(exponent, "0")
	if exponent == "" {
		exponent = "0"
	}
	return mantissa + "e" + sign + exponent
}

func writeJSONString(buffer *bytes.Buffer, value string) {
	buffer.WriteByte('"')
	for _, character := range value {
		switch character {
		case '"':
			buffer.WriteString(`\"`)
		case '\\':
			buffer.WriteString(`\\`)
		case '\b':
			buffer.WriteString(`\b`)
		case '\f':
			buffer.WriteString(`\f`)
		case '\n':
			buffer.WriteString(`\n`)
		case '\r':
			buffer.WriteString(`\r`)
		case '\t':
			buffer.WriteString(`\t`)
		default:
			if character < 0x20 {
				fmt.Fprintf(buffer, `\u%04x`, character)
			} else {
				buffer.WriteRune(character)
			}
		}
	}
	buffer.WriteByte('"')
}
