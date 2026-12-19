//go:build !windows

package main

import "errors"

func runWindowsService(_, _ string) error {
	return errors.New("-windows-service requires Windows")
}
