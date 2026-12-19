package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func main() {
	envFile := flag.String("env-file", "", "path to the private Bridge configuration file")
	serviceName := flag.String("windows-service", "", "registered Windows service name")
	logFile := flag.String("log-file", "", "path to the service log file")
	probe := flag.Bool("probe-file-access", false, "check whether the configured CLI can read a test file")
	flag.Parse()
	if *probe {
		if *serviceName != "" || *logFile != "" {
			log.Fatal("-probe-file-access runs in the foreground without service or log flags")
		}
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		if err := runFileAccessProbe(ctx, *envFile); err != nil {
			log.Fatal(err)
		}
		return
	}
	if err := run(*envFile, *serviceName, *logFile); err != nil {
		log.Fatal(err)
	}
}

func run(envFile, serviceName, logFile string) error {
	if logFile != "" {
		file, err := os.OpenFile(logFile, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		defer file.Close()
		previous := log.Writer()
		defer log.SetOutput(previous)
		log.SetOutput(file)
		if err := launch(envFile, serviceName); err != nil {
			log.Print(err)
			return err
		}
		return nil
	}
	return launch(envFile, serviceName)
}

func launch(envFile, serviceName string) error {
	if serviceName != "" {
		return runWindowsService(serviceName, envFile)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return serve(ctx, envFile, func() {})
}

func serve(ctx context.Context, envFile string, ready func()) error {
	ctx, cancelServe := context.WithCancel(ctx)
	defer cancelServe()
	cfg, err := loadConfig(envFile)
	if err != nil {
		return err
	}
	listener, err := net.Listen("tcp", cfg.address)
	if err != nil {
		return err
	}
	defer listener.Close()
	handler, err := newHandler(cfg)
	if err != nil {
		return err
	}
	defer handler.Close()

	server := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		IdleTimeout:       time.Minute,
		BaseContext:       func(net.Listener) context.Context { return ctx },
	}
	shutdown := make(chan error, 1)
	go func() {
		<-ctx.Done()
		deadline, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		shutdown <- server.Shutdown(deadline)
	}()
	log.Printf("CLI Bridge listening on %s", listener.Addr())
	ready()
	if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return <-shutdown
}
