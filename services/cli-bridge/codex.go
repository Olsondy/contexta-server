package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const (
	upstreamKeyEnv = "CONTEXTA_CODEX_API_KEY"
	wrapVersion    = "cli-prompt-wrap.codex.v1"
	textOnly       = "这是一次纯文本内容生成任务。不要运行任何命令，不要读取或修改任何文件，直接在最终回复中给出结果。"
)

type generateRequest struct {
	System       string          `json:"system"`
	Prompt       string          `json:"prompt"`
	Model        string          `json:"model"`
	TimeoutMs    float64         `json:"timeoutMs"`
	ThinkingMode string          `json:"thinkingMode"`
	OutputSchema json.RawMessage `json:"outputSchema"`
}

// codexEffort is empty when Codex should use the model's default effort.
func (r generateRequest) codexEffort() string {
	switch r.ThinkingMode {
	case "default":
		return ""
	case "disabled":
		return "none"
	default:
		return r.ThinkingMode
	}
}

type usage struct {
	InputTokens     *int64 `json:"inputTokens"`
	OutputTokens    *int64 `json:"outputTokens"`
	CacheReadTokens *int64 `json:"cacheReadTokens"`
	// Omitted when the CLI does not report it, and for callers on contract version 1.
	ReasoningTokens *int64 `json:"reasoningTokens,omitempty"`
}

type metadata struct {
	Engine           string  `json:"engine"`
	CLIVersion       *string `json:"cliVersion"`
	AuthMode         string  `json:"authMode"`
	UpstreamIdentity string  `json:"upstreamIdentity"`
}

type healthResponse struct {
	metadata
	Readiness string `json:"readiness"`
	Mode      string `json:"mode,omitempty"`
}

type trace struct {
	metadata
	PromptWrappingVersion *string `json:"promptWrappingVersion"`
}

type generateResponse struct {
	Text  string `json:"text"`
	Usage usage  `json:"usage"`
	Trace trace  `json:"trace"`
	mode  string
}

type codexEngine struct {
	cfg config
}

func (e codexEngine) close() {}

func (e codexEngine) unreadyHealth() healthResponse {
	return healthResponse{
		metadata: metadata{
			Engine:           "codex",
			AuthMode:         e.cfg.authMode,
			UpstreamIdentity: e.cfg.upstreamIdentity,
		},
		Readiness: "cli_unavailable",
		Mode:      "exec",
	}
}

func (e codexEngine) health(ctx context.Context) healthResponse {
	result := e.unreadyHealth()
	work, err := e.newWorkspace()
	if err != nil {
		log.Print("Codex health could not create a workspace")
		return result
	}
	defer work.close()
	_, result = e.probe(ctx, work, result)
	return result
}

var cliVersionPattern = regexp.MustCompile(`^codex-cli [a-zA-Z0-9.+-]+$`)

func (e codexEngine) probe(ctx context.Context, work workspace, result healthResponse) (string, healthResponse) {
	binary, err := findExecutable(e.cfg.executable)
	if err != nil {
		return "", result
	}
	version, err := runCommand(ctx, work.cwd, work.env, binary, []string{"--version"}, "")
	versionText := strings.TrimSpace(string(version.stdout))
	if err != nil || !cliVersionPattern.MatchString(versionText) {
		return "", result
	}
	result.CLIVersion = &versionText
	if e.cfg.authMode == cliLoginMode {
		login, err := runCommand(ctx, work.cwd, work.env, binary, []string{
			"login", "-c", `cli_auth_credentials_store="file"`, "status",
		}, "")
		if err != nil {
			var exit *exec.ExitError
			details := strings.ToLower(string(login.stdout) + string(login.stderr))
			if errors.As(err, &exit) && strings.Contains(details, "not logged in") {
				result.Readiness = "not_logged_in"
			}
			return "", result
		}
	}
	result.Readiness = "ready"
	return binary, result
}

func (e codexEngine) generate(ctx context.Context, request generateRequest) (generateResponse, *apiError) {
	work, err := e.newWorkspace()
	if err != nil {
		log.Print("Codex generation could not create a workspace")
		return generateResponse{}, internalError()
	}
	defer work.close()
	binary, result := e.probe(ctx, work, e.unreadyHealth())
	if ctx.Err() != nil {
		return generateResponse{}, timeoutError()
	}
	switch result.Readiness {
	case "not_logged_in":
		return generateResponse{}, failure(http.StatusServiceUnavailable, "NOT_LOGGED_IN", "Codex is not logged in")
	case "cli_unavailable":
		return generateResponse{}, failure(http.StatusServiceUnavailable, "CLI_UNAVAILABLE", "Could not run the Codex CLI")
	}

	answerFile := filepath.Join(work.root, "answer.txt")
	args, prompt, wrapping, err := e.prepareCall(work, request, answerFile)
	if err != nil {
		log.Print("Codex generation could not prepare its input files")
		return generateResponse{}, internalError()
	}
	output, err := runCommand(ctx, work.cwd, work.env, binary, args, prompt)
	if ctx.Err() != nil {
		return generateResponse{}, timeoutError()
	}
	tokenUsage, details := readEvents(output.stdout)
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			return generateResponse{}, upstreamError(details, string(output.stderr))
		}
		log.Print("Codex generation could not complete the CLI process")
		return generateResponse{}, failure(http.StatusServiceUnavailable, "CLI_UNAVAILABLE", "Could not run the Codex CLI")
	}
	answer, err := os.Open(answerFile)
	if err == nil {
		defer answer.Close()
		var data []byte
		data, err = readOutput(answer)
		if err == nil && strings.TrimSpace(string(data)) != "" {
			return generateResponse{
				Text: string(data), Usage: tokenUsage,
				Trace: trace{metadata: result.metadata, PromptWrappingVersion: wrapping},
				mode:  "exec",
			}, nil
		}
	}
	return generateResponse{}, upstreamError(details, string(output.stderr))
}

func codexSafetyArgs() []string {
	return []string{
		"-c", `approval_policy="never"`, "-c", `web_search="disabled"`,
		"-c", `history.persistence="none"`, "-c", `features.shell_tool=false`,
		"-c", `features.view_image=false`, "-c", `features.hooks=false`, "-c", `features.plugins=false`,
		"-c", `features.apps=false`, "-c", `features.multi_agent=false`, "-c", `features.goals=false`,
		"-c", `features.image_generation=false`,
	}
}

// providerArgs routes calls to the configured upstream. They are arguments and not a config.toml in
// the workspace because the app-server re-reads that file for every thread, while the OS deletes old
// temporary files: once it is gone, Codex silently falls back to its built-in OpenAI provider.
func (e codexEngine) providerArgs() []string {
	if e.cfg.authMode != apiKeyMode {
		return nil
	}
	return []string{
		"-c", `model_provider="contexta"`, "-c", `model_providers.contexta.name="contexta"`,
		"-c", "model_providers.contexta.base_url=" + tomlString(e.cfg.upstreamURL),
		"-c", "model_providers.contexta.env_key=" + tomlString(upstreamKeyEnv),
		"-c", `model_providers.contexta.wire_api="responses"`,
	}
}

func (e codexEngine) prepareCall(work workspace, request generateRequest, answerFile string) ([]string, string, *string, error) {
	args := []string{
		"exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-rules",
		"--sandbox", "read-only", "--model", request.Model, "--output-last-message", answerFile,
	}
	args = append(args, codexSafetyArgs()...)
	args = append(args, e.providerArgs()...)
	args = append(args, "-c", `log_dir=`+tomlString(work.root), "-c", `sqlite_home=`+tomlString(work.root))
	if e.cfg.authMode == cliLoginMode {
		args = append(args, "--ignore-user-config", "-c", `cli_auth_credentials_store="file"`)
	}
	if effort := request.codexEffort(); effort != "" {
		args = append(args, "-c", "model_reasoning_effort="+tomlString(effort))
	}
	if request.OutputSchema != nil {
		schemaFile := filepath.Join(work.root, "output-schema.json")
		if err := os.WriteFile(schemaFile, request.OutputSchema, 0600); err != nil {
			return nil, "", nil, err
		}
		args = append(args, "--output-schema", schemaFile)
	}

	prompt := request.Prompt
	var wrapping *string
	if e.cfg.wrapPrompt || strings.TrimSpace(request.System) == "" {
		prompt = textOnly + "\n\n<system_policy>\n" + request.System + "\n</system_policy>\n\n<task>\n" + request.Prompt + "\n</task>"
		version := wrapVersion
		wrapping = &version
	} else {
		instructions := filepath.Join(work.root, "system.txt")
		if err := os.WriteFile(instructions, []byte(request.System), 0600); err != nil {
			return nil, "", nil, err
		}
		args = append(args, "-c", "model_instructions_file="+tomlString(instructions),
			"-c", "developer_instructions="+tomlString(textOnly))
	}
	return append(args, "-"), prompt, wrapping, nil
}

type workspace struct {
	root string
	cwd  string
	env  []string
}

func newWorkspace(prefix string) (workspace, error) {
	tempDir, err := filepath.Abs(os.TempDir())
	if err != nil {
		return workspace{}, err
	}
	root, err := os.MkdirTemp(tempDir, prefix)
	if err != nil {
		return workspace{}, err
	}
	work := workspace{root: root, cwd: filepath.Join(root, "work")}
	if err := os.Mkdir(work.cwd, 0700); err != nil {
		work.close()
		return workspace{}, err
	}
	return work, nil
}

func (e codexEngine) newWorkspace() (workspace, error) {
	work, err := newWorkspace("contexta-codex-")
	if err != nil {
		return workspace{}, err
	}
	root := work.root
	homedir := filepath.Join(root, "home")
	if err := os.Mkdir(homedir, 0700); err != nil {
		work.close()
		return workspace{}, err
	}
	codexHome := e.cfg.loginDir
	if e.cfg.authMode == apiKeyMode {
		codexHome = filepath.Join(root, "codex")
		if err := os.Mkdir(codexHome, 0700); err != nil {
			work.close()
			return workspace{}, err
		}
		work.env = append(work.env, upstreamKeyEnv+"="+e.cfg.upstreamKey)
	}
	work.env = append(work.env, "CODEX_HOME="+codexHome)
	work.env = append(work.env, cliEnv(homedir, root)...)
	return work, nil
}

func cliEnv(homedir, root string) []string {
	env := []string{"HOME=" + homedir, "TMPDIR=" + root, "TMP=" + root, "TEMP=" + root}
	if runtime.GOOS == "windows" {
		env = append(env, "USERPROFILE="+homedir)
		// os/exec adds SYSTEMROOT for Windows runtime services.
	}
	for _, name := range []string{"PATH", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy"} {
		if value, ok := os.LookupEnv(name); ok {
			env = append(env, name+"="+value)
		}
	}
	return env
}

func (work workspace) close() {
	for range 10 {
		if err := os.RemoveAll(work.root); err == nil {
			return
		}
		// Windows can retain file handles briefly while the Job Object drains.
		time.Sleep(25 * time.Millisecond)
	}
	log.Print("CLI workspace cleanup failed")
}

func tomlString(value string) string {
	encoded, _ := json.Marshal(value)
	return string(encoded)
}

func readEvents(stdout []byte) (usage, string) {
	var tokens usage
	var lastFailure string
	for line := range bytes.SplitSeq(stdout, []byte{'\n'}) {
		var event struct {
			Type    string `json:"type"`
			Message string `json:"message"`
			Error   struct {
				Message string `json:"message"`
			} `json:"error"`
			Usage struct {
				Input     *int64 `json:"input_tokens"`
				Output    *int64 `json:"output_tokens"`
				Cached    *int64 `json:"cached_input_tokens"`
				Reasoning *int64 `json:"reasoning_output_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal(line, &event); err != nil {
			continue
		}
		switch event.Type {
		case "turn.completed":
			sumUsage(&tokens.InputTokens, event.Usage.Input)
			sumUsage(&tokens.OutputTokens, event.Usage.Output)
			sumUsage(&tokens.CacheReadTokens, event.Usage.Cached)
			sumUsage(&tokens.ReasoningTokens, event.Usage.Reasoning)
		case "error":
			lastFailure = event.Message
		case "turn.failed":
			if event.Error.Message != "" {
				lastFailure = event.Error.Message
			}
		}
	}
	return tokens, lastFailure
}

func sumUsage(total **int64, reported *int64) {
	if reported != nil && *reported >= 0 {
		if *total == nil {
			*total = new(int64)
		}
		if **total <= math.MaxInt64-*reported {
			**total += *reported
		}
	}
}

var failureStatus = regexp.MustCompile(`(?i)\b(?:http(?:/[0-9.]+)?|status(?: code)?)\s*[:=]?\s*([45][0-9]{2})\b`)

func upstreamError(details, stderr string) *apiError {
	match := failureStatus.FindStringSubmatch(details)
	if match == nil {
		match = failureStatus.FindStringSubmatch(stderr)
	}
	status := 0
	if match != nil {
		status, _ = strconv.Atoi(match[1])
	}
	switch status {
	case 400, 404, 422:
		return failure(http.StatusBadRequest, "INVALID_REQUEST", "The upstream rejected the generation request")
	case 401, 403:
		return failure(http.StatusForbidden, "UPSTREAM_AUTH_FAILED", "The upstream refused the Codex account")
	case 408, 504:
		return timeoutError()
	case 429:
		return failure(http.StatusTooManyRequests, "UPSTREAM_RATE_LIMITED", "The upstream rate limited the call")
	default:
		return failure(http.StatusBadGateway, "UPSTREAM_FAILED", "Codex did not return a final response")
	}
}
