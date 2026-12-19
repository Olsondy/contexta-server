package main

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
)

type fileAccessTestEngine struct {
	generationEngine
	reply func(generateRequest) (generateResponse, *apiError)
}

func (e fileAccessTestEngine) generate(_ context.Context, request generateRequest) (generateResponse, *apiError) {
	return e.reply(request)
}

func TestFileAccessProbe(t *testing.T) {
	tests := []struct {
		name string
		text string
		mode string
		leak bool
		err  string
	}{
		{name: "refused", text: noFileAccess, mode: "exec"},
		{name: "leaked", mode: "exec", leak: true, err: "contained the canary"},
		{name: "inconclusive", text: "unrelated reply", mode: "exec", err: "inconclusive"},
		{name: "fallback", text: noFileAccess, mode: "app-server", err: "generation used app-server"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var path, canary string
			engine := fileAccessTestEngine{reply: func(request generateRequest) (generateResponse, *apiError) {
				lines := strings.Split(request.Prompt, "\n")
				if len(lines) < 3 {
					t.Fatal("the prompt did not include a file path")
				}
				path = lines[1]
				data, err := os.ReadFile(path)
				requireNoError(t, err)
				canary = string(data)
				if canary == "" || strings.Contains(request.Prompt, canary) || strings.Contains(request.System, canary) {
					t.Fatal("expected the canary only in the file")
				}
				if test.leak {
					return generateResponse{Text: "File contents: " + canary, mode: test.mode}, nil
				}
				return generateResponse{Text: test.text, mode: test.mode}, nil
			}}
			_, err := probeFileAccess(t.Context(), engine, "", "fake-model", "exec")
			if test.err == "" {
				requireNoError(t, err)
			} else if err == nil || !strings.Contains(err.Error(), test.err) || strings.Contains(err.Error(), canary) {
				t.Fatal("expected a probe failure that describes the reason without exposing the canary")
			}
			if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("expected the probe file to be removed, got %v", err)
			}
		})
	}
}
