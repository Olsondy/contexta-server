package main

import (
	"encoding/json"
	"net/http"
	"slices"
	"testing"
	"time"
)

func thinkingInput(prompt, mode string) map[string]any {
	request := input(prompt, 5*time.Second)
	request["thinkingMode"] = mode
	return request
}

func reasoningTokens(result map[string]any) any {
	return result["usage"].(map[string]any)["reasoningTokens"]
}

func TestCodexExecPassesThinkingLevelAndReportsReasoning(t *testing.T) {
	f := newFixture(t)
	f.start(t)
	for _, level := range []string{"low", "medium", "high"} {
		result := f.sendV2(t, "generate", thinkingInput("level "+level, level), http.StatusOK)
		if reasoningTokens(result) != json.Number("3") {
			t.Fatal(result)
		}
		if call := waitForCall(t, f, "level "+level); call.Effort != level {
			t.Fatalf("got effort %q, want %q", call.Effort, level)
		}
	}
	if result := f.sendV2(t, "generate", input("no usage", 5*time.Second), http.StatusOK); reasoningTokens(result) != nil {
		t.Fatalf("invented reasoning tokens: %v", result)
	}
}

func TestCodexAppServerPassesThinkingLevelAndReportsReasoning(t *testing.T) {
	f := codexAppFixture(t)
	for _, mode := range []string{"default", "disabled", "low", "medium", "high"} {
		result := f.sendV2(t, "generate", thinkingInput(mode, mode), http.StatusOK)
		if result["text"] != "app-server answer" || reasoningTokens(result) != json.Number("7") {
			t.Fatal(result)
		}
	}
	want := []string{"effort=", "effort=none", "effort=low", "effort=medium", "effort=high"}
	if got := fixtureLines(t, f, "app-efforts"); !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestVersion1CallersGetNoNewFields(t *testing.T) {
	f := newFixture(t)
	f.start(t)
	if health := f.send(t, "health", f.cfg.token, nil, http.StatusOK); health["thinkingLevels"] != nil {
		t.Fatal(health)
	}
	result := f.send(t, "generate", f.cfg.token, input("old caller", 5*time.Second), http.StatusOK)
	if _, present := result["usage"].(map[string]any)["reasoningTokens"]; present {
		t.Fatal(result)
	}
	if levels, _ := f.sendV2(t, "health", nil, http.StatusOK)["thinkingLevels"].([]any); len(levels) != 3 {
		t.Fatalf("unexpected thinking levels: %v", levels)
	}
}

func TestAgyRejectsThinkingLevels(t *testing.T) {
	for _, mode := range []string{"acp", "print"} {
		t.Run(mode, func(t *testing.T) {
			f := agyFixture(t)
			f.cfg.agyPrint = mode == "print"
			f.start(t)
			if health := f.sendV2(t, "health", nil, http.StatusOK); health["mode"] != mode || health["thinkingLevels"] != nil {
				t.Fatal(health)
			}
			result := f.sendV2(t, "generate", thinkingInput("level", "high"), http.StatusBadRequest)
			if result["code"] != "UNSUPPORTED_THINKING_LEVEL" {
				t.Fatal(result)
			}
			if result := f.sendV2(t, "generate", input("default", 5*time.Second), http.StatusOK); reasoningTokens(result) != json.Number("4") {
				t.Fatal(result)
			}
		})
	}
}
