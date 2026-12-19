package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"sync"
)

type rpcMessage struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	Result json.RawMessage `json:"result"`
	Error  *rpcError       `json:"error"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

func (e *rpcError) Error() string { return e.Message }

type rpcWrite struct {
	data   []byte
	result chan error
}

type rpcProcess struct {
	messages       chan rpcMessage
	writes         chan rpcWrite
	stopped        chan struct{}
	exited         chan struct{}
	stopTree       func() error
	stopOnce       sync.Once
	omitRPCVersion bool
	nextID         int
	work           workspace
}

func startRPC(executable string, args []string, work workspace) (*rpcProcess, error) {
	cmd := exec.Command(executable, args...)
	cmd.Dir, cmd.Env = work.cwd, work.env
	stderr, err := os.CreateTemp(work.root, "rpc-stderr-")
	if err != nil {
		return nil, err
	}
	defer stderr.Close()
	cmd.Stderr = stderr
	input, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	output, writeOutput, err := os.Pipe()
	if err != nil {
		input.Close()
		return nil, err
	}
	cmd.Stdout = writeOutput
	stop, err := startProcessTree(cmd)
	writeOutput.Close()
	if err != nil {
		input.Close()
		output.Close()
		return nil, err
	}
	p := &rpcProcess{
		messages: make(chan rpcMessage), writes: make(chan rpcWrite), stopped: make(chan struct{}),
		exited: make(chan struct{}), stopTree: stop, work: work,
	}
	go func() {
		_ = cmd.Wait()
		p.stop()
		close(p.exited)
	}()
	go p.read(output)
	go p.write(input)
	return p, nil
}

func (p *rpcProcess) stop() {
	p.stopOnce.Do(func() {
		close(p.stopped)
		_ = p.stopTree()
	})
}

func (p *rpcProcess) close() {
	p.stop()
	<-p.exited
	p.work.close()
}

func (p *rpcProcess) read(output *os.File) {
	defer output.Close()
	defer close(p.messages)
	scanner := bufio.NewScanner(output)
	scanner.Buffer(make([]byte, 4096), maxCLIOutput)
	for scanner.Scan() {
		var message rpcMessage
		if json.Unmarshal(scanner.Bytes(), &message) != nil {
			return
		}
		select {
		case p.messages <- message:
		case <-p.stopped:
			return
		}
	}
}

func (p *rpcProcess) write(input io.WriteCloser) {
	defer input.Close()
	for {
		select {
		case write := <-p.writes:
			_, err := input.Write(write.data)
			write.result <- err
			if err != nil {
				return
			}
		case <-p.stopped:
			return
		}
	}
}

func (p *rpcProcess) send(ctx context.Context, message map[string]any) error {
	if !p.omitRPCVersion {
		message["jsonrpc"] = "2.0"
	}
	data, err := json.Marshal(message)
	if err != nil {
		return err
	}
	write := rpcWrite{append(data, '\n'), make(chan error, 1)}
	select {
	case p.writes <- write:
	case <-p.stopped:
		return io.EOF
	case <-ctx.Done():
		return ctx.Err()
	}
	select {
	case err := <-write.result:
		return err
	case <-p.stopped:
		return io.EOF
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (p *rpcProcess) request(ctx context.Context, method string, params any) (int, error) {
	p.nextID++
	return p.nextID, p.send(ctx, map[string]any{"id": p.nextID, "method": method, "params": params})
}

func (p *rpcProcess) call(ctx context.Context, method string, params, result any, onEvent func(context.Context, rpcMessage) error) error {
	id, err := p.request(ctx, method, params)
	if err != nil {
		return err
	}
	return p.receive(ctx, id, result, onEvent)
}

func (p *rpcProcess) receive(ctx context.Context, id int, result any, onEvent func(context.Context, rpcMessage) error) error {
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case message, ok := <-p.messages:
			if !ok {
				return io.EOF
			}
			if message.Method != "" {
				if err := onEvent(ctx, message); err != nil {
					return err
				}
				continue
			}
			var got int
			if json.Unmarshal(message.ID, &got) != nil || got != id {
				continue
			}
			if message.Error != nil {
				return message.Error
			}
			if result == nil {
				return nil
			}
			if len(message.Result) == 0 {
				return errors.New("missing RPC result")
			}
			return json.Unmarshal(message.Result, result)
		}
	}
}

func (p *rpcProcess) waitEvent(ctx context.Context, done func() bool, handle func(context.Context, rpcMessage) error) error {
	for !done() {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case message, ok := <-p.messages:
			if !ok {
				return io.EOF
			}
			if message.Method != "" {
				if err := handle(ctx, message); err != nil {
					return err
				}
			}
		}
	}
	return nil
}
