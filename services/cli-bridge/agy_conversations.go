package main

import (
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
)

func removeAgyConversationFiles(loginDir string) bool {
	home, err := os.OpenRoot(loginDir)
	if err != nil {
		return logAgyConversationDirectoryError(err)
	}
	defer home.Close()
	dir, err := home.OpenRoot(filepath.Join(".gemini", "antigravity-cli", "conversations"))
	if err != nil {
		return logAgyConversationDirectoryError(err)
	}
	defer dir.Close()
	entries, err := fs.ReadDir(dir.FS(), ".")
	if err != nil {
		return logAgyConversationDirectoryError(err)
	}

	databases, sidecars := 0, 0
	blocked := make(map[string]bool)
	clean := true
	// ReadDir sorts by name, so each database is handled before its sidecars.
	for _, entry := range entries {
		name := entry.Name()
		database, isWAL := strings.CutSuffix(name, "-wal")
		if !isWAL {
			database = strings.TrimSuffix(name, "-shm")
		}
		id, databaseSuffix := strings.CutSuffix(database, ".db")
		if !databaseSuffix || !sessionIDPattern.MatchString(id) || !entry.Type().IsRegular() || blocked[database] {
			continue
		}
		if err := dir.Remove(name); err != nil {
			if !errors.Is(err, fs.ErrNotExist) {
				log.Printf("Antigravity conversation file cleanup failed (%v)", err)
				blocked[database] = true
				clean = false
			}
			continue
		}
		if name == database {
			databases++
		} else {
			sidecars++
		}
	}
	if databases+sidecars > 0 {
		log.Printf("Antigravity conversation cleanup removed %d databases and %d SQLite sidecars", databases, sidecars)
	}
	return clean
}

func logAgyConversationDirectoryError(err error) bool {
	if errors.Is(err, fs.ErrNotExist) {
		return true
	}
	log.Printf("Antigravity conversation cleanup could not read the directory (%v)", err)
	return false
}
