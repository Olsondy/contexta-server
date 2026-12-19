package main

import (
	"bytes"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func agyFixture(t *testing.T) *fixture {
	t.Helper()
	f := newFixture(t)
	f.cfg.engine = "agy"
	f.cfg.authMode = cliLoginMode
	f.cfg.loginDir = t.TempDir()
	f.cfg.upstreamIdentity = "Test Antigravity"
	f.cfg.executable = filepath.Join(f.dir, "agy.exe")
	requireNoError(t, os.WriteFile(f.cfg.executable, fakeCLI, 0700))
	return f
}

func TestAgyHealthCachesSuccessAndRetriesFailure(t *testing.T) {
	f := agyFixture(t)
	pool := newAgyPool(f.cfg)
	t.Cleanup(pool.close)
	engine := pool.engines[0]
	signIn := filepath.Join(f.dir, "require-sign-in")
	requireNoError(t, os.WriteFile(signIn, nil, 0600))
	check := func(want string) healthResponse {
		t.Helper()
		result := pool.health(t.Context())
		if result.Readiness != want {
			t.Fatalf("health reported %q, want %q", result.Readiness, want)
		}
		return result
	}
	check("not_logged_in")
	check("not_logged_in")
	requireNoError(t, os.Remove(signIn))
	ready := check("ready")
	if ready.Mode != "acp" || ready.CLIVersion == nil || *ready.CLIVersion != "1.5.31" {
		t.Fatalf("unexpected ready health: %+v", ready)
	}
	requireNoError(t, os.WriteFile(signIn, nil, 0600))
	if cached := check("ready"); cached != ready {
		t.Fatalf("expected cached metadata: %+v", cached)
	}
	if starts := fixtureLines(t, f, "starts"); len(starts) != 1 {
		t.Fatalf("expected one ACP process: %v", starts)
	}
	engine.healthExpiresAt = time.Now()
	check("not_logged_in")
	if commands := strings.Join(fixtureLines(t, f, "health-commands"), " "); commands !=
		"--version models --version models --version models --version models" {
		t.Fatalf("expected one account probe per fresh health check: %s", commands)
	}
}

func TestAgyACPSessionsCloseAndDenyPermissions(t *testing.T) {
	f := agyFixture(t)
	f.start(t)
	health := f.send(t, "health", f.cfg.token, nil, http.StatusOK)
	if health["engine"] != "agy" || health["mode"] != "acp" {
		t.Fatal(health)
	}
	for _, prompt := range []string{"first", "second"} {
		result := f.send(t, "generate", f.cfg.token, input(prompt, 5*time.Second), http.StatusOK)
		trace := result["trace"].(map[string]any)
		if result["text"] != "ACP answer" || trace["promptWrappingVersion"] != agyWrapVersion {
			t.Fatal(result)
		}
	}
	sessions := fixtureLines(t, f, "sessions")
	if len(sessions) != 2 || sessions[0] == sessions[1] || len(fixtureLines(t, f, "starts")) != 1 {
		t.Fatalf("expected two different sessions on one process: %v", sessions)
	}
	for _, name := range []string{"denials", "closed"} {
		if strings.Join(fixtureLines(t, f, name), ",") != strings.Join(sessions, ",") {
			t.Fatal(name)
		}
	}
	for _, path := range fixtureLines(t, f, "workspaces") {
		assertRemoved(t, filepath.Dir(path))
	}
	for _, id := range sessions {
		assertRemoved(t, filepath.Join(f.dir, "record-"+id))
	}
}

func TestAgyRetriesFailedConversationCleanup(t *testing.T) {
	f := agyFixture(t)
	requireNoError(t, os.WriteFile(filepath.Join(f.dir, "fail-next-clean"), nil, 0600))
	var logs bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(previous) })
	f.start(t)

	f.send(t, "generate", f.cfg.token, input("first", 5*time.Second), http.StatusOK)
	sessions := fixtureLines(t, f, "sessions")
	_, err := os.Stat(filepath.Join(f.dir, "record-"+sessions[0]))
	requireNoError(t, err)

	f.send(t, "generate", f.cfg.token, input("second", 5*time.Second), http.StatusOK)
	for _, id := range fixtureLines(t, f, "sessions") {
		assertRemoved(t, filepath.Join(f.dir, "record-"+id))
	}
	if starts := fixtureLines(t, f, "starts"); len(starts) != 1 {
		t.Fatalf("expected the ACP process to stay alive: %v", starts)
	}
	if output := logs.String(); !strings.Contains(output, "file is locked") ||
		!strings.Contains(output, "exit status 1") || strings.Contains(output, "private conversation text") {
		t.Fatal("expected a cleanup error with a safe cause and exit status")
	}
}

func TestAgyDrainsLockedConversationsAfterACPExits(t *testing.T) {
	f := agyFixture(t)
	requireNoError(t, os.WriteFile(filepath.Join(f.dir, "lock-conversations"), nil, 0600))
	t.Run("while serving", func(t *testing.T) {
		f.start(t)
		for _, prompt := range []string{"first", "second"} {
			f.send(t, "generate", f.cfg.token, input(prompt, 5*time.Second), http.StatusOK)
		}
		for _, id := range fixtureLines(t, f, "sessions") {
			assertRemoved(t, filepath.Join(f.dir, "record-"+id))
		}
		f.send(t, "generate", f.cfg.token, input("third", 5*time.Second), http.StatusOK)
		if starts := fixtureLines(t, f, "starts"); len(starts) != 2 {
			t.Fatalf("expected ACP to restart after repeated cleanup failure: %v", starts)
		}
		sessions := fixtureLines(t, f, "sessions")
		_, err := os.Stat(filepath.Join(f.dir, "record-"+sessions[2]))
		requireNoError(t, err)
	})
	for _, id := range fixtureLines(t, f, "sessions") {
		assertRemoved(t, filepath.Join(f.dir, "record-"+id))
	}
}

func TestAgySweepsWindowsConversationFilesAtStartupIdleAndShutdown(t *testing.T) {
	f := agyFixture(t)
	f.cfg.agyCleanupIdle = time.Second
	requireNoError(t, os.WriteFile(filepath.Join(f.dir, "lock-conversation-files"), nil, 0600))
	dir := filepath.Join(f.cfg.loginDir, ".gemini", "antigravity-cli", "conversations")
	requireNoError(t, os.MkdirAll(dir, 0700))
	for _, name := range []string{"leftover.db", "leftover.db-wal", "orphan.db-shm", "unrelated.json"} {
		requireNoError(t, os.WriteFile(filepath.Join(dir, name), nil, 0600))
	}
	t.Run("while serving", func(t *testing.T) {
		f.start(t)
		for _, name := range []string{"leftover.db", "leftover.db-wal", "orphan.db-shm"} {
			assertRemoved(t, filepath.Join(dir, name))
		}
		for _, prompt := range []string{"first", "second"} {
			f.send(t, "generate", f.cfg.token, input(prompt, 5*time.Second), http.StatusOK)
		}
		sessions := fixtureLines(t, f, "sessions")
		if starts := fixtureLines(t, f, "starts"); len(starts) != 1 || len(sessions) != 2 {
			t.Fatalf("expected a reused ACP process: starts %v, sessions %v", starts, sessions)
		}
		for _, id := range sessions {
			for _, suffix := range []string{".db", ".db-shm", ".db-wal"} {
				_, err := os.Stat(filepath.Join(dir, id+suffix))
				requireNoError(t, err)
			}
		}
		waitUntil(t, func() bool {
			entries, err := os.ReadDir(dir)
			requireNoError(t, err)
			return len(entries) == 1 && entries[0].Name() == "unrelated.json"
		})
		address, err := os.ReadFile(filepath.Join(f.dir, "lock-"+sessions[0]))
		requireNoError(t, err)
		if conn, err := net.DialTimeout("tcp", string(address), time.Second); err == nil {
			conn.Close()
			t.Fatal("ACP process was still running after the idle sweep")
		}
		f.send(t, "generate", f.cfg.token, input("after idle", 5*time.Second), http.StatusOK)
		if starts := fixtureLines(t, f, "starts"); len(starts) != 2 {
			t.Fatalf("expected generation to restart ACP: %v", starts)
		}
		last := fixtureLines(t, f, "sessions")[2]
		_, err = os.Stat(filepath.Join(dir, last+".db"))
		requireNoError(t, err)
	})
	entries, err := os.ReadDir(dir)
	requireNoError(t, err)
	if len(entries) != 1 || entries[0].Name() != "unrelated.json" {
		t.Fatalf("expected shutdown to remove only the remaining conversation files: %v", entries)
	}
}

func TestAgyRunsConcurrentCallsInSeparateProcessesAndSweepsWhenAllIdle(t *testing.T) {
	f := agyFixture(t)
	f.cfg.concurrency = 2
	f.cfg.agyCleanupIdle = 200 * time.Millisecond
	requireNoError(t, os.WriteFile(filepath.Join(f.dir, "lock-conversation-files"), nil, 0600))
	dir := filepath.Join(f.cfg.loginDir, ".gemini", "antigravity-cli", "conversations")
	f.start(t)
	stuck := beginRequest(f.http.Client(), f.request(t.Context(), "generate", f.cfg.token, input("stuck", 3*time.Second)))
	waitUntil(t, func() bool { _, err := os.Stat(filepath.Join(f.dir, "stuck")); return err == nil })
	f.send(t, "generate", f.cfg.token, input("next", 2*time.Second), http.StatusOK)
	// The idle countdown passes several times while the stuck call still holds its engine.
	time.Sleep(4 * f.cfg.agyCleanupIdle)
	sessions := fixtureLines(t, f, "sessions")
	if len(sessions) != 2 {
		t.Fatalf("expected one session per call: %v", sessions)
	}
	for _, id := range sessions {
		_, err := os.Stat(filepath.Join(dir, id+".db"))
		requireNoError(t, err)
	}
	first := <-stuck
	requireNoError(t, first.err)
	f.check(t, "generate", first.response, http.StatusGatewayTimeout)
	waitUntil(t, func() bool {
		entries, err := os.ReadDir(dir)
		requireNoError(t, err)
		return len(entries) == 0
	})
	if starts := fixtureLines(t, f, "starts"); len(starts) != 2 || starts[0] == starts[1] {
		t.Fatalf("expected one ACP process per concurrent call: %v", starts)
	}
}

func TestAgyCancelsThenRestartsAndProcessesQueuedCall(t *testing.T) {
	f := agyFixture(t)
	f.start(t)
	blocked := beginRequest(f.http.Client(), f.request(t.Context(), "generate", f.cfg.token, input("stuck", time.Second)))
	waitUntil(t, func() bool { _, err := os.Stat(filepath.Join(f.dir, "stuck")); return err == nil })
	queued := beginRequest(f.http.Client(), f.request(t.Context(), "generate", f.cfg.token, input("following", 10*time.Second)))
	first := <-blocked
	requireNoError(t, first.err)
	f.check(t, "generate", first.response, http.StatusGatewayTimeout)
	second := <-queued
	requireNoError(t, second.err)
	f.check(t, "generate", second.response, http.StatusOK)
	starts := fixtureLines(t, f, "starts")
	sessions := fixtureLines(t, f, "sessions")
	if len(starts) != 2 || starts[0] == starts[1] || len(sessions) != 2 {
		t.Fatalf("no ACP restart: %v %v", starts, sessions)
	}
	if cancels := fixtureLines(t, f, "cancellations"); len(cancels) != 1 || cancels[0] != sessions[0] {
		t.Fatal(cancels)
	}
	for _, path := range fixtureLines(t, f, "workspaces") {
		assertRemoved(t, filepath.Dir(path))
	}
	for _, id := range sessions {
		assertRemoved(t, filepath.Join(f.dir, "record-"+id))
	}
}

func TestAgyReportsPrintFallback(t *testing.T) {
	f := agyFixture(t)
	requireNoError(t, os.WriteFile(filepath.Join(f.dir, "disable-acp"), nil, 0600))
	f.start(t)
	if health := f.send(t, "health", f.cfg.token, nil, http.StatusOK); health["mode"] != "print" {
		t.Fatal(health)
	}
	if result := f.send(t, "generate", f.cfg.token, input("fallback", 5*time.Second), http.StatusOK); result["text"] != "print answer" {
		t.Fatal(result)
	}
	assertRemoved(t, filepath.Join(f.dir, "record-print"))
}

func fixtureLines(t *testing.T, f *fixture, name string) []string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(f.dir, name))
	requireNoError(t, err)
	return strings.Fields(string(data))
}
