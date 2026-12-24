package provon

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"testing"
)

func TestComputeActionHashMatchesServerCanonicalJSON(t *testing.T) {
	canonical := `{"arguments":{"command":"npm test","list":[1e+21,1e-7],"nested":{"a":true,"b":1.5}},"kind":"shell","name":"Bash"}`
	digest := sha256.Sum256([]byte(canonical))
	want := "sha256:" + hex.EncodeToString(digest[:])

	arguments := map[string]any{
		"command": "npm test",
		"nested":  map[string]any{"b": json.Number("1.5"), "a": true},
		"list":    []any{json.Number("1e21"), json.Number("1e-7")},
	}
	got, err := computeActionHash("shell", "  Bash  ", arguments)
	if err != nil {
		t.Fatalf("computeActionHash: %v", err)
	}
	if got != want {
		t.Fatalf("hash = %s, want %s", got, want)
	}
}
