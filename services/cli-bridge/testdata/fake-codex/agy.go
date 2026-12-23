package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func fakeAgy(dir string) {
	switch os.Args[1] {
	case "--version", "models", "usage":
		log, err := os.OpenFile(filepath.Join(dir, "health-commands"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
		must(err)
		_, err = fmt.Fprintln(log, os.Args[1])
		must(err)
		must(log.Close())
	}
	switch os.Args[1] {
	case "--version":
		fmt.Println("1.5.31")
	case "models", "usage":
		if _, err := os.Stat(filepath.Join(dir, "require-sign-in")); err == nil {
			fmt.Fprintln(os.Stderr, "Not logged in")
			os.Exit(1)
		}
		fmt.Println("gemini-4-neon-high")
	case "conversations":
		id := os.Args[len(os.Args)-1]
		if err := os.Remove(filepath.Join(dir, "fail-next-clean")); err == nil {
			failAgyClean()
		}
		if address, err := os.ReadFile(filepath.Join(dir, "lock-"+id)); err == nil {
			if conn, err := net.DialTimeout("tcp", string(address), time.Second); err == nil {
				conn.Close()
				if _, err := os.Stat(filepath.Join(dir, "lock-conversation-files")); err == nil {
					// The CLI can report success while the files are still open.
					return
				}
				failAgyClean()
			}
		}
		must(os.Remove(filepath.Join(dir, "record-"+id)))
	case "acp":
		if _, err := os.Stat(filepath.Join(dir, "disable-acp")); err == nil {
			os.Exit(2)
		}
		fakeACP(dir)
	default:
		if strings.HasPrefix(os.Args[len(os.Args)-1], "-p=") {
			must(os.WriteFile(filepath.Join(dir, "record-print"), nil, 0600))
			fmt.Println(`{"conversation_id":"print","status":"SUCCESS","response":"print answer","usage":{"input_tokens":12,"thinking_tokens":4}}`)
			return
		}
		os.Exit(2)
	}
}

func failAgyClean() {
	fmt.Fprintln(os.Stderr, "EBUSY: file is locked, private conversation text")
	os.Exit(1)
}

func fakeACP(dir string) {
	pid := fmt.Sprint(os.Getpid())
	conversationDir := ""
	if _, err := os.Stat(filepath.Join(dir, "lock-conversation-files")); err == nil {
		home, err := os.UserHomeDir()
		must(err)
		conversationDir = filepath.Join(home, ".gemini", "antigravity-cli", "conversations")
		must(os.MkdirAll(conversationDir, 0700))
	}
	var lockAddress string
	if _, err := os.Stat(filepath.Join(dir, "lock-conversations")); err == nil || conversationDir != "" {
		listener, err := net.Listen("tcp4", "127.0.0.1:0")
		must(err)
		defer listener.Close()
		lockAddress = listener.Addr().String()
	}
	log := func(name, value string) {
		file, err := os.OpenFile(filepath.Join(dir, name), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
		must(err)
		_, err = fmt.Fprintln(file, value)
		must(err)
		must(file.Close())
	}
	log("starts", pid)
	scanner := bufio.NewScanner(os.Stdin)
	encoder := json.NewEncoder(os.Stdout)
	respond := func(id any, result any) {
		must(encoder.Encode(map[string]any{"jsonrpc": "2.0", "id": id, "result": result}))
	}
	update := func(params any) {
		must(encoder.Encode(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": params}))
	}
	var sid, cwd string
	nextSession := 0
	var promptID any
	for scanner.Scan() {
		var req struct {
			ID     any    `json:"id"`
			Method string `json:"method"`
			Params struct {
				CWD    string
				Prompt []struct{ Text string }
			} `json:"params"`
			Result struct{ Outcome struct{ Outcome string } } `json:"result"`
		}
		must(json.Unmarshal(scanner.Bytes(), &req))
		switch req.Method {
		case "initialize":
			respond(req.ID, map[string]any{"protocolVersion": 1, "agentCapabilities": map[string]any{
				"sessionCapabilities": map[string]any{"close": map[string]any{}},
			}})
		case "session/new":
			nextSession++
			sid = fmt.Sprintf("%s-%d", pid, nextSession)
			cwd = req.Params.CWD
			log("workspaces", cwd)
			log("sessions", sid)
			if conversationDir == "" {
				must(os.WriteFile(filepath.Join(dir, "record-"+sid), nil, 0600))
			} else {
				for _, suffix := range []string{".db", ".db-shm", ".db-wal"} {
					path := filepath.Join(conversationDir, sid+suffix)
					must(os.WriteFile(path, []byte("private conversation text"), 0600))
					file, err := os.Open(path)
					must(err)
					defer file.Close()
				}
			}
			if lockAddress != "" {
				must(os.WriteFile(filepath.Join(dir, "lock-"+sid), []byte(lockAddress), 0600))
			}
			respond(req.ID, map[string]any{"sessionId": sid, "models": map[string]string{"currentModelId": "fake-model"}})
		case "session/prompt":
			prompt := req.Params.Prompt[0].Text
			if !strings.Contains(prompt, "<system_policy>\nSystem policy\n</system_policy>") {
				os.Exit(3)
			}
			if strings.Contains(prompt, "stuck") {
				log("stuck", sid)
				continue
			}
			promptID = req.ID
			must(encoder.Encode(map[string]any{"jsonrpc": "2.0", "id": "permission", "method": "session/request_permission", "params": map[string]string{"sessionId": sid}}))
		case "":
			if req.ID != "permission" || req.Result.Outcome.Outcome != "cancelled" {
				os.Exit(4)
			}
			log("denials", sid)
			update(map[string]any{"sessionId": sid, "update": map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]string{"type": "text", "text": "ACP answer"}}})
			respond(promptID, map[string]any{"stopReason": "end_turn", "usage": map[string]int{"inputTokens": 12, "thoughtTokens": 4}})
		case "session/cancel":
			log("cancellations", sid)
		case "session/close":
			if _, err := os.Stat(cwd); err != nil {
				os.Exit(5)
			}
			log("closed", sid)
			respond(req.ID, map[string]any{})
		default:
			os.Exit(6)
		}
	}
}
