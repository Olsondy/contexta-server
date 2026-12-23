package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

var fakeCLI []byte

func TestMain(m *testing.M) {
	os.Exit(testMain(m))
}

func testMain(m *testing.M) int {
	dir, err := os.MkdirTemp("", "bridge-test-")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "codex.exe")
	cmd := exec.Command("go", "build", "-o", path, "./testdata/fake-codex")
	if out, err := cmd.CombinedOutput(); err != nil {
		fmt.Fprintln(os.Stderr, string(out), err)
		return 1
	}
	fakeCLI, err = os.ReadFile(path)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return m.Run()
}

type fixture struct {
	dir   string
	cfg   config
	http  *httptest.Server
	spec  contract
	rules map[string]*jsonschema.Schema
}

func (f *fixture) start(t *testing.T) {
	t.Helper()
	handler, err := newHandler(f.cfg)
	requireNoError(t, err)
	t.Cleanup(handler.Close)
	f.http = httptest.NewServer(handler)
	t.Cleanup(f.http.Close)
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "codex.exe")
	requireNoError(t, os.WriteFile(path, fakeCLI, 0700))
	spec, compiler, err := loadContract()
	requireNoError(t, err)
	rules := make(map[string]*jsonschema.Schema)
	add := func(ref string) {
		schema, err := compiler.Compile(contractURL + ref)
		requireNoError(t, err)
		rules[ref] = schema
	}
	for _, endpoint := range spec.Endpoints {
		for _, ref := range endpoint.Responses {
			add(ref)
		}
	}
	for _, ref := range spec.CommonResponses {
		add(ref)
	}
	return &fixture{
		dir: dir,
		cfg: config{
			token: "bridge-secret", executable: path, models: []string{"fake-model"}, concurrency: 1,
			authMode: apiKeyMode, upstreamIdentity: "example.test", upstreamURL: "https://example.test/v1",
			upstreamKey: "fake-upstream-secret",
		},
		spec: spec, rules: rules,
	}
}

func (f *fixture) request(ctx context.Context, endpoint, token string, body any) *http.Request {
	spec := f.spec.Endpoints[endpoint]
	data, err := json.Marshal(body)
	if err != nil {
		panic(err)
	}
	req, err := http.NewRequestWithContext(ctx, spec.Method, f.http.URL+spec.Path, bytes.NewReader(data))
	if err != nil {
		panic(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	return req
}

func (f *fixture) send(t *testing.T, endpoint, token string, body any, status int) map[string]any {
	t.Helper()
	req := f.request(t.Context(), endpoint, token, body)
	response, err := f.http.Client().Do(req)
	requireNoError(t, err)
	return f.check(t, endpoint, response, status)
}

func (f *fixture) check(t *testing.T, endpoint string, response *http.Response, status int) map[string]any {
	t.Helper()
	defer response.Body.Close()
	raw, err := io.ReadAll(response.Body)
	requireNoError(t, err)
	code := strconv.Itoa(response.StatusCode)
	ref := f.spec.Endpoints[endpoint].Responses[code]
	if ref == "" {
		ref = f.spec.CommonResponses[code]
	}
	if response.Header.Get("Content-Type") != "application/json" || f.rules[ref] == nil {
		t.Fatalf("response outside contract: HTTP %s %s", code, raw)
	}
	value, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	requireNoError(t, err)
	if err := f.rules[ref].Validate(value); err != nil {
		t.Fatalf("response outside contract: %s\n%v", raw, err)
	}
	if response.StatusCode != status {
		t.Fatalf("got HTTP %s %s, want %d", code, raw, status)
	}
	return value.(map[string]any)
}

// sendV2 sends the contract version header the Worker uses.
func (f *fixture) sendV2(t *testing.T, endpoint string, body any, status int) map[string]any {
	t.Helper()
	req := f.request(t.Context(), endpoint, f.cfg.token, body)
	req.Header.Set(contractVersionHeader, contractVersion)
	response, err := f.http.Client().Do(req)
	requireNoError(t, err)
	if response.Header.Get(contractVersionHeader) != contractVersion {
		t.Fatal("missing contract version in the response")
	}
	return f.check(t, endpoint, response, status)
}

func input(prompt string, timeout time.Duration) map[string]any {
	return map[string]any{
		"system": "System policy", "prompt": prompt, "model": "fake-model",
		"timeoutMs": timeout.Milliseconds(), "thinkingMode": "default",
	}
}

func TestHealthModelsAndAuthorization(t *testing.T) {
	f := newFixture(t)
	f.start(t)
	for _, endpoint := range []string{"health", "models", "generate"} {
		f.send(t, endpoint, "", nil, http.StatusUnauthorized)
		f.send(t, endpoint, "wrong-token", nil, http.StatusUnauthorized)
	}
	health := f.send(t, "health", f.cfg.token, nil, http.StatusOK)
	for key, expected := range map[string]string{
		"engine": "codex", "cliVersion": "codex-cli 0.177.4", "authMode": apiKeyMode,
		"upstreamIdentity": "example.test", "readiness": "ready",
	} {
		if health[key] != expected {
			t.Fatalf("health %s = %v, want %s", key, health[key], expected)
		}
	}
	models := f.send(t, "models", f.cfg.token, nil, http.StatusOK)["models"].([]any)
	if len(models) != 1 || models[0] != "fake-model" {
		t.Fatalf("unexpected models: %v", models)
	}
	request := input("unknown model", time.Second)
	request["model"] = "unknown-model"
	if result := f.send(t, "generate", f.cfg.token, request, http.StatusBadRequest); result["code"] != "UNKNOWN_MODEL" {
		t.Fatalf("unexpected error: %v", result)
	}
	request["thinkingMode"] = "maximum"
	f.send(t, "generate", f.cfg.token, request, http.StatusBadRequest)
	assertNeverCalled(t, f, "unknown model")
}

func TestHealthReadinessInLoginMode(t *testing.T) {
	f := newFixture(t)
	f.cfg.authMode = cliLoginMode
	f.cfg.upstreamIdentity = "Test account"
	f.cfg.executable = filepath.Join(f.dir, "missing.exe")
	f.cfg.loginDir = t.TempDir()
	f.start(t)
	result := f.send(t, "health", f.cfg.token, nil, http.StatusServiceUnavailable)
	if result["readiness"] != "cli_unavailable" || result["cliVersion"] != nil {
		t.Fatalf("unexpected missing CLI result: %v", result)
	}
	requireNoError(t, os.WriteFile(f.cfg.executable, fakeCLI, 0700))
	result = f.send(t, "health", f.cfg.token, nil, http.StatusServiceUnavailable)
	if result["readiness"] != "not_logged_in" || result["cliVersion"] == nil {
		t.Fatalf("unexpected login result: %v", result)
	}
	requireNoError(t, os.WriteFile(filepath.Join(f.cfg.loginDir, "logged-in"), nil, 0600))
	result = f.send(t, "health", f.cfg.token, nil, http.StatusOK)
	if result["upstreamIdentity"] != "Test account" || result["authMode"] != cliLoginMode {
		t.Fatalf("unexpected ready result: %v", result)
	}
	f.send(t, "generate", f.cfg.token, input("login generation", 5*time.Second), http.StatusOK)
	call := waitForCall(t, f, "login generation")
	if call.Config != f.cfg.loginDir {
		t.Fatalf("unexpected Codex login directory: %s", call.Config)
	}
	for _, key := range call.Env {
		if strings.EqualFold(key, upstreamKeyEnv) {
			t.Fatal("CLI-login mode passed an upstream key")
		}
	}
	assertRemoved(t, call.Temp)
}

func TestGenerationIsolationAndTrace(t *testing.T) {
	t.Setenv("DATABASE_URL", "must-not-reach-cli")
	t.Setenv("OPENAI_API_KEY", "must-not-reach-cli")
	t.Setenv("HTTPS_PROXY", "http://proxy.example.test")
	f := newFixture(t)
	f.start(t)

	request := input("isolated", 5*time.Second)
	request["thinkingMode"] = "disabled"
	request["outputSchema"] = map[string]any{"type": "object"}
	result := f.send(t, "generate", f.cfg.token, request, http.StatusOK)
	usage := result["usage"].(map[string]any)
	trace := result["trace"].(map[string]any)
	if result["text"] != "fake answer" || usage["inputTokens"] != json.Number("12") ||
		usage["outputTokens"] != json.Number("5") || usage["cacheReadTokens"] != nil ||
		trace["promptWrappingVersion"] != nil || trace["cliVersion"] != "codex-cli 0.177.4" {
		t.Fatalf("unexpected generation result: %v", result)
	}
	call := waitForCall(t, f, "isolated")
	if call.System != "System policy" || call.Effort != "none" || call.Schema["type"] != "object" {
		t.Fatalf("unexpected CLI input: %+v", call)
	}
	allowed := map[string]bool{
		"PATH": true, "HTTP_PROXY": true, "HTTPS_PROXY": true, "ALL_PROXY": true, "NO_PROXY": true,
		"HOME": true, "CODEX_HOME": true, "TMP": true, "TMPDIR": true, "TEMP": true, upstreamKeyEnv: true,
	}
	if runtime.GOOS == "windows" {
		allowed["SYSTEMROOT"], allowed["USERPROFILE"] = true, true
	}
	seen := map[string]bool{}
	for _, env := range call.Env {
		key := strings.ToUpper(env)
		if !allowed[key] {
			t.Errorf("unexpected variable in CLI environment: %s", env)
		}
		seen[key] = true
	}
	for _, key := range []string{"PATH", "HTTPS_PROXY", "HOME", "CODEX_HOME", "TMPDIR", upstreamKeyEnv} {
		if !seen[key] {
			t.Errorf("missing CLI variable: %s", key)
		}
	}
	for _, path := range []string{call.CWD, call.Home, call.Config} {
		if filepath.Base(filepath.Dir(path)) != filepath.Base(call.Temp) {
			t.Errorf("%s is outside the temporary workspace %s", path, call.Temp)
		}
		assertRemoved(t, path)
	}
	assertRemoved(t, call.Temp)

	result = f.send(t, "generate", f.cfg.token, input("no usage", 5*time.Second), http.StatusOK)
	for key, total := range result["usage"].(map[string]any) {
		if total != nil {
			t.Errorf("invented usage for %s: %v", key, total)
		}
	}
	if second := waitForCall(t, f, "no usage"); second.Temp == call.Temp || second.Effort != "" {
		t.Fatalf("expected a fresh temporary workspace and default reasoning: %+v", second)
	}
}

func TestWrappingAndUpstreamFailures(t *testing.T) {
	f := newFixture(t)
	f.cfg.wrapPrompt = true
	f.start(t)
	result := f.send(t, "generate", f.cfg.token, input("wrapped", 5*time.Second), http.StatusOK)
	if result["trace"].(map[string]any)["promptWrappingVersion"] != "cli-prompt-wrap.codex.v1" {
		t.Fatalf("missing wrapping version: %v", result)
	}
	call := waitForCall(t, f, "<system_policy>\nSystem policy\n</system_policy>\n\n<task>\nwrapped\n</task>")
	if call.System != "" {
		t.Fatalf("wrapped call used system override too: %+v", call)
	}

	errorsFixture := newFixture(t)
	errorsFixture.start(t)
	for _, tc := range []struct {
		prompt string
		status int
		code   string
	}{
		{"rate limited", http.StatusTooManyRequests, "UPSTREAM_RATE_LIMITED"},
		{"upstream auth", http.StatusForbidden, "UPSTREAM_AUTH_FAILED"},
		{"upstream bad request", http.StatusBadRequest, "INVALID_REQUEST"},
	} {
		value := errorsFixture.send(t, "generate", errorsFixture.cfg.token, input(tc.prompt, 5*time.Second), tc.status)
		if value["code"] != tc.code || strings.Contains(fmt.Sprint(value), errorsFixture.cfg.upstreamKey) {
			t.Fatalf("unexpected upstream error: %v", value)
		}
	}
}

type completedRequest struct {
	response *http.Response
	err      error
}

func beginRequest(client *http.Client, request *http.Request) <-chan completedRequest {
	completed := make(chan completedRequest, 1)
	go func() {
		resp, err := client.Do(request)
		completed <- completedRequest{resp, err}
	}()
	return completed
}

func TestQueueCountsAgainstTimeoutAndDropsExpiredRequests(t *testing.T) {
	f := newFixture(t)
	f.start(t)
	first := beginRequest(f.http.Client(), f.request(t.Context(), "generate", f.cfg.token, input("hold", 10*time.Second)))
	waitForCall(t, f, "hold")
	f.send(t, "generate", f.cfg.token, input("queued timeout", 150*time.Millisecond), http.StatusGatewayTimeout)
	requireNoError(t, os.WriteFile(filepath.Join(f.dir, "release"), nil, 0600))
	result := <-first
	requireNoError(t, result.err)
	f.check(t, "generate", result.response, http.StatusOK)
	f.send(t, "generate", f.cfg.token, input("after timeout", 5*time.Second), http.StatusOK)
	assertNeverCalled(t, f, "queued timeout")
}

func TestDisconnectedQueuedRequestNeverStarts(t *testing.T) {
	f := newFixture(t)
	handler, err := newHandler(f.cfg)
	requireNoError(t, err)
	closed := make(chan net.Conn, 10)
	f.http = httptest.NewUnstartedServer(handler)
	f.http.Config.ConnState = func(conn net.Conn, state http.ConnState) {
		if state == http.StateClosed {
			closed <- conn
		}
	}
	f.http.Start()
	t.Cleanup(f.http.Close)

	first := beginRequest(f.http.Client(), f.request(t.Context(), "generate", f.cfg.token, input("hold", 10*time.Second)))
	waitForCall(t, f, "hold")
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	written := make(chan net.Addr, 1)
	var remote net.Addr
	ctx = httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{
		GotConn:      func(info httptrace.GotConnInfo) { remote = info.Conn.LocalAddr() },
		WroteRequest: func(httptrace.WroteRequestInfo) { written <- remote },
	})
	queued := beginRequest(f.http.Client(), f.request(ctx, "generate", f.cfg.token, input("queued canceled", 10*time.Second)))
	var addr net.Addr
	select {
	case addr = <-written:
	case <-time.After(5 * time.Second):
		t.Fatal("queued request was not sent")
	}
	cancel()
	if result := <-queued; result.err == nil {
		defer result.response.Body.Close()
		t.Fatal("client request did not disconnect")
	}
	select {
	case conn := <-closed:
		if conn.RemoteAddr().String() != addr.String() {
			t.Fatalf("unexpected closed connection: %s", conn.RemoteAddr())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("server left the disconnected request queued")
	}
	requireNoError(t, os.WriteFile(filepath.Join(f.dir, "release"), nil, 0600))
	result := <-first
	requireNoError(t, result.err)
	f.check(t, "generate", result.response, http.StatusOK)
	f.send(t, "generate", f.cfg.token, input("after disconnect", 5*time.Second), http.StatusOK)
	assertNeverCalled(t, f, "queued canceled")
}

func TestTimeoutKillsProcessTreeAndRemovesWorkspace(t *testing.T) {
	f := newFixture(t)
	f.start(t)
	running := beginRequest(f.http.Client(), f.request(t.Context(), "generate", f.cfg.token, input("tree", 2*time.Second)))
	call := waitForCall(t, f, "tree")
	var addr string
	waitUntil(t, func() bool {
		data, err := os.ReadFile(filepath.Join(f.dir, "child-addr"))
		addr = string(data)
		return err == nil && addr != ""
	})
	conn, err := net.DialTimeout("tcp4", addr, 200*time.Millisecond)
	requireNoError(t, err)
	requireNoError(t, conn.Close())

	result := <-running
	requireNoError(t, result.err)
	f.check(t, "generate", result.response, http.StatusGatewayTimeout)
	waitUntil(t, func() bool {
		conn, err := net.DialTimeout("tcp4", addr, 100*time.Millisecond)
		if err != nil {
			return true
		}
		_ = conn.Close()
		return false
	})
	assertRemoved(t, call.Temp)
	f.send(t, "generate", f.cfg.token, input("after process kill", 5*time.Second), http.StatusOK)
}

type observedCall struct {
	Prompt, System, CWD, Home, Temp, Config, Effort string
	Env                                             []string
	Schema                                          map[string]any
}

func calls(t *testing.T, f *fixture) []observedCall {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(f.dir, "calls.jsonl"))
	if os.IsNotExist(err) {
		return nil
	}
	requireNoError(t, err)
	var result []observedCall
	for line := range bytes.SplitSeq(data, []byte{'\n'}) {
		var call observedCall
		if len(line) != 0 && json.Unmarshal(line, &call) == nil {
			result = append(result, call)
		}
	}
	return result
}

func waitForCall(t *testing.T, f *fixture, prompt string) observedCall {
	t.Helper()
	var result observedCall
	waitUntil(t, func() bool {
		for _, call := range calls(t, f) {
			if strings.Contains(call.Prompt, prompt) {
				result = call
				return true
			}
		}
		return false
	})
	return result
}

func waitUntil(t *testing.T, ready func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ready() {
		if time.Now().After(deadline) {
			t.Fatal("expected observation did not arrive")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func assertNeverCalled(t *testing.T, f *fixture, prompt string) {
	t.Helper()
	for _, call := range calls(t, f) {
		if call.Prompt == prompt {
			t.Fatalf("unexpected CLI call for %q", prompt)
		}
	}
}

func assertRemoved(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("workspace path was not removed: %s (%v)", path, err)
	}
}

func requireNoError(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
