package main

import (
	"fmt"
	"os"
	"os/exec"

	"golang.org/x/sys/windows"
)

func main() {
	consoleWindow := windows.NewLazySystemDLL("kernel32.dll").NewProc("GetConsoleWindow")
	isWindowVisible := windows.NewLazySystemDLL("user32.dll").NewProc("IsWindowVisible")
	window, _, _ := consoleWindow.Call()
	visible := false
	if window != 0 {
		result, _, _ := isWindowVisible.Call(window)
		visible = result != 0
	}
	fmt.Println(visible)
	if len(os.Args) > 1 {
		return
	}

	// Use the platform defaults for the grandchild's process creation flags.
	child := exec.Command(os.Args[0], "grandchild")
	child.Stdout, child.Stderr = os.Stdout, os.Stderr
	if err := child.Run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
