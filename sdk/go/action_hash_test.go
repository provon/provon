package provon

import "testing"

func TestActionHashKnownValues(t *testing.T) {
	cases := []struct {
		name      string
		kind      ToolCallKind
		toolName  string
		arguments any
		want      string
	}{
		{
			name:      "shell command",
			kind:      KindShell,
			toolName:  " Bash ",
			arguments: map[string]any{"command": "rm -rf build"},
			want:      "sha256:aba4155d9bd293711de2d5932cdf4c8c56935a0b16bf63bbf6d1dd4f449e67e9",
		},
		{
			name:      "nil arguments become empty object",
			kind:      KindNativeTool,
			toolName:  "read_file",
			arguments: nil,
			want:      "sha256:a864fd6ec9affecc329b209c85639676b9247127c098b52e3f290aadb41ab2eb",
		},
		{
			name:     "sorted keys escaping and numbers",
			kind:     KindNetwork,
			toolName: "webfetch",
			arguments: map[string]any{
				"a":   "<b>&\"x\"\n",
				"n":   0.000001,
				"e":   1e-7,
				"big": 1e21,
			},
			want: "sha256:492e6095490e8fc3557f924a318d6add21a7f30474a4c1846ded5ecc5e329ff8",
		},
		{
			name:     "utf16 key order matches javascript",
			kind:     KindNativeTool,
			toolName: "emoji",
			arguments: map[string]any{
				"\uffff":     1,
				"\U0001F600": 2,
			},
			want: "sha256:92d6cebea1f9317fcae0f06ca37d52f338f2ca177d1a0e230b260c3a42a789b1",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := ActionHash(tc.kind, tc.toolName, tc.arguments)
			if err != nil {
				t.Fatalf("ActionHash: %v", err)
			}
			if got != tc.want {
				t.Fatalf("ActionHash = %q, want %q", got, tc.want)
			}
		})
	}

	nilHash, err := ActionHash(KindNativeTool, "read_file", nil)
	if err != nil {
		t.Fatal(err)
	}
	emptyHash, err := ActionHash(KindNativeTool, "read_file", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	if nilHash != emptyHash {
		t.Fatalf("nil and empty arguments hash differ: %s vs %s", nilHash, emptyHash)
	}
	if _, err := ActionHash(KindNativeTool, "bad", func() {}); err == nil {
		t.Fatal("expected error for unserializable arguments")
	}
}
