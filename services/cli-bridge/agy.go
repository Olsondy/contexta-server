package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	agyWrapVersion    = "cli-prompt-wrap.agy.v1"
	agyCleanupTimeout = 4 * time.Second
	agyHealthTTL      = time.Minute
	cancelGrace       = 2 * time.Second
)

var (
	agyVersion       = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+[a-zA-Z0-9.+-]*$`)
	sessionIDPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$`)
)

// agyPool keeps one ACP engine per concurrency slot. Each engine serves one call at a
// time because its RPC reader matches a single pending request. All engines share the
// dedicated CLI home, so the Windows conversation sweep runs only while the pool holds
// every engine.
type agyPool struct {
	cfg     config
	idle    chan *agyEngine
	engines []*agyEngine
	mu      sync.Mutex
	sweep   *time.Timer
	closed  bool
}

type agyEngine struct {
	cfg             config
	process         *rpcProcess
	printMode       bool
	pendingCleanups map[string]struct{}
	requestSweep    func()
	readyHealth     healthResponse
	healthExpiresAt time.Time
}

func newAgyPool(cfg config) *agyPool {
	size := max(cfg.concurrency, 1)
	pool := &agyPool{cfg: cfg, idle: make(chan *agyEngine, size)}
	for range size {
		engine := &agyEngine{
			cfg: cfg, printMode: cfg.agyPrint,
			pendingCleanups: make(map[string]struct{}), requestSweep: pool.scheduleSweep,
		}
		pool.engines = append(pool.engines, engine)
		pool.idle <- engine
	}
	if cfg.agyCleanupIdle > 0 {
		pool.sweepFiles()
	}
	return pool
}

func (p *agyPool) take(ctx context.Context) *agyEngine {
	select {
	case engine := <-p.idle:
		if ctx.Err() == nil {
			return engine
		}
		p.idle <- engine
	case <-ctx.Done():
	}
	return nil
}

func (p *agyPool) health(ctx context.Context) healthResponse {
	engine := p.take(ctx)
	if engine == nil {
		return healthResponse{
			metadata:  metadata{Engine: "agy", AuthMode: p.cfg.authMode, UpstreamIdentity: p.cfg.upstreamIdentity},
			Readiness: "cli_unavailable",
		}
	}
	defer func() { p.idle <- engine }()
	return engine.health(ctx)
}

func (p *agyPool) generate(ctx context.Context, req generateRequest) (generateResponse, *apiError) {
	engine := p.take(ctx)
	if engine == nil {
		return generateResponse{}, timeoutError()
	}
	defer func() { p.idle <- engine }()
	return engine.generate(ctx, req)
}

// close waits for running calls, then stops every ACP process and removes what remains.
func (p *agyPool) close() {
	p.mu.Lock()
	p.closed = true
	if p.sweep != nil {
		p.sweep.Stop()
	}
	p.mu.Unlock()
	for range p.engines {
		<-p.idle
	}
	for _, engine := range p.engines {
		engine.resetACP()
	}
	if p.cfg.agyCleanupIdle > 0 {
		removeAgyConversationFiles(p.cfg.loginDir)
	}
	for _, engine := range p.engines {
		p.idle <- engine
	}
}

// scheduleSweep (re)starts the idle countdown before the Windows conversation sweep.
func (p *agyPool) scheduleSweep() {
	if p.cfg.agyCleanupIdle <= 0 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return
	}
	if p.sweep != nil {
		p.sweep.Stop()
	}
	p.sweep = time.AfterFunc(p.cfg.agyCleanupIdle, p.sweepWhenIdle)
}

// sweepWhenIdle removes conversation files only after stopping every ACP process, because
// Windows keeps an open conversation database locked and the sweep removes all of them.
func (p *agyPool) sweepWhenIdle() {
	held := make([]*agyEngine, 0, len(p.engines))
	defer func() {
		for _, engine := range held {
			p.idle <- engine
		}
	}()
	for range p.engines {
		select {
		case engine := <-p.idle:
			held = append(held, engine)
		default:
			p.scheduleSweep()
			return
		}
	}
	for _, engine := range held {
		engine.stopACP()
	}
	p.sweepFiles()
}

func (p *agyPool) sweepFiles() {
	if !removeAgyConversationFiles(p.cfg.loginDir) {
		p.scheduleSweep()
	}
}

func (e *agyEngine) resetACP() {
	e.stopACP()
	if e.cfg.agyCleanupIdle > 0 {
		e.requestSweep()
		return
	}
	if len(e.pendingCleanups) == 0 {
		return
	}
	binary, err := findExecutable(e.cfg.executable)
	if err != nil {
		log.Printf("Antigravity conversation cleanup could not locate the CLI (%v)", err)
		return
	}
	work, err := e.workspace()
	if err != nil {
		log.Printf("Antigravity conversation cleanup could not create a workspace (%v)", err)
		return
	}
	defer work.close()
	ctx, cancel := context.WithTimeout(context.Background(), agyCleanupTimeout)
	defer cancel()
	e.retryConversationCleanup(ctx, work, binary)
}

func (e *agyEngine) stopACP() {
	if e.process != nil {
		e.process.close()
		e.process = nil
		e.healthExpiresAt = time.Time{}
	}
}

func (e *agyEngine) workspace() (workspace, error) {
	work, err := newWorkspace("contexta-agy-")
	if err != nil {
		return workspace{}, err
	}
	work.env = cliEnv(e.cfg.loginDir, work.root)
	return work, nil
}

func (e *agyEngine) identity(ctx context.Context, work workspace) (metadata, string) {
	result := metadata{Engine: "agy", AuthMode: e.cfg.authMode, UpstreamIdentity: e.cfg.upstreamIdentity}
	binary, err := findExecutable(e.cfg.executable)
	if err != nil {
		return result, ""
	}
	output, err := runAgyCommand(ctx, work, binary, []string{"--version"}, "")
	version := strings.TrimSpace(string(output.stdout))
	if err != nil || !agyVersion.MatchString(version) {
		return result, ""
	}
	result.CLIVersion = &version
	return result, binary
}

func (e *agyEngine) health(ctx context.Context) healthResponse {
	result := healthResponse{
		metadata:  metadata{Engine: "agy", AuthMode: e.cfg.authMode, UpstreamIdentity: e.cfg.upstreamIdentity},
		Readiness: "cli_unavailable",
	}
	if e.process != nil {
		select {
		case <-e.process.stopped:
			e.resetACP()
		default:
		}
	}
	if time.Now().Before(e.healthExpiresAt) {
		return e.readyHealth
	}
	work, err := e.workspace()
	if err != nil {
		return result
	}
	defer work.close()
	identity, binary := e.identity(ctx, work)
	result.metadata = identity
	if binary == "" {
		return result
	}
	out, err := runAgyCommand(ctx, work, binary, []string{"models"}, "")
	if err != nil {
		detail := strings.ToLower(string(out.stderr) + string(out.stdout))
		switch {
		case strings.Contains(detail, "sign in"), strings.Contains(detail, "not logged in"),
			strings.Contains(detail, "authentication required"):
			result.Readiness = "not_logged_in"
		case strings.Contains(detail, "403"), strings.Contains(detail, "permission denied"):
			result.Readiness = "upstream_refused"
		}
		return result
	}
	e.ensureACP(ctx, binary)
	if ctx.Err() != nil {
		return result
	}
	result.Readiness = "ready"
	result.Mode = "acp"
	if e.process == nil {
		result.Mode = "print"
	}
	e.readyHealth = result
	e.healthExpiresAt = time.Now().Add(agyHealthTTL)
	return result
}

func (e *agyEngine) ensureACP(ctx context.Context, binary string) {
	if e.printMode || ctx.Err() != nil {
		return
	}
	if e.process != nil {
		select {
		case <-e.process.stopped:
			e.resetACP()
		default:
			return
		}
	}
	work, err := e.workspace()
	if err != nil {
		return
	}
	args := []string{"acp", "--disable-telemetry", "--include-default-customizations=false", "--sandbox",
		"--log-file", filepath.Join(work.root, "agy.log")}
	process, err := startAgyRPC(binary, args, work)
	if err != nil {
		work.close()
		return
	}
	probe, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	var ready struct {
		ProtocolVersion   int `json:"protocolVersion"`
		AgentCapabilities struct {
			SessionCapabilities struct {
				Close *struct{} `json:"close"`
			} `json:"sessionCapabilities"`
		} `json:"agentCapabilities"`
	}
	err = process.call(probe, "initialize", map[string]any{
		"protocolVersion":    1,
		"clientCapabilities": map[string]any{},
		"clientInfo":         map[string]string{"name": "contexta-cli-bridge", "version": "1"},
	}, &ready, process.denyAgentRequest)
	if err != nil || ready.ProtocolVersion != 1 || ready.AgentCapabilities.SessionCapabilities.Close == nil {
		process.close()
		return
	}
	e.process = process
	e.healthExpiresAt = time.Time{}
}

func (p *rpcProcess) denyAgentRequest(ctx context.Context, event rpcMessage) error {
	if len(event.ID) == 0 || string(event.ID) == "null" {
		return nil
	}
	if event.Method == "session/request_permission" {
		return p.send(ctx, map[string]any{
			"id": event.ID, "result": map[string]any{"outcome": map[string]string{"outcome": "cancelled"}},
		})
	}
	return p.send(ctx, map[string]any{
		"id": event.ID, "error": map[string]any{"code": -32601, "message": "Client operation unavailable"},
	})
}

func (e *agyEngine) generate(ctx context.Context, req generateRequest) (generateResponse, *apiError) {
	work, err := e.workspace()
	if err != nil {
		return generateResponse{}, internalError()
	}
	defer work.close()
	identity, binary := e.identity(ctx, work)
	if ctx.Err() != nil {
		return generateResponse{}, timeoutError()
	}
	if binary == "" {
		e.healthExpiresAt = time.Time{}
		return generateResponse{}, failure(http.StatusServiceUnavailable, "CLI_UNAVAILABLE", "Could not run the Antigravity CLI")
	}
	e.ensureACP(ctx, binary)
	if ctx.Err() != nil {
		return generateResponse{}, timeoutError()
	}
	prompt := textOnly + "\n\n<system_policy>\n" + req.System + "\n</system_policy>\n\n<task>\n" + req.Prompt + "\n</task>"
	version := agyWrapVersion
	var response generateResponse
	var callErr *apiError
	if e.process != nil {
		if len(req.OutputSchema) != 0 {
			prompt += "\n\nReturn JSON matching this schema:\n" + string(req.OutputSchema)
		}
		response, callErr = e.runACP(ctx, work, binary, req, prompt)
	} else {
		response, callErr = e.runPrint(ctx, work, binary, req, prompt)
	}
	response.Trace = trace{metadata: identity, PromptWrappingVersion: &version}
	if callErr != nil && callErr.Code == "NOT_LOGGED_IN" {
		e.healthExpiresAt = time.Time{}
	}
	return response, callErr
}

type agySession struct {
	ID     string `json:"sessionId"`
	Models struct {
		Current string `json:"currentModelId"`
	} `json:"models"`
	Options []struct {
		ID       string `json:"id"`
		Category string `json:"category"`
		Options  []struct {
			Value string `json:"value"`
		} `json:"options"`
	} `json:"configOptions"`
}

type agyTurn struct {
	StopReason string `json:"stopReason"`
	Usage      struct {
		Input    *int64 `json:"inputTokens"`
		Output   *int64 `json:"outputTokens"`
		Cached   *int64 `json:"cachedReadTokens"`
		Thinking *int64 `json:"thoughtTokens"`
	} `json:"usage"`
}

func (e *agyEngine) runACP(ctx context.Context, work workspace, binary string, req generateRequest, prompt string) (generateResponse, *apiError) {
	process := e.process
	var session agySession
	err := process.call(ctx, "session/new", map[string]any{"cwd": work.cwd, "mcpServers": []any{}}, &session, process.denyAgentRequest)
	if err != nil || !sessionIDPattern.MatchString(session.ID) {
		e.resetACP()
		return generateResponse{}, agyFailure(ctx, err)
	}
	params := map[string]string{"sessionId": session.ID}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), cancelGrace)
		defer cancel()
		if e.process != nil && e.process.call(cleanup, "session/close", params, nil, process.denyAgentRequest) != nil {
			e.stopACP()
		}
		e.cleanConversation(work, binary, session.ID)
	}()
	if session.Models.Current != req.Model {
		err = process.call(ctx, "session/set_model", map[string]string{"sessionId": session.ID, "modelId": req.Model}, nil, process.denyAgentRequest)
		if err != nil {
			return generateResponse{}, agyFailure(ctx, err)
		}
	}
	if req.ThinkingMode == "disabled" {
		configID := session.noThinkingOption()
		if configID == "" {
			return generateResponse{}, failure(http.StatusBadRequest, "INVALID_REQUEST", "This agy model does not support disabled thinking")
		}
		err = process.call(ctx, "session/set_config_option", map[string]string{"sessionId": session.ID, "configId": configID, "value": "none"}, nil, process.denyAgentRequest)
		if err != nil {
			return generateResponse{}, agyFailure(ctx, err)
		}
	}
	var text strings.Builder
	collect := func(ctx context.Context, message rpcMessage) error {
		if message.Method == "session/update" {
			var update struct {
				SessionID string `json:"sessionId"`
				Update    struct {
					Kind    string                      `json:"sessionUpdate"`
					Content struct{ Type, Text string } `json:"content"`
				} `json:"update"`
			}
			if json.Unmarshal(message.Params, &update) == nil && update.SessionID == session.ID &&
				update.Update.Kind == "agent_message_chunk" && update.Update.Content.Type == "text" {
				if text.Len()+len(update.Update.Content.Text) > maxCLIOutput {
					return errors.New("agy response too large")
				}
				text.WriteString(update.Update.Content.Text)
			}
		}
		return process.denyAgentRequest(ctx, message)
	}
	id, err := process.request(ctx, "session/prompt", map[string]any{
		"sessionId": session.ID, "prompt": []map[string]string{{"type": "text", "text": prompt}},
	})
	var turn agyTurn
	if err == nil {
		err = process.receive(ctx, id, &turn, collect)
	}
	if ctx.Err() != nil {
		grace, cancel := context.WithTimeout(context.Background(), cancelGrace)
		defer cancel()
		if process.send(grace, map[string]any{"method": "session/cancel", "params": params}) != nil ||
			process.receive(grace, id, &turn, process.denyAgentRequest) != nil {
			e.stopACP()
		}
		return generateResponse{}, timeoutError()
	}
	if err != nil || strings.TrimSpace(text.String()) == "" || turn.StopReason != "end_turn" {
		return generateResponse{}, agyFailure(ctx, err)
	}
	return generateResponse{Text: text.String(), Usage: usage{turn.Usage.Input, turn.Usage.Output, turn.Usage.Cached, turn.Usage.Thinking}, mode: "acp"}, nil
}

func (s agySession) noThinkingOption() string {
	for _, option := range s.Options {
		if option.Category == "thought_level" {
			for _, choice := range option.Options {
				if choice.Value == "none" {
					return option.ID
				}
			}
		}
	}
	return ""
}

func (e *agyEngine) cleanConversation(work workspace, binary, id string) {
	if e.cfg.agyCleanupIdle > 0 {
		e.requestSweep()
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), agyCleanupTimeout)
	defer cancel()
	e.retryConversationCleanup(ctx, work, binary)
	validID := sessionIDPattern.MatchString(id)
	if len(e.pendingCleanups) != 0 && e.process != nil {
		// A closed session's database can stay locked until the ACP process exits.
		e.stopACP()
		if validID {
			e.pendingCleanups[id] = struct{}{}
		}
		e.retryConversationCleanup(ctx, work, binary)
		return
	}
	if validID && !removeAgyConversation(ctx, work, binary, id) {
		e.pendingCleanups[id] = struct{}{}
	}
}

func (e *agyEngine) retryConversationCleanup(ctx context.Context, work workspace, binary string) {
	for id := range e.pendingCleanups {
		if ctx.Err() != nil {
			return
		}
		if removeAgyConversation(ctx, work, binary, id) {
			delete(e.pendingCleanups, id)
		}
	}
}

func removeAgyConversation(ctx context.Context, work workspace, binary, id string) bool {
	output, err := runAgyCommand(ctx, work, binary, []string{"conversations", "clean", "--yes", id}, "")
	if err == nil {
		return true
	}
	// CLI output can contain conversation data. Log only recognized causes.
	detail := strings.ToLower(string(output.stderr) + "\n" + string(output.stdout))
	switch {
	case strings.Contains(detail, "ebusy"), strings.Contains(detail, "sharing violation"),
		strings.Contains(detail, "being used by another process"), strings.Contains(detail, "database is locked"):
		log.Printf("Antigravity conversation cleanup failed (file is locked, %v)", err)
	case strings.Contains(detail, "access is denied"), strings.Contains(detail, "permission denied"):
		log.Printf("Antigravity conversation cleanup failed (permission denied, %v)", err)
	default:
		log.Printf("Antigravity conversation cleanup failed (%v)", err)
	}
	return false
}

func (e *agyEngine) runPrint(ctx context.Context, work workspace, binary string, req generateRequest, prompt string) (generateResponse, *apiError) {
	args := []string{"--model", req.Model, "--sandbox", "--settings", `{"toolPermission":"strict","permissions":{"deny":["*"]}}`,
		"--disable-slash-commands", "--output-format", "json", "--log-file", filepath.Join(work.root, "agy.log")}
	if req.ThinkingMode == "disabled" {
		args = append(args, "--effort", "none")
	}
	if len(req.OutputSchema) != 0 {
		schema := filepath.Join(work.root, "output-schema.json")
		if err := os.WriteFile(schema, req.OutputSchema, 0600); err != nil {
			return generateResponse{}, internalError()
		}
		args = append(args, "--json-schema", schema)
	}
	output, err := runAgyCommand(ctx, work, binary, append(args, "-p="+prompt), "")
	var result struct {
		ID     string `json:"conversation_id"`
		Status string `json:"status"`
		Text   string `json:"response"`
		Usage  struct {
			Input    *int64 `json:"input_tokens"`
			Output   *int64 `json:"output_tokens"`
			Cached   *int64 `json:"cache_read_tokens"`
			Thinking *int64 `json:"thinking_tokens"`
		} `json:"usage"`
	}
	parseErr := json.Unmarshal(output.stdout, &result)
	e.cleanConversation(work, binary, result.ID)
	if err != nil {
		return generateResponse{}, agyFailure(ctx, errors.New(string(output.stderr)))
	}
	if parseErr != nil || result.Status != "SUCCESS" || strings.TrimSpace(result.Text) == "" {
		return generateResponse{}, agyFailure(ctx, nil)
	}
	return generateResponse{Text: result.Text, Usage: usage{result.Usage.Input, result.Usage.Output, result.Usage.Cached, result.Usage.Thinking}, mode: "print"}, nil
}

func agyFailure(ctx context.Context, err error) *apiError {
	if ctx.Err() != nil {
		return timeoutError()
	}
	if err != nil {
		text := strings.ToLower(err.Error())
		if strings.Contains(text, "authentication required") || strings.Contains(text, "sign in") {
			return failure(http.StatusServiceUnavailable, "NOT_LOGGED_IN", "Antigravity is not logged in")
		}
		var protocol *rpcError
		if errors.As(err, &protocol) && protocol.Code == -32602 {
			return failure(http.StatusBadRequest, "INVALID_REQUEST", "Antigravity rejected the request")
		}
		return upstreamError(text, "")
	}
	return upstreamError("", "")
}

// agy tries the native keychain before the file store. Blocking this helper
// only inside the CLI process tree forces the headless file fallback on macOS.
func agyInvocation(binary string, args []string) (string, []string) {
	if runtime.GOOS != "darwin" {
		return binary, args
	}
	profile := `(version 1) (allow default) (deny process-exec (literal "/usr/bin/security"))`
	return "/usr/bin/sandbox-exec", append([]string{"-p", profile, binary}, args...)
}

func runAgyCommand(ctx context.Context, work workspace, binary string, args []string, input string) (commandOutput, error) {
	executable, arguments := agyInvocation(binary, args)
	return runCommand(ctx, work.cwd, work.env, executable, arguments, input)
}

func startAgyRPC(binary string, args []string, work workspace) (*rpcProcess, error) {
	executable, arguments := agyInvocation(binary, args)
	return startRPC(executable, arguments, work)
}
