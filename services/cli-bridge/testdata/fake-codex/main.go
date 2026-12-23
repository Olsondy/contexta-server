package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

func must(err error) {
	if err != nil {
		panic(err)
	}
}

func main() {
	exe, err := os.Executable()
	must(err)
	fixture := filepath.Dir(exe)
	if filepath.Base(exe) == "agy.exe" {
		fakeAgy(fixture)
		return
	}
	switch os.Args[1] {
	case "--version":
		fmt.Println("codex-cli 0.177.4")
	case "login":
		if _, err := os.Stat(filepath.Join(os.Getenv("CODEX_HOME"), "logged-in")); err != nil {
			fmt.Fprintln(os.Stderr, "Not logged in")
			os.Exit(1)
		}
		fmt.Println("Logged in using ChatGPT")
	case "app-server":
		fakeCodexApp(fixture)
	case "exec":
		generate(fixture, exe)
	case "child":
		listener, err := net.Listen("tcp4", "127.0.0.1:0")
		must(err)
		must(os.WriteFile(filepath.Join(fixture, "child-addr"), []byte(listener.Addr().String()), 0600))
		time.Sleep(time.Minute)
		must(listener.Close())
	default:
		os.Exit(2)
	}
}

func generate(fixture, exe string) {
	prompt, err := io.ReadAll(os.Stdin)
	must(err)
	cwd, err := os.Getwd()
	must(err)
	var env []string
	for _, assignment := range os.Environ() {
		key, _, _ := strings.Cut(assignment, "=")
		env = append(env, key)
	}
	call := struct {
		Prompt string
		System string
		CWD    string
		Home   string
		Temp   string
		Config string
		Env    []string
		Schema json.RawMessage
		Effort string
	}{
		Prompt: string(prompt),
		CWD:    cwd,
		Home:   os.Getenv("HOME"),
		Temp:   os.Getenv("TMPDIR"),
		Config: os.Getenv("CODEX_HOME"),
		Env:    env,
	}
	var output string
	for i, arg := range os.Args {
		switch {
		case arg == "--output-last-message":
			output = os.Args[i+1]
		case arg == "--output-schema":
			call.Schema, err = os.ReadFile(os.Args[i+1])
			must(err)
		case strings.HasPrefix(arg, "model_instructions_file="):
			path, err := strconv.Unquote(strings.TrimPrefix(arg, "model_instructions_file="))
			must(err)
			data, err := os.ReadFile(path)
			must(err)
			call.System = string(data)
		case strings.HasPrefix(arg, "model_reasoning_effort="):
			call.Effort, err = strconv.Unquote(strings.TrimPrefix(arg, "model_reasoning_effort="))
			must(err)
		}
	}
	log, err := os.OpenFile(filepath.Join(fixture, "calls.jsonl"), os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0600)
	must(err)
	must(json.NewEncoder(log).Encode(call))
	must(log.Close())

	switch call.Prompt {
	case "hold":
		for {
			if _, err := os.Stat(filepath.Join(fixture, "release")); err == nil {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
	case "tree":
		child := exec.Command(exe, "child")
		child.Stdout, child.Stderr = os.Stdout, os.Stderr
		must(child.Start())
		must(child.Wait())
	case "rate limited", "upstream auth", "upstream bad request":
		status := map[string]int{"rate limited": 429, "upstream auth": 401, "upstream bad request": 400}[call.Prompt]
		fmt.Printf("{\"type\":\"turn.failed\",\"error\":{\"message\":\"unexpected status %d: fake-upstream-secret\"}}\n", status)
		os.Exit(1)
	}
	must(os.WriteFile(output, []byte("fake answer"), 0600))
	if call.Prompt != "no usage" {
		fmt.Println(`{"type":"turn.completed","usage":{"input_tokens":12,"output_tokens":5,"reasoning_output_tokens":3}}`)
	}
}
