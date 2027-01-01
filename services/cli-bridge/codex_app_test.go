package main

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func codexAppFixture(t *testing.T) *fixture {
	t.Helper()
	f := newFixture(t)
	requireNoError(t, os.WriteFile(filepath.Join(f.dir, "enable-app-server"), nil, 0600))
	f.start(t)
	return f
}

func TestCodexAppServerReusesProcessAndClosesEphemeralThreads(t *testing.T) {
	f := codexAppFixture(t)
	if health := f.send(t, "health", f.cfg.token, nil, http.StatusOK); health["mode"] != "app-server" {
		t.Fatal(health)
	}
	for _, prompt := range []string{"one", "two"} {
		answer := f.send(t, "generate", f.cfg.token, input(prompt, 5*time.Second), http.StatusOK)
		if answer["text"] != "app-server answer" || answer["trace"].(map[string]any)["promptWrappingVersion"] != nil {
			t.Fatal(answer)
		}
	}
	threads := fixtureLines(t, f, "app-threads")
	if len(threads) != 2 || threads[0] == threads[1] || len(fixtureLines(t, f, "app-starts")) != 1 {
		t.Fatalf("expected two distinct threads from one process: %v", threads)
	}
	for _, path := range fixtureLines(t, f, "app-workspaces") {
		assertRemoved(t, path)
	}
}

// The app-server outlives the OS cleanup of temporary files, so a config file there cannot hold the upstream.
func TestCodexAppServerGetsTheUpstreamAsArguments(t *testing.T) {
	f := codexAppFixture(t)
	f.send(t, "generate", f.cfg.token, input("one", 5*time.Second), http.StatusOK)
	args := strings.Join(fixtureLines(t, f, "app-args"), " ")
	for _, want := range []string{
		`model_provider="contexta"`, `model_providers.contexta.base_url="https://example.test/v1"`,
		`model_providers.contexta.env_key="` + upstreamKeyEnv + `"`,
	} {
		if !strings.Contains(args, want) {
			t.Errorf("missing %s in %s", want, args)
		}
	}
	if strings.Contains(args, f.cfg.upstreamKey) {
		t.Error("the upstream key reached the process arguments")
	}
}

func TestCodexAppServerInterruptsThenRestarts(t *testing.T) {
	f := codexAppFixture(t)
	started := beginRequest(f.http.Client(), f.request(t.Context(), "generate", f.cfg.token, input("stuck", time.Second)))
	waitUntil(t, func() bool { _, err := os.Stat(filepath.Join(f.dir, "app-stuck")); return err == nil })
	queued := beginRequest(f.http.Client(), f.request(t.Context(), "generate", f.cfg.token, input("next", 10*time.Second)))
	first := <-started
	requireNoError(t, first.err)
	f.check(t, "generate", first.response, http.StatusGatewayTimeout)
	second := <-queued
	requireNoError(t, second.err)
	f.check(t, "generate", second.response, http.StatusOK)
	starts := fixtureLines(t, f, "app-starts")
	if len(starts) != 2 || starts[0] == starts[1] || len(fixtureLines(t, f, "app-interrupt")) != 1 {
		t.Fatalf("expected an interrupt and process restart: %v", starts)
	}
	for _, path := range fixtureLines(t, f, "app-workspaces") {
		assertRemoved(t, path)
	}
}

func TestCodexAppServerRunsConcurrentCallsInSeparateProcesses(t *testing.T) {
	f := newFixture(t)
	requireNoError(t, os.WriteFile(filepath.Join(f.dir, "enable-app-server"), nil, 0600))
	f.cfg.concurrency = 2
	f.start(t)
	stuck := beginRequest(f.http.Client(), f.request(t.Context(), "generate", f.cfg.token, input("stuck", 3*time.Second)))
	waitUntil(t, func() bool { _, err := os.Stat(filepath.Join(f.dir, "app-stuck")); return err == nil })
	answer := f.send(t, "generate", f.cfg.token, input("next", 2*time.Second), http.StatusOK)
	if answer["text"] != "app-server answer" {
		t.Fatal(answer)
	}
	first := <-stuck
	requireNoError(t, first.err)
	f.check(t, "generate", first.response, http.StatusGatewayTimeout)
	if starts := fixtureLines(t, f, "app-starts"); len(starts) < 2 || starts[0] == starts[1] {
		t.Fatalf("expected the second call on its own process: %v", starts)
	}
}
