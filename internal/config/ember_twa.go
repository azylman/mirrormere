package config

import (
	"fmt"
	"regexp"
	"strings"
)

// DefaultEmberTWAPackageName is the default Android application ID authorized by Digital Asset Links.
const DefaultEmberTWAPackageName = "ventures.brock.ember"

var (
	emberTWAAllowedKeys      = map[string]bool{"package_name": true, "sha256_cert_fingerprints": true}
	emberTWAPackageRegex     = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$`)
	emberTWAFingerprintRegex = regexp.MustCompile(`^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){31}$`)
)

// EmberTWAConfig configures Digital Asset Links served at /.well-known/assetlinks.json
// so Chrome Trusted Web Activity verifies the Ember Android app in fullscreen mode.
type EmberTWAConfig struct {
	PackageName            string   `yaml:"package_name,omitempty"`
	SHA256CertFingerprints []string `yaml:"sha256_cert_fingerprints,omitempty"`
}

// IsEnabled reports whether at least one signing certificate fingerprint is configured.
func (e *EmberTWAConfig) IsEnabled() bool {
	return e != nil && len(e.SHA256CertFingerprints) > 0
}

// GetPackageName returns the configured Android package name, defaulting to DefaultEmberTWAPackageName.
func (e *EmberTWAConfig) GetPackageName() string {
	if e == nil {
		return DefaultEmberTWAPackageName
	}
	return trimmedOr(e.PackageName, DefaultEmberTWAPackageName)
}

// GetNormalizedFingerprints returns the configured SHA-256 certificate fingerprints
// trimmed and uppercased in colon-separated hex format.
func (e *EmberTWAConfig) GetNormalizedFingerprints() []string {
	if e == nil || len(e.SHA256CertFingerprints) == 0 {
		return nil
	}
	out := make([]string, len(e.SHA256CertFingerprints))
	for i, fp := range e.SHA256CertFingerprints {
		out[i] = strings.ToUpper(strings.TrimSpace(fp))
	}
	return out
}

func validateDisplayEmberTWA(e *EmberTWAConfig) error {
	if e == nil {
		return nil
	}
	if pkg := strings.TrimSpace(e.PackageName); pkg != "" && !emberTWAPackageRegex.MatchString(pkg) {
		return fmt.Errorf("display ember_twa package_name must be a valid dot-separated Android package name (got %q)", e.PackageName)
	}
	for i, fp := range e.SHA256CertFingerprints {
		if !emberTWAFingerprintRegex.MatchString(strings.TrimSpace(fp)) {
			return fmt.Errorf("display ember_twa sha256_cert_fingerprints[%d] must be a colon-separated 32-byte hex SHA-256 fingerprint (got %q)", i, fp)
		}
	}
	return nil
}
