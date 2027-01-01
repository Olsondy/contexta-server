package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func fakeCodexApp(dir string) {
	if _, err := os.Stat(filepath.Join(dir, "enable-app-server")); err != nil {
		os.Exit(2)
	}
	write := func(name, value string) {
		f, err := os.OpenFile(filepath.Join(dir, name), os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0600)
		must(err)
		_, err = fmt.Fprintln(f, value)
		must(err)
		must(f.Close())
	}
	write("app-starts", fmt.Sprint(os.Getpid()))
	write("app-args", strings.Join(os.Args[1:], " "))
	scanner := bufio.NewScanner(os.Stdin)
	encoder := json.NewEncoder(os.Stdout)
	answer := func(id, result any) { must(encoder.Encode(map[string]any{"id": id, "result": result})) }
	event := func(method string, params any) {
		must(encoder.Encode(map[string]any{"method": method, "params": params}))
	}
	pid := os.Getpid()
	nextThread := 0
	var thread, cwd string
	for scanner.Scan() {
		var message struct {
			ID     any    `json:"id"`
			Method string `json:"method"`
			Params struct {
				CWD              string
				BaseInstructions string
				Ephemeral        bool
				Input            []struct{ Text string }
				Effort           string
			}
		}
		must(json.Unmarshal(scanner.Bytes(), &message))
		switch message.Method {
		case "initialize":
			answer(message.ID, map[string]string{"userAgent": "fake-codex"})
		case "initialized":
		case "thread/start":
			if !message.Params.Ephemeral || message.Params.BaseInstructions != "System policy" {
				os.Exit(7)
			}
			nextThread++
			thread = fmt.Sprintf("thread-%d-%d", pid, nextThread)
			cwd = message.Params.CWD
			write("app-workspaces", cwd)
			write("app-threads", thread)
			answer(message.ID, map[string]any{"thread": map[string]any{"id": thread, "ephemeral": true}})
		case "turn/start":
			write("app-efforts", "effort="+message.Params.Effort)
			turn := map[string]string{"id": "turn", "status": "completed"}
			answer(message.ID, map[string]any{"turn": turn})
			if strings.Contains(message.Params.Input[0].Text, "stuck") {
				write("app-stuck", thread)
				continue
			}
			event("item/completed", map[string]any{"threadId": thread, "item": map[string]string{"type": "agentMessage", "text": "app-server answer"}})
			event("thread/tokenUsage/updated", map[string]any{"threadId": thread, "tokenUsage": map[string]any{"total": map[string]int{"inputTokens": 19, "reasoningOutputTokens": 7}}})
			event("turn/completed", map[string]any{"threadId": thread, "turn": turn})
		case "turn/interrupt":
			write("app-interrupt", thread)
			answer(message.ID, map[string]any{})
		case "thread/unsubscribe":
			if _, err := os.Stat(cwd); err != nil {
				os.Exit(8)
			}
			answer(message.ID, map[string]string{"status": "unsubscribed"})
			event("thread/closed", map[string]string{"threadId": thread})
		default:
			os.Exit(9)
		}
	}
}
