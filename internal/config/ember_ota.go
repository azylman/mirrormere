package config

import (
	"fmt"
	"strings"
)

// EmberOTAConfig configures optional same-origin EMBER APK OTA release metadata and download proxying.
type EmberOTAConfig struct {
	Enabled              *bool  `yaml:"enabled,omitempty"`
	ManifestURL          string `yaml:"manifest_url,omitempty"`
	CheckIntervalSeconds *int   `yaml:"check_interval_seconds,omitempty"`
}

// IsEnabled reports whether same-origin EMBER OTA proxying is explicitly enabled (default false).
func (e *EmberOTAConfig) IsEnabled() bool {
	if e == nil {
		return false
	}
	return derefOr(e.Enabled, false)
}

// GetCheckIntervalSeconds returns the manifest cache TTL in seconds (default 300).
// A value of 0 disables caching so every request fetches upstream.
func (e *EmberOTAConfig) GetCheckIntervalSeconds() int {
	if e == nil || e.CheckIntervalSeconds == nil {
		return 300
	}
	return *e.CheckIntervalSeconds
}

var emberOTAAllowedKeys = map[string]bool{keyEnabled: true, "manifest_url": true, "check_interval_seconds": true}

func validateDisplayEmberOTA(e *EmberOTAConfig) error {
	if e == nil {
		return nil
	}
	if err := checkNonNegativeInt(e.CheckIntervalSeconds, "display ember_ota check_interval_seconds"); err != nil {
		return err
	}
	if e.IsEnabled() {
		if !isValidHTTPURL(e.ManifestURL) {
			return fmt.Errorf("display ember_ota manifest_url must be an http(s) URL when enabled (got %q)", e.ManifestURL)
		}
	} else if strings.TrimSpace(e.ManifestURL) != "" && !isValidHTTPURL(e.ManifestURL) {
		return fmt.Errorf("display ember_ota manifest_url must be an http(s) URL (got %q)", e.ManifestURL)
	}
	return nil
}
