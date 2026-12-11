package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"strings"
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

func TestGeneratedInstallerUpdateScriptHasValidBashSyntax(t *testing.T) {
	if _, err := exec.LookPath("bash"); err != nil { t.Skip("bash is not installed") }
	tmp := t.TempDir()
	fakeBin := filepath.Join(tmp, "bin")
	if err := os.MkdirAll(fakeBin, 0o700); err != nil { t.Fatal(err) }
	stub := filepath.Join(fakeBin, "systemd-run")
	if err := os.WriteFile(stub, []byte("#!/bin/sh\nexit 0\n"), 0o700); err != nil { t.Fatal(err) }
	oldPath, oldData := os.Getenv("PATH"), os.Getenv("WFM_DATA")
	t.Setenv("PATH", fakeBin+string(os.PathListSeparator)+oldPath)
	t.Setenv("WFM_DATA", filepath.Join(tmp, "data"))
	defer os.Setenv("PATH", oldPath)
	defer os.Setenv("WFM_DATA", oldData)
	if err := startInstallerUpdate("v.1.7.3", "1.7.3", Config{Port: "9091"}); err != nil { t.Fatal(err) }
	script := filepath.Join(tmp, "data", "apply-update.sh")
	cmd := exec.Command("bash", "-n", script)
	if output, err := cmd.CombinedOutput(); err != nil { t.Fatalf("generated script invalid: %v\n%s", err, output) }
	body, err := os.ReadFile(script)
	if err != nil { t.Fatal(err) }
	for _, required := range []string{
		"https://github.com/vtsvw/WFM-by-TSV/archive/refs/tags/${RELEASE_TAG}.zip",
		"unzip -q \"$ARCHIVE\" -d \"$STAGE\"",
		"WFM_EXPECTED_VERSION=\"$TARGET_VERSION\" bash \"$UPDATE_BIN\" \"$ARCHIVE\"",
		"TARGET_VERSION=\\\"1.7.3\\\"",
		"export HOME=", "export GOCACHE=", "write_status \"success\"",
	} {
		if !strings.Contains(string(body), required) { t.Errorf("generated script missing %q", required) }
	}
}
