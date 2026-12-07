package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestVersionNewer(t *testing.T) {
	tests := []struct {
		latest, current string
		want            bool
	}{
		{"1.6", "1.5", true},
		{"1.4", "1.5", false},
		{"1.5", "1.5", false},
		{"1.5.1", "1.5", true},
		{"v.1.6.2", "1.6.1", true},
		{"v1.6.3", "1.6.2", true},
		{"1.6.2", "1.6.3", false},
		{"release", "1.0", false},
	}
	for _, tt := range tests {
		if got := versionNewer(tt.latest, tt.current); got != tt.want {
			t.Errorf("versionNewer(%q, %q) = %v, want %v", tt.latest, tt.current, got, tt.want)
		}
	}
}

func TestNormalizeVersionTag(t *testing.T) {
	if got := normalizeVersionTag("v.1.6.2"); got != "1.6.2" {
		t.Fatalf("got %q", got)
	}
}

func TestGeneratedUpdateScriptHasValidBashSyntax(t *testing.T) {
	if _, err := exec.LookPath("bash"); err != nil {
		t.Skip("bash is not installed")
	}
	tmp := t.TempDir()
	fakeBin := filepath.Join(tmp, "bin")
	if err := os.MkdirAll(fakeBin, 0o700); err != nil {
		t.Fatal(err)
	}
	stub := filepath.Join(fakeBin, "systemd-run")
	if err := os.WriteFile(stub, []byte("#!/bin/sh\nexit 0\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	oldPath := os.Getenv("PATH")
	oldData := os.Getenv("WFM_DATA")
	t.Setenv("PATH", fakeBin+string(os.PathListSeparator)+oldPath)
	t.Setenv("WFM_DATA", filepath.Join(tmp, "data"))
	defer os.Setenv("PATH", oldPath)
	defer os.Setenv("WFM_DATA", oldData)

	if err := startSelfUpdate("v.1.6.3", "1.6.3", Config{Port: "9091"}); err != nil {
		t.Fatal(err)
	}
	script := filepath.Join(tmp, "data", "apply-update.sh")
	cmd := exec.Command("bash", "-n", script)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("generated updater script is invalid: %v\n%s", err, output)
	}
	scriptBytes, err := os.ReadFile(script)
	if err != nil {
		t.Fatal(err)
	}
	for _, required := range []string{`export HOME="${HOME:-/root}"`, `export GOCACHE="${GOCACHE:-${XDG_CACHE_HOME}/go-build}"`, `mkdir -p "$GOCACHE" "$GOPATH"`} {
		if !strings.Contains(string(scriptBytes), required) {
			t.Errorf("generated updater script is missing %q", required)
		}
	}
}
