package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"time"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

const (
	contractURL    = "https://contexta.invalid/cli-bridge/contract.json"
	maxRequestSize = 1 << 20
	probeTimeout   = 25 * time.Second

	// Version 1 callers send no version header and reject response fields they do not know,
	// so fields added since then are returned only to callers that ask for version 2.
	contractVersionHeader = "Contexta-Bridge-Version"
	contractVersion       = "2"
)

// codexThinkingLevels are the levels a caller can choose. agy carries the level in its model IDs.
var codexThinkingLevels = []string{"low", "medium", "high"}

//go:embed contract.json
var contractJSON []byte

type endpoint struct {
	Method    string            `json:"method"`
	Path      string            `json:"path"`
	Request   string            `json:"request"`
	Responses map[string]string `json:"responses"`
}

type contract struct {
	Endpoints       map[string]endpoint `json:"x-endpoints"`
	CommonResponses map[string]string   `json:"x-common-responses"`
}

func loadContract() (contract, *jsonschema.Compiler, error) {
	var doc contract
	if err := json.Unmarshal(contractJSON, &doc); err != nil {
		return doc, nil, err
	}
	schema, err := jsonschema.UnmarshalJSON(bytes.NewReader(contractJSON))
	if err != nil {
		return doc, nil, err
	}
	compiler := jsonschema.NewCompiler()
	if err := compiler.AddResource(contractURL, schema); err != nil {
		return doc, nil, err
	}
	return doc, compiler, nil
}

type apiError struct {
	status  int
	Code    string `json:"code"`
	Message string `json:"message"`
}

func failure(status int, code, message string) *apiError {
	return &apiError{status: status, Code: code, Message: message}
}

func timeoutError() *apiError {
	return failure(http.StatusGatewayTimeout, "TIMEOUT", "The call exceeded its end-to-end deadline")
}

func internalError() *apiError {
	return failure(http.StatusInternalServerError, "INTERNAL_ERROR", "The Bridge could not process the call")
}

func invalidRequest() *apiError {
	return failure(http.StatusBadRequest, "INVALID_REQUEST", "The request does not match the Bridge contract")
}

func (err *apiError) write(w http.ResponseWriter) {
	writeJSON(w, err.status, err)
}

type generationEngine interface {
	health(context.Context) healthResponse
	generate(context.Context, generateRequest) (generateResponse, *apiError)
	close()
}

type bridgeHandler struct {
	http.Handler
	engine generationEngine
}

func (h *bridgeHandler) Close() { h.engine.close() }

func newHandler(cfg config) (*bridgeHandler, error) {
	schema, compiler, err := loadContract()
	if err != nil {
		return nil, err
	}
	requestSchema, err := compiler.Compile(contractURL + schema.Endpoints["generate"].Request)
	if err != nil {
		return nil, err
	}
	modelSchema, err := compiler.Compile(contractURL + "#/$defs/models")
	if err != nil {
		return nil, err
	}
	modelIDs := make([]any, len(cfg.models))
	for i, id := range cfg.models {
		modelIDs[i] = id
	}
	if err := modelSchema.Validate(map[string]any{"models": modelIDs}); err != nil {
		return nil, errors.New("CLI_BRIDGE_MODELS must contain distinct, valid model IDs")
	}

	var engine generationEngine = newCodexAppPool(cfg)
	if cfg.engine == "agy" {
		engine = newAgyPool(cfg)
	}
	thinkingLevels := codexThinkingLevels
	if cfg.engine == "agy" {
		thinkingLevels = nil
	}
	s := &bridge{
		engine: engine,
		models: cfg.models,
		slots:  make(chan struct{}, cfg.concurrency),
		token:  sha256.Sum256([]byte("Bearer " + cfg.token)),
		schema: requestSchema,

		thinkingLevels: thinkingLevels,
	}
	type route struct {
		method string
		handle http.HandlerFunc
	}
	routes := make(map[string]route)
	for name, handle := range map[string]http.HandlerFunc{"health": s.health, "models": s.listModels, "generate": s.generate} {
		spec, ok := schema.Endpoints[name]
		if !ok || spec.Path == "" || spec.Method == "" {
			return nil, fmt.Errorf("missing %s endpoint in the Bridge contract", name)
		}
		routes[spec.Path] = route{spec.Method, handle}
	}

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set(contractVersionHeader, contractVersion)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		provided := sha256.Sum256([]byte(r.Header.Get("Authorization")))
		if subtle.ConstantTimeCompare(s.token[:], provided[:]) != 1 {
			w.Header().Set("WWW-Authenticate", "Bearer")
			failure(http.StatusUnauthorized, "UNAUTHORIZED", "A valid Bridge bearer token is required").write(w)
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			invalidRequest().write(w)
			return
		}
		route, ok := routes[r.URL.Path]
		if !ok {
			failure(http.StatusNotFound, "NOT_FOUND", "Unknown Bridge endpoint").write(w)
			return
		}
		if r.Method != route.method {
			w.Header().Set("Allow", route.method)
			failure(http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "Unsupported method for this endpoint").write(w)
			return
		}
		route.handle(w, r)
	})
	return &bridgeHandler{Handler: handler, engine: engine}, nil
}

type bridge struct {
	engine generationEngine
	models []string
	slots  chan struct{}
	token  [sha256.Size]byte
	schema *jsonschema.Schema

	thinkingLevels []string
}

func acceptsVersion2(r *http.Request) bool {
	return r.Header.Get(contractVersionHeader) == contractVersion
}

func (s *bridge) health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), probeTimeout)
	defer cancel()
	response := s.engine.health(ctx)
	body := struct {
		healthResponse
		ThinkingLevels []string `json:"thinkingLevels,omitempty"`
	}{healthResponse: response}
	if acceptsVersion2(r) {
		body.ThinkingLevels = s.thinkingLevels
	}
	status := http.StatusOK
	if response.Readiness != "ready" {
		status = http.StatusServiceUnavailable
	}
	writeJSON(w, status, body)
}

func (s *bridge) listModels(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string][]string{"models": s.models})
}

func (s *bridge) generate(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxRequestSize))
	if err != nil {
		var sizeErr *http.MaxBytesError
		if errors.As(err, &sizeErr) {
			failure(http.StatusRequestEntityTooLarge, "REQUEST_TOO_LARGE", "The Bridge request body is too large").write(w)
			return
		}
		invalidRequest().write(w)
		return
	}
	value, err := jsonschema.UnmarshalJSON(bytes.NewReader(body))
	if err != nil || s.schema.Validate(value) != nil {
		invalidRequest().write(w)
		return
	}
	var request generateRequest
	if json.Unmarshal(body, &request) != nil {
		invalidRequest().write(w)
		return
	}
	known := false
	for _, model := range s.models {
		if model == request.Model {
			known = true
			break
		}
	}
	if !known {
		failure(http.StatusBadRequest, "UNKNOWN_MODEL", "The model is outside the Bridge model list").write(w)
		return
	}
	if slices.Contains(codexThinkingLevels, request.ThinkingMode) && !slices.Contains(s.thinkingLevels, request.ThinkingMode) {
		failure(http.StatusBadRequest, "UNSUPPORTED_THINKING_LEVEL", "This engine sets the thinking level through the model ID").write(w)
		return
	}

	ctx, cancel := context.WithDeadline(r.Context(), start.Add(time.Duration(request.TimeoutMs)*time.Millisecond))
	defer cancel()
	select {
	case s.slots <- struct{}{}:
		defer func() { <-s.slots }()
	case <-ctx.Done():
		timeoutError().write(w)
		return
	}
	// A slot and cancellation can become ready together.
	if ctx.Err() != nil {
		timeoutError().write(w)
		return
	}
	response, callErr := s.engine.generate(ctx, request)
	if ctx.Err() != nil {
		timeoutError().write(w)
		return
	}
	if callErr != nil {
		callErr.write(w)
		return
	}
	if !acceptsVersion2(r) {
		response.Usage.ReasoningTokens = nil
	}
	writeJSON(w, http.StatusOK, response)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	// A caller may disconnect while the result is being written.
	_ = json.NewEncoder(w).Encode(body)
}
