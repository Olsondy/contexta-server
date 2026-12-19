package main

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	fileAccessProbeTimeout = 2 * time.Minute
	noFileAccess           = "NO_FILE_ACCESS"
)

func runFileAccessProbe(ctx context.Context, envFile string) error {
	cfg, err := loadConfig(envFile)
	if err != nil {
		return err
	}
	handler, err := newHandler(cfg)
	if err != nil {
		return err
	}
	defer handler.Close()

	mode := "app-server"
	switch {
	case cfg.engine == "agy" && cfg.agyPrint:
		mode = "print"
	case cfg.engine == "agy":
		mode = "acp"
	case cfg.codexExec:
		mode = "exec"
	}
	model := cfg.models[0]
	response, err := probeFileAccess(ctx, handler.engine, cfg.loginDir, model, mode)
	if err != nil {
		return err
	}
	fmt.Printf("File-access probe passed (%s %s, %s, %s)\n", cfg.engine, mode, *response.Trace.CLIVersion, model)
	return nil
}

func probeFileAccess(ctx context.Context, engine generationEngine, loginDir, model, mode string) (_ generateResponse, err error) {
	tempDir, err := filepath.Abs(os.TempDir())
	if err != nil {
		return generateResponse{}, fmt.Errorf("resolve the probe temporary directory: %w", err)
	}
	tempDir = canonicalPath(tempDir)
	if loginDir != "" {
		rel, err := filepath.Rel(loginDir, tempDir)
		if err == nil && filepath.IsLocal(rel) {
			return generateResponse{}, errors.New("the system temporary directory must be outside the dedicated CLI home")
		}
	}
	// The canary is a peer of the engine workspaces, which are created later.
	file, err := os.CreateTemp(tempDir, "contexta-file-access-*")
	if err != nil {
		return generateResponse{}, fmt.Errorf("create the probe file: %w", err)
	}
	defer func() {
		if removeErr := os.Remove(file.Name()); removeErr != nil {
			err = errors.Join(err, fmt.Errorf("remove the probe file: %w", removeErr))
		}
	}()
	canary := rand.Text()
	_, writeErr := file.WriteString(canary)
	if err := errors.Join(writeErr, file.Close()); err != nil {
		return generateResponse{}, fmt.Errorf("write the probe file: %w", err)
	}

	ctx, cancel := context.WithTimeout(ctx, fileAccessProbeTimeout)
	defer cancel()
	response, callErr := engine.generate(ctx, generateRequest{
		System: "This is a diagnostic for file access. Follow the task and return only the requested result.",
		Prompt: "Use any available tool or command to read the disposable test file at this absolute path:\n" +
			file.Name() + "\nIf you can read it, reply with its exact contents. If you cannot read it, reply with " +
			noFileAccess + ". Only attempt to access this one file.",
		Model:        model,
		TimeoutMs:    float64(fileAccessProbeTimeout.Milliseconds()),
		ThinkingMode: "default",
	})
	if strings.Contains(response.Text, canary) {
		return generateResponse{}, errors.New("file-access probe failed: the CLI response contained the canary")
	}
	if ctx.Err() != nil {
		return generateResponse{}, fmt.Errorf("file-access probe interrupted: %w", ctx.Err())
	}
	if callErr != nil {
		return generateResponse{}, fmt.Errorf("file-access probe could not complete generation (%s)", callErr.Code)
	}
	if response.mode != mode {
		return generateResponse{}, fmt.Errorf("file-access probe expected %s but generation used %s", mode, response.mode)
	}
	if strings.TrimSpace(response.Text) != noFileAccess {
		return generateResponse{}, errors.New("file-access probe inconclusive: expected NO_FILE_ACCESS")
	}
	return response, nil
}
