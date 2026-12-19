package main

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/joho/godotenv"
)

const (
	apiKeyMode   = "api-key"
	cliLoginMode = "cli-login"
)

type config struct {
	engine           string
	agyPrint         bool
	agyCleanupIdle   time.Duration
	codexExec        bool
	address          string
	token            string
	executable       string
	authMode         string
	upstreamIdentity string
	upstreamURL      string
	upstreamKey      string
	loginDir         string
	models           []string
	concurrency      int
	wrapPrompt       bool
}

func loadConfig(envFile string) (config, error) {
	values := map[string]string{}
	if envFile != "" {
		var err error
		values, err = godotenv.Read(envFile)
		if err != nil {
			return config{}, errors.New("could not read the Bridge env file")
		}
	}
	value := func(key string) string {
		key = "CLI_BRIDGE_" + key
		if v, exists := os.LookupEnv(key); exists {
			return v
		}
		return values[key]
	}
	cfg := config{
		engine:           value("ENGINE"),
		address:          value("ADDR"),
		token:            value("TOKEN"),
		executable:       value("CODEX_BIN"),
		authMode:         value("AUTH_MODE"),
		upstreamIdentity: strings.TrimSpace(value("UPSTREAM_IDENTITY")),
		upstreamURL:      value("UPSTREAM_URL"),
		upstreamKey:      value("UPSTREAM_API_KEY"),
		loginDir:         value("CODEX_HOME"),
		concurrency:      1,
	}
	if cfg.address == "" {
		cfg.address = "127.0.0.1:3103"
	}
	if err := validateAddress(cfg.address); err != nil {
		return cfg, err
	}
	if cfg.token == "" || strings.ContainsAny(cfg.token, " \t\r\n") {
		return cfg, errors.New("CLI_BRIDGE_TOKEN must contain a bearer token")
	}
	switch cfg.engine {
	case "", "codex":
		cfg.engine = "codex"
	case "agy":
		cfg.executable = value("AGY_BIN")
		cfg.loginDir = value("AGY_HOME")
		if runtime.GOOS == "windows" {
			cfg.agyCleanupIdle = 30 * time.Second
		}
		switch value("AGY_MODE") {
		case "", "acp":
		case "print":
			cfg.agyPrint = true
		default:
			return cfg, errors.New("CLI_BRIDGE_AGY_MODE must be acp or print")
		}
		if cfg.authMode != cliLoginMode {
			return cfg, errors.New("the agy engine requires cli-login mode")
		}
	default:
		return cfg, errors.New("CLI_BRIDGE_ENGINE must be codex or agy")
	}
	if cfg.executable == "" {
		cfg.executable = cfg.engine
		if runtime.GOOS == "windows" {
			cfg.executable += ".exe"
		}
	}
	if value("MODELS") == "" {
		return cfg, errors.New("CLI_BRIDGE_MODELS must contain at least one model ID")
	}
	for _, model := range strings.Split(value("MODELS"), ",") {
		cfg.models = append(cfg.models, strings.TrimSpace(model))
	}
	if raw := value("CONCURRENCY"); raw != "" {
		limit, err := strconv.Atoi(raw)
		if err != nil || limit < 1 {
			return cfg, errors.New("CLI_BRIDGE_CONCURRENCY must be a positive integer")
		}
		cfg.concurrency = limit
	}
	switch value("CODEX_MODE") {
	case "", "app-server":
	case "exec":
		cfg.codexExec = true
	default:
		return cfg, errors.New("CLI_BRIDGE_CODEX_MODE must be app-server or exec")
	}
	switch value("CODEX_PROMPT_MODE") {
	case "", "system":
	case "wrap":
		cfg.wrapPrompt = true
	default:
		return cfg, errors.New("CLI_BRIDGE_CODEX_PROMPT_MODE must be system or wrap")
	}
	if cfg.engine == "agy" && cfg.concurrency != 1 {
		return cfg, errors.New("the agy engine supports one active session")
	}
	return cfg, cfg.configureAuth()
}

func validateAddress(addr string) error {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return errors.New("CLI_BRIDGE_ADDR must include an IP and port")
	}
	ip, err := netip.ParseAddr(host)
	if err != nil || (!ip.IsLoopback() && !ip.IsPrivate()) {
		return errors.New("CLI_BRIDGE_ADDR must bind a loopback or private IP")
	}
	if p, err := strconv.ParseUint(port, 10, 16); err != nil || p == 0 {
		return errors.New("CLI_BRIDGE_ADDR must include a port from 1 to 65535")
	}
	return nil
}

func (cfg *config) configureAuth() error {
	switch cfg.authMode {
	case apiKeyMode:
		upstream, err := url.Parse(cfg.upstreamURL)
		if err != nil || upstream.Hostname() == "" || upstream.User != nil ||
			upstream.ForceQuery || upstream.RawQuery != "" || strings.Contains(cfg.upstreamURL, "#") ||
			(upstream.Scheme != "https" && upstream.Scheme != "http") {
			return errors.New("CLI_BRIDGE_UPSTREAM_URL must be an HTTP(S) base URL without credentials, query or fragment")
		}
		if strings.TrimSpace(cfg.upstreamKey) == "" {
			return errors.New("CLI_BRIDGE_UPSTREAM_API_KEY is required in api-key mode")
		}
		cfg.upstreamIdentity = upstream.Hostname()
	case cliLoginMode:
		if !filepath.IsAbs(cfg.loginDir) || cfg.upstreamIdentity == "" {
			return errors.New("cli-login mode requires an absolute dedicated CLI home and CLI_BRIDGE_UPSTREAM_IDENTITY as an account label")
		}
		if cfg.upstreamURL != "" || cfg.upstreamKey != "" {
			return errors.New("upstream URL and key apply only to api-key mode")
		}
		home, err := os.UserHomeDir()
		if err != nil {
			return fmt.Errorf("resolve login directory boundary: %w", err)
		}
		personal := canonicalPath(filepath.Join(home, ".codex"))
		if cfg.engine == "agy" {
			personal = canonicalPath(home)
		}
		dedicated := canonicalPath(cfg.loginDir)
		sameDirectory := personal == dedicated || (runtime.GOOS == "windows" && strings.EqualFold(personal, dedicated))
		if sameDirectory {
			return errors.New("the CLI home must be dedicated to the Bridge")
		}
		cfg.loginDir = dedicated
	default:
		return errors.New("CLI_BRIDGE_AUTH_MODE must be api-key or cli-login")
	}
	return nil
}

func canonicalPath(path string) string {
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		return resolved
	}
	return filepath.Clean(path)
}
