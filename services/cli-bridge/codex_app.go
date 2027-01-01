package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"strings"
	"time"
)

type codexAppEngine struct {
	exec     codexEngine
	gate     chan struct{}
	process  *rpcProcess
	execOnly bool
}

func newCodexAppEngine(cfg config) *codexAppEngine {
	return &codexAppEngine{exec: codexEngine{cfg}, gate: make(chan struct{}, 1), execOnly: cfg.codexExec || cfg.wrapPrompt}
}

func (e *codexAppEngine) acquire(ctx context.Context) bool {
	select {
	case e.gate <- struct{}{}:
		if ctx.Err() == nil {
			return true
		}
		<-e.gate
	case <-ctx.Done():
	}
	return false
}

func (e *codexAppEngine) close() {
	e.gate <- struct{}{}
	defer func() { <-e.gate }()
	e.reset()
}

func (e *codexAppEngine) reset() {
	if e.process != nil {
		e.process.close()
		e.process = nil
	}
}

func (e *codexAppEngine) health(ctx context.Context) healthResponse {
	if !e.acquire(ctx) {
		return e.exec.unreadyHealth()
	}
	defer func() { <-e.gate }()
	result := e.exec.health(ctx)
	if result.Readiness == "ready" {
		e.ensure(ctx)
		if e.process != nil {
			result.Mode = "app-server"
		}
	}
	return result
}

func (e *codexAppEngine) ensure(ctx context.Context) {
	if e.execOnly || ctx.Err() != nil {
		return
	}
	if e.process != nil {
		select {
		case <-e.process.stopped:
			e.reset()
		default:
			return
		}
	}
	binary, err := findExecutable(e.exec.cfg.executable)
	if err != nil {
		return
	}
	work, err := e.exec.newWorkspace()
	if err != nil {
		return
	}
	args := append([]string{"app-server", "--stdio"}, codexSafetyArgs()...)
	args = append(args, e.exec.providerArgs()...)
	args = append(args, "-c", `thread_unload_delay_secs=1`, "-c", `sandbox_mode="read-only"`,
		"-c", "log_dir="+tomlString(work.root), "-c", "sqlite_home="+tomlString(work.root))
	if e.exec.cfg.authMode == cliLoginMode {
		args = append(args, "-c", `cli_auth_credentials_store="file"`)
	}
	p, err := startRPC(binary, args, work)
	if err != nil {
		work.close()
		return
	}
	p.omitRPCVersion = true
	probe, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	var handshake struct {
		UserAgent string `json:"userAgent"`
	}
	err = p.call(probe, "initialize", map[string]any{
		"clientInfo":   map[string]string{"name": "contexta-cli-bridge", "version": "1"},
		"capabilities": map[string]bool{"experimentalApi": true},
	}, &handshake, p.denyAgentRequest)
	if err != nil || handshake.UserAgent == "" ||
		p.send(probe, map[string]any{"method": "initialized"}) != nil {
		p.close()
		return
	}
	e.process = p
}

func (e *codexAppEngine) generate(ctx context.Context, req generateRequest) (generateResponse, *apiError) {
	if !e.acquire(ctx) {
		return generateResponse{}, timeoutError()
	}
	e.ensure(ctx)
	defer func() { <-e.gate }()
	if ctx.Err() != nil {
		return generateResponse{}, timeoutError()
	}
	if e.process == nil || strings.TrimSpace(req.System) == "" {
		return e.exec.generate(ctx, req)
	}
	work, err := e.exec.newWorkspace()
	if err != nil {
		return generateResponse{}, internalError()
	}
	defer work.close()
	binary, health := e.exec.probe(ctx, work, e.exec.unreadyHealth())
	if ctx.Err() != nil {
		return generateResponse{}, timeoutError()
	}
	if binary == "" {
		e.reset()
		return e.exec.generate(ctx, req)
	}
	response, callErr, fallback := e.runThread(ctx, work, req)
	if fallback {
		return e.exec.generate(ctx, req)
	}
	response.Trace = trace{metadata: health.metadata}
	response.mode = "app-server"
	return response, callErr
}

type appTurn struct {
	ThreadID string `json:"threadId"`
	Turn     struct {
		ID     string `json:"id"`
		Status string `json:"status"`
		Error  *struct {
			Message string `json:"message"`
		} `json:"error"`
	} `json:"turn"`
}

func (e *codexAppEngine) runThread(ctx context.Context, work workspace, req generateRequest) (generateResponse, *apiError, bool) {
	p := e.process
	var thread struct {
		Thread struct {
			ID        string
			Ephemeral bool
		} `json:"thread"`
	}
	start := map[string]any{
		"model": req.Model, "cwd": work.cwd, "sandbox": "read-only", "approvalPolicy": "never", "ephemeral": true,
		"baseInstructions": req.System, "developerInstructions": textOnly,
	}
	err := p.call(ctx, "thread/start", start, &thread, p.denyAgentRequest)
	if err != nil || thread.Thread.ID == "" || !thread.Thread.Ephemeral {
		e.reset()
		if ctx.Err() != nil {
			return generateResponse{}, timeoutError(), false
		}
		return generateResponse{}, nil, true
	}
	defer e.finishThread(thread.Thread.ID)
	params := map[string]any{
		"threadId": thread.Thread.ID,
		"input":    []map[string]any{{"type": "text", "text": req.Prompt, "text_elements": []any{}}},
	}
	if effort := req.codexEffort(); effort != "" {
		params["effort"] = effort
	}
	if len(req.OutputSchema) != 0 {
		params["outputSchema"] = req.OutputSchema
	}
	var turn appTurn
	observed := codexAppResult{threadID: thread.Thread.ID}
	collect := func(ctx context.Context, msg rpcMessage) error {
		observed.collect(msg)
		return p.denyAgentRequest(ctx, msg)
	}
	if err := p.call(ctx, "turn/start", params, &turn, collect); err != nil || turn.Turn.ID == "" {
		if ctx.Err() != nil {
			e.reset()
			return generateResponse{}, timeoutError(), false
		}
		return generateResponse{}, appUpstreamError(err), false
	}
	err = p.waitEvent(ctx, observed.done, collect)
	if ctx.Err() != nil {
		grace, cancel := context.WithTimeout(context.Background(), cancelGrace)
		defer cancel()
		err = p.call(grace, "turn/interrupt", map[string]string{"threadId": thread.Thread.ID, "turnId": turn.Turn.ID}, nil, collect)
		if !observed.done() && (err != nil || p.waitEvent(grace, observed.done, collect) != nil) {
			e.reset()
		}
		return generateResponse{}, timeoutError(), false
	}
	if err != nil {
		e.reset()
		return generateResponse{}, appUpstreamError(err), false
	}
	if observed.turn.Turn.Error != nil {
		return generateResponse{}, appUpstreamError(errors.New(observed.turn.Turn.Error.Message)), false
	}
	if observed.turn.Turn.Status != "completed" || strings.TrimSpace(observed.text) == "" {
		return generateResponse{}, upstreamError("", ""), false
	}
	return generateResponse{Text: observed.text, Usage: observed.usage}, nil, false
}

func (e *codexAppEngine) finishThread(id string) {
	p := e.process
	if p == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	closed := false
	observe := func(ctx context.Context, msg rpcMessage) error {
		var params struct {
			ThreadID string `json:"threadId"`
		}
		if msg.Method == "thread/closed" && json.Unmarshal(msg.Params, &params) == nil && params.ThreadID == id {
			closed = true
		}
		return p.denyAgentRequest(ctx, msg)
	}
	var result struct {
		Status string `json:"status"`
	}
	err := p.call(ctx, "thread/unsubscribe", map[string]string{"threadId": id}, &result, observe)
	if err != nil || (result.Status != "notLoaded" && p.waitEvent(ctx, func() bool { return closed }, observe) != nil) {
		log.Print("Codex app-server did not confirm thread closure; restarting")
		e.reset()
	}
}

type codexAppResult struct {
	threadID string
	text     string
	usage    usage
	turn     appTurn
}

func (r *codexAppResult) done() bool { return r.turn.Turn.ID != "" }

func (r *codexAppResult) collect(msg rpcMessage) {
	switch msg.Method {
	case "item/completed":
		var params struct {
			ThreadID string
			Item     struct{ Type, Text, Phase string }
		}
		if json.Unmarshal(msg.Params, &params) == nil && params.ThreadID == r.threadID &&
			params.Item.Type == "agentMessage" && params.Item.Phase != "commentary" {
			r.text = params.Item.Text
		}
	case "thread/tokenUsage/updated":
		var params struct {
			ThreadID   string
			TokenUsage struct {
				Total struct{ InputTokens, OutputTokens, CachedInputTokens, ReasoningOutputTokens *int64 }
			}
		}
		if json.Unmarshal(msg.Params, &params) == nil && params.ThreadID == r.threadID {
			total := params.TokenUsage.Total
			r.usage = usage{total.InputTokens, total.OutputTokens, total.CachedInputTokens, total.ReasoningOutputTokens}
		}
	case "turn/completed":
		var completed appTurn
		if json.Unmarshal(msg.Params, &completed) == nil && completed.ThreadID == r.threadID {
			r.turn = completed
		}
	}
}

func appUpstreamError(err error) *apiError {
	if err == nil {
		return upstreamError("", "")
	}
	return upstreamError(err.Error(), "")
}

// codexAppPool keeps one app-server engine per concurrency slot. Each engine serves one
// call at a time because its RPC reader matches a single pending request.
type codexAppPool struct {
	idle    chan *codexAppEngine
	engines []*codexAppEngine
}

func newCodexAppPool(cfg config) *codexAppPool {
	size := max(cfg.concurrency, 1)
	pool := &codexAppPool{idle: make(chan *codexAppEngine, size)}
	for range size {
		engine := newCodexAppEngine(cfg)
		pool.engines = append(pool.engines, engine)
		pool.idle <- engine
	}
	return pool
}

func (p *codexAppPool) take(ctx context.Context) *codexAppEngine {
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

func (p *codexAppPool) health(ctx context.Context) healthResponse {
	engine := p.take(ctx)
	if engine == nil {
		return p.engines[0].exec.unreadyHealth()
	}
	defer func() { p.idle <- engine }()
	return engine.health(ctx)
}

func (p *codexAppPool) generate(ctx context.Context, req generateRequest) (generateResponse, *apiError) {
	engine := p.take(ctx)
	if engine == nil {
		return generateResponse{}, timeoutError()
	}
	defer func() { p.idle <- engine }()
	return engine.generate(ctx, req)
}

func (p *codexAppPool) close() {
	for _, engine := range p.engines {
		engine.close()
	}
}
