package main

import (
	"context"
	"log"

	"golang.org/x/sys/windows/svc"
)

type bridgeService struct {
	envFile string
}

func runWindowsService(name, envFile string) error {
	return svc.Run(name, bridgeService{envFile: envFile})
}

func (service bridgeService) Execute(_ []string, requests <-chan svc.ChangeRequest, status chan<- svc.Status) (bool, uint32) {
	current := svc.Status{State: svc.StartPending, WaitHint: 10_000}
	status <- current
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ready := make(chan struct{}, 1)
	done := make(chan error, 1)
	go func() {
		done <- serve(ctx, service.envFile, func() { ready <- struct{}{} })
	}()
	for {
		select {
		case <-ready:
			if current.State != svc.StopPending {
				current = svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
				status <- current
			}
		case request, ok := <-requests:
			if !ok {
				requests = nil
				cancel()
				continue
			}
			switch request.Cmd {
			case svc.Interrogate:
				status <- current
			case svc.Stop, svc.Shutdown:
				current = svc.Status{State: svc.StopPending, WaitHint: 15_000}
				status <- current
				cancel()
			}
		case err := <-done:
			if err != nil {
				log.Printf("CLI Bridge service stopped: %v", err)
				return true, 1
			}
			return false, 0
		}
	}
}
