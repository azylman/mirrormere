package config

import (
	"errors"
	"path/filepath"
)

// Stage accessors let config_test exercise the production parse and
// instance-validation stages without a package loader or layout fixtures.
var (
	ParseYAMLStage             = parseYAMLStage
	ValidateCoreInstancesStage = validateCoreInstancesStage
	SaveLayoutOverrideInDir    = saveLayoutOverrideInDir
	RemoveLayoutOverrideInDir  = removeLayoutOverrideInDir
)

// SaveLayoutOverrideAtomic writes ov to path atomically using an ephemeral sibling temporary file.
func SaveLayoutOverrideAtomic(path string, ov *LayoutOverrideFile) error {
	if path == "" {
		return errors.New("layout override path cannot be empty")
	}
	return saveLayoutOverrideInDir(filepath.Dir(path), filepath.Base(path), ov)
}

// RemoveLayoutOverride deletes the layout override file at path if present.
func RemoveLayoutOverride(path string) error {
	if path == "" {
		return nil
	}
	return removeLayoutOverrideInDir(filepath.Dir(path), filepath.Base(path))
}
