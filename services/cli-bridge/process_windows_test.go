package main

import (
	"context"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWindowsCLIProcessTreeHasNoVisibleConsole(t *testing.T) {
	work := t.TempDir()
	binary := filepath.Join(work, "console-probe.exe")
	build := exec.Command("go", "build", "-o", binary, "./testdata/windows-console")
	if output, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build console probe: %v\n%s", err, output)
	}

	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	output, err := runCommand(ctx, work, cliEnv(work, work), binary, nil, "")
	if err != nil {
		t.Fatalf("run console probe: %v\n%s", err, output.stderr)
	}
	if got := strings.Fields(string(output.stdout)); len(got) != 2 || got[0] != "false" || got[1] != "false" {
		t.Fatalf("expected the CLI child and its default console child to have no visible window, got %v", got)
	}
}
