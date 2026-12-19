package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
)

const maxCLIOutput = 8 << 20

type commandOutput struct {
	stdout []byte
	stderr []byte
}

func runCommand(ctx context.Context, workDir string, env []string, executable string, args []string, input string) (commandOutput, error) {
	if err := ctx.Err(); err != nil {
		return commandOutput{}, err
	}
	cmd := exec.Command(executable, args...)
	cmd.Dir = workDir
	cmd.Env = env
	if input != "" {
		stdin, err := commandInput(workDir, input)
		if err != nil {
			return commandOutput{}, err
		}
		defer stdin.Close()
		cmd.Stdin = stdin
	}
	stdout, err := os.CreateTemp(workDir, "stdout-")
	if err != nil {
		return commandOutput{}, err
	}
	defer stdout.Close()
	stderr, err := os.CreateTemp(workDir, "stderr-")
	if err != nil {
		return commandOutput{}, err
	}
	defer stderr.Close()
	// Files let Wait reap the CLI even if a descendant still holds its stdio.
	cmd.Stdout, cmd.Stderr = stdout, stderr
	if err := ctx.Err(); err != nil {
		return commandOutput{}, err
	}
	stop, err := startProcessTree(cmd)
	if err != nil {
		return commandOutput{}, fmt.Errorf("start CLI: %w", err)
	}
	exited := make(chan error, 1)
	go func() {
		exited <- cmd.Wait()
	}()
	var waitErr error
	select {
	case waitErr = <-exited:
		err = stop()
	case <-ctx.Done():
		err = stop()
		<-exited
		waitErr = ctx.Err()
	}
	if err != nil {
		return commandOutput{}, fmt.Errorf("stop CLI process tree: %w", err)
	}
	if ctx.Err() != nil {
		return commandOutput{}, ctx.Err()
	}
	out, err := readOutput(stdout)
	if err != nil {
		return commandOutput{}, err
	}
	diagnostics, err := readOutput(stderr)
	if err != nil {
		return commandOutput{}, err
	}
	return commandOutput{stdout: out, stderr: diagnostics}, waitErr
}

func commandInput(dir, input string) (*os.File, error) {
	file, err := os.CreateTemp(dir, "stdin-")
	if err != nil {
		return nil, err
	}
	if _, err = file.WriteString(input); err == nil {
		_, err = file.Seek(0, io.SeekStart)
	}
	if err != nil {
		_ = file.Close()
		return nil, err
	}
	return file, nil
}

func readOutput(file *os.File) ([]byte, error) {
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}
	data, err := io.ReadAll(io.LimitReader(file, maxCLIOutput+1))
	if len(data) > maxCLIOutput {
		return nil, errors.New("CLI output exceeded its size limit")
	}
	return data, err
}

func findExecutable(name string) (string, error) {
	path, err := exec.LookPath(name)
	if err != nil {
		return "", err
	}
	return filepath.Abs(path)
}
