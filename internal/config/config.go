package config

import (
	"fmt"
	"maps"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

const (
	// DefaultConfigPath is the canonical container filesystem path to the user configuration.
	DefaultConfigPath = "/config/config.yaml"
	keyHeader         = "header"
	keyEnabled        = "enabled"
)

var (
	interpolationRegex = regexp.MustCompile(`\$\{([^}]+)\}`)
	nodeIDRegex        = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)
)

// IsValidNodeID reports whether id is a valid display node identifier safe for use in derived override filenames.
func IsValidNodeID(id string) bool {
	return nodeIDRegex.MatchString(id)
}

func isValidHTTPURL(raw string) bool {
	if raw == "" || raw != strings.TrimSpace(raw) {
		return false
	}
	u, err := url.ParseRequestURI(raw)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

func positiveIntOr(p *int, def int) int {
	if p == nil || *p <= 0 {
		return def
	}
	return *p
}

func trimmedOr(s, def string) string {
	t := strings.TrimSpace(s)
	if t == "" {
		return def
	}
	return t
}

func derefOr[T any](p *T, def T) T {
	if p == nil {
		return def
	}
	return *p
}

func checkPositiveInt(p *int, label string) error {
	if p != nil && *p <= 0 {
		return fmt.Errorf("%s must be positive (got %d)", label, *p)
	}
	return nil
}

func checkNonNegativeInt(p *int, label string) error {
	if p != nil && *p < 0 {
		return fmt.Errorf("%s must be non-negative (got %d)", label, *p)
	}
	return nil
}

func checkLatLon(lat, lon float64, prefix string) error {
	if lat < -90.0 || lat > 90.0 {
		return fmt.Errorf("%s latitude must be between -90 and 90 (got %f)", prefix, lat)
	}
	if lon < -180.0 || lon > 180.0 {
		return fmt.Errorf("%s longitude must be between -180 and 180 (got %f)", prefix, lon)
	}
	return nil
}

// DefaultLayoutOverridePath is the default on-disk layout override file path.
const DefaultLayoutOverridePath = "/data/layout-override.yaml"

// Config represents the root configuration schema of Mirrormere.
type Config struct {
	Host           string          `yaml:"host,omitempty"`
	Port           *int            `yaml:"port,omitempty"`
	Timezone       string          `yaml:"timezone"`
	LocationConfig *LocationConfig `yaml:"location,omitempty"`
	Display        DisplayConfig   `yaml:"display"`
	VoiceHub       *VoiceHubConfig `yaml:"voice_hub,omitempty"`
	ChatLog        *ChatLogConfig  `yaml:"chat_log,omitempty"`

	location *time.Location
}

// NodeWidgetOverride customizes placement defaults for a universal widget on a specific display node.
type NodeWidgetOverride struct {
	ID         string `yaml:"id"`
	Dimensions []int  `yaml:"dimensions,omitempty"`
	Pinned     *bool  `yaml:"pinned,omitempty"`
}

// NightScheduleConfig defines an optional 24-hour HH:MM active window for display power policies.
type NightScheduleConfig struct {
	Start string `yaml:"start,omitempty" json:"start,omitempty"`
	End   string `yaml:"end,omitempty"   json:"end,omitempty"`
}

// AmbientLightConfig configures optional ambient-light-driven display dimming with hysteresis and debounce.
type AmbientLightConfig struct {
	Enabled         bool     `yaml:"enabled,omitempty"          json:"enabled"`
	DarkLux         *float64 `yaml:"dark_lux,omitempty"         json:"dark_lux,omitempty"`
	BrightLux       *float64 `yaml:"bright_lux,omitempty"       json:"bright_lux,omitempty"`
	DebounceSeconds *int     `yaml:"debounce_seconds,omitempty" json:"debounce_seconds,omitempty"`
}

// DisplayPowerConfig configures display power management behavior (none, dim, or sleep) pushed to kiosk clients.
type DisplayPowerConfig struct {
	Mode               string               `yaml:"mode,omitempty"                 json:"mode,omitempty"`
	DimBrightness      *float64             `yaml:"dim_brightness,omitempty"       json:"dim_brightness,omitempty"`
	OverlayOpacity     *float64             `yaml:"overlay_opacity,omitempty"      json:"overlay_opacity,omitempty"`
	IdleTimeoutSeconds *int                 `yaml:"idle_timeout_seconds,omitempty" json:"idle_timeout_seconds,omitempty"`
	NightSchedule      *NightScheduleConfig `yaml:"night_schedule,omitempty"       json:"night_schedule,omitempty"`
	AmbientLight       *AmbientLightConfig  `yaml:"ambient_light,omitempty"        json:"ambient_light,omitempty"`
}

// NodeDisplayConfig overrides display presentation, grid geometry, and widget selection for a named node.
type NodeDisplayConfig struct {
	Grid               *GridConfig          `yaml:"grid,omitempty"`
	HideCursor         *bool                `yaml:"hide_cursor,omitempty"`
	Perf               *bool                `yaml:"perf,omitempty"`
	AllowLayoutEdit    *bool                `yaml:"allow_layout_edit,omitempty"`
	LayoutOverridePath string               `yaml:"layout_override_path,omitempty"`
	Header             *HeaderConfig        `yaml:"header,omitempty"`
	Rotation           *RotationConfig      `yaml:"rotation,omitempty"`
	Power              *DisplayPowerConfig  `yaml:"power,omitempty"`
	Video              *DisplayVideoConfig  `yaml:"video,omitempty"`
	Widgets            []NodeWidgetOverride `yaml:"widgets,omitempty"`
}

// DisplayConfig specifies visual presentation, rotation parameters, and active widget instances.
type DisplayConfig struct {
	HideCursor         bool                         `yaml:"hide_cursor,omitempty"`
	Perf               bool                         `yaml:"perf,omitempty"`
	RemoteURL          string                       `yaml:"remote_url,omitempty"`
	AllowLayoutEdit    *bool                        `yaml:"allow_layout_edit,omitempty"`
	LayoutOverridePath string                       `yaml:"layout_override_path,omitempty"`
	Rotation           RotationConfig               `yaml:"rotation"`
	Header             HeaderConfig                 `yaml:"header"`
	Grid               GridConfig                   `yaml:"grid"`
	Widgets            []WidgetConfig               `yaml:"widgets"`
	Nodes              map[string]NodeDisplayConfig `yaml:"nodes,omitempty"`
	Theme              *ThemeConfig                 `yaml:"theme,omitempty"`
	Voice              *DisplayVoiceConfig          `yaml:"voice,omitempty"`
	Power              *DisplayPowerConfig          `yaml:"power,omitempty"`
	Video              *DisplayVideoConfig          `yaml:"video,omitempty"`
	EmberOTA           *EmberOTAConfig              `yaml:"ember_ota,omitempty"`
	EmberTWA           *EmberTWAConfig              `yaml:"ember_twa,omitempty"`
}

// ResolvePowerForNode returns the effective display power configuration for nodeID.
// A node-level override takes precedence over the display-level default; returns nil if neither is set.
func (dc DisplayConfig) ResolvePowerForNode(nodeID string) *DisplayPowerConfig {
	if nodeID != "" {
		if node, ok := dc.Nodes[nodeID]; ok && node.Power != nil {
			return node.Power
		}
	}
	return dc.Power
}

// IsLayoutEditAllowed returns true if live canvas layout editing is permitted (default true).
func (dc DisplayConfig) IsLayoutEditAllowed() bool {
	return derefOr(dc.AllowLayoutEdit, true)
}

func (dc DisplayConfig) isLayoutEditAllowedForNode(nodeID string) bool {
	if nodeID != "" {
		if node, ok := dc.Nodes[nodeID]; ok && node.AllowLayoutEdit != nil {
			return *node.AllowLayoutEdit
		}
	}
	return dc.IsLayoutEditAllowed()
}

// GetLayoutOverridePath returns the target layout override path (default /data/layout-override.yaml).
func (dc DisplayConfig) GetLayoutOverridePath() string {
	return trimmedOr(dc.LayoutOverridePath, DefaultLayoutOverridePath)
}

func deriveNodeOverridePath(basePath, nodeID string) string {
	if nodeID == "" || basePath == "" {
		return basePath
	}
	dir := filepath.Dir(basePath)
	ext := filepath.Ext(basePath)
	stem := strings.TrimSuffix(filepath.Base(basePath), ext)
	return filepath.Join(dir, stem+"-"+nodeID+ext)
}

// GetLayoutOverridePathForNode returns the override path for nodeID: the base path when empty,
// the node's explicit layout_override_path when set, or <dir>/<stem>-<nodeID><ext>.
func (dc DisplayConfig) GetLayoutOverridePathForNode(nodeID string) string {
	base := dc.GetLayoutOverridePath()
	if nodeID == "" {
		return base
	}
	if node, ok := dc.Nodes[nodeID]; ok {
		if explicit := strings.TrimSpace(node.LayoutOverridePath); explicit != "" {
			return explicit
		}
	}
	return deriveNodeOverridePath(base, nodeID)
}

// DisplayVoiceConfig configures voice visuals on the display.
type DisplayVoiceConfig struct {
	Waveform *VoiceWaveformConfig `yaml:"waveform,omitempty"`
}

// VoiceWaveformConfig configures the waveform mouth fed by the ear daemon's /levels stream.
type VoiceWaveformConfig struct {
	Enabled   *bool    `yaml:"enabled,omitempty"`
	LevelsURL string   `yaml:"levels_url,omitempty"`
	Gain      *float64 `yaml:"gain,omitempty"`
}

// IsEnabled returns true if the voice waveform mouth is explicitly enabled.
func (vw *VoiceWaveformConfig) IsEnabled() bool {
	if vw == nil {
		return false
	}
	return derefOr(vw.Enabled, false)
}

// GetLevelsURL returns the ear daemon's levels stream URL (default: http://127.0.0.1:8765/levels).
func (vw *VoiceWaveformConfig) GetLevelsURL() string {
	if vw == nil {
		return "http://127.0.0.1:8765/levels"
	}
	return trimmedOr(vw.LevelsURL, "http://127.0.0.1:8765/levels")
}

// GetGain returns the waveform amplification factor (default: 2.2).
func (vw *VoiceWaveformConfig) GetGain() float64 {
	if vw == nil {
		return 2.2
	}
	return derefOr(vw.Gain, 2.2)
}

// LocationConfig defines physical coordinates and location name for the device/household.
type LocationConfig struct {
	Name      string   `yaml:"name,omitempty"`
	Latitude  *float64 `yaml:"latitude,omitempty"`
	Longitude *float64 `yaml:"longitude,omitempty"`
}

// GetLatitude returns the latitude, or 0 if unset or nil.
func (lc *LocationConfig) GetLatitude() float64 {
	if lc == nil {
		return 0
	}
	return derefOr(lc.Latitude, 0)
}

// GetLongitude returns the longitude, or 0 if unset or nil.
func (lc *LocationConfig) GetLongitude() float64 {
	if lc == nil {
		return 0
	}
	return derefOr(lc.Longitude, 0)
}

// Theme modes accepted in display.theme.mode. ThemeModeDay and
// ThemeModeNight are also the resolved themes broadcast to clients.
const (
	ThemeModeAuto  = "auto"
	ThemeModeDay   = "day"
	ThemeModeNight = "night"
)

// ThemeConfig defines visual theme mode and Day/Night switching behavior.
type ThemeConfig struct {
	Mode       string `yaml:"mode,omitempty"`        // "auto", "day", "night"
	NightStart string `yaml:"night_start,omitempty"` // optional 24-hour HH:MM start of night window in "auto" mode
	NightEnd   string `yaml:"night_end,omitempty"`   // optional 24-hour HH:MM end of night window in "auto" mode
}

// GetMode returns the configured theme mode, defaulting to "day" if unspecified.
func (tc *ThemeConfig) GetMode() string {
	if tc == nil {
		return ThemeModeDay
	}
	return strings.ToLower(trimmedOr(tc.Mode, ThemeModeDay))
}

// HasNightSchedule reports whether either night_start or night_end is configured.
func (tc *ThemeConfig) HasNightSchedule() bool {
	if tc == nil {
		return false
	}
	return strings.TrimSpace(tc.NightStart) != "" || strings.TrimSpace(tc.NightEnd) != ""
}

func parseTwoDigits(a, b byte, maxVal int) (int, bool) {
	if a < '0' || a > '9' || b < '0' || b > '9' {
		return 0, false
	}
	v := int(a-'0')*10 + int(b-'0')
	return v, v <= maxVal
}

// ParseClockHHMM parses a strict 24-hour "HH:MM" clock time into minutes since midnight.
func ParseClockHHMM(s string) (int, error) {
	s = strings.TrimSpace(s)
	if len(s) != 5 || s[2] != ':' {
		return 0, fmt.Errorf("invalid clock time %q: must be 24-hour HH:MM", s)
	}
	h, hOK := parseTwoDigits(s[0], s[1], 23)
	m, mOK := parseTwoDigits(s[3], s[4], 59)
	if !hOK || !mOK {
		return 0, fmt.Errorf("invalid clock time %q: must be 24-hour HH:MM (00:00..23:59)", s)
	}
	return h*60 + m, nil
}

// IsNightAt reports whether t falls within the configured [night_start, night_end) window.
// The second return value is false when tc is nil or no valid schedule is configured.
func (tc *ThemeConfig) IsNightAt(t time.Time) (active bool, configured bool) {
	if !tc.HasNightSchedule() {
		return false, false
	}
	startMins, errStart := ParseClockHHMM(tc.NightStart)
	endMins, errEnd := ParseClockHHMM(tc.NightEnd)
	if errStart != nil || errEnd != nil || startMins == endMins {
		return false, false
	}
	nowMins := t.Hour()*60 + t.Minute()
	if startMins > endMins {
		return nowMins >= startMins || nowMins < endMins, true
	}
	return nowMins >= startMins && nowMins < endMins, true
}

// GetLocationConfig returns the top-level device location configuration, or nil if unset.
func (c *Config) GetLocationConfig() *LocationConfig {
	if c == nil {
		return nil
	}
	return c.LocationConfig
}

// RotationConfig configures screen advance and pause intervals.
type RotationConfig struct {
	IntervalSeconds      *int `yaml:"interval_seconds,omitempty"`
	PauseDurationSeconds *int `yaml:"pause_duration_seconds,omitempty"`
}

// HeaderConfig configures the persistent glance banner at the top of the display.
type HeaderConfig struct {
	Enabled  *bool                `yaml:"enabled,omitempty"`
	Elements []string             `yaml:"elements,omitempty"`
	Weather  *HeaderWeatherConfig `yaml:"weather,omitempty"`
	Video    *HeaderVideoConfig   `yaml:"video,omitempty"`
}

// HeaderVideoConfig configures the header action button for expanding fullscreen video streams.
type HeaderVideoConfig struct {
	Enabled    *bool  `yaml:"enabled,omitempty"`
	StreamID   string `yaml:"stream_id,omitempty"`
	StreamURL  string `yaml:"stream_url,omitempty"`
	ControlURL string `yaml:"control_url,omitempty"`
	Type       string `yaml:"type,omitempty"`
}

// IsEnabled returns true if the header video button is explicitly enabled.
func (hv *HeaderVideoConfig) IsEnabled() bool {
	if hv == nil {
		return false
	}
	return derefOr(hv.Enabled, false)
}

// GetStreamID returns the configured stream identifier (default: "chromecast").
func (hv *HeaderVideoConfig) GetStreamID() string {
	if hv == nil {
		return "chromecast"
	}
	return trimmedOr(hv.StreamID, "chromecast")
}

// GetType returns the configured stream type (default: "webrtc").
func (hv *HeaderVideoConfig) GetType() string {
	if hv == nil {
		return "webrtc"
	}
	return trimmedOr(hv.Type, "webrtc")
}

// HeaderWeatherConfig configures the autonomous top-banner weather poller. Latitude, Longitude
// and Location are not YAML keys: applyConfiguredLocation copies them from the top-level location.
type HeaderWeatherConfig struct {
	RefreshIntervalSeconds *int    `yaml:"refresh_interval_seconds,omitempty"`
	Latitude               float64 `yaml:"-"`
	Longitude              float64 `yaml:"-"`
	Units                  string  `yaml:"units,omitempty"`
	Location               string  `yaml:"-"`
}

// GetRefreshIntervalSeconds returns the weather polling cadence in seconds (default: 900).
func (hw *HeaderWeatherConfig) GetRefreshIntervalSeconds() int {
	if hw == nil {
		return 900
	}
	return derefOr(hw.RefreshIntervalSeconds, 900)
}

// GridConfig defines the discrete tile geometry (6x2 landscape or 3x6 portrait).
type GridConfig struct {
	Columns int `yaml:"columns,omitempty"`
	Rows    int `yaml:"rows,omitempty"`
}

func validateGridAndWidgetDimensions(grid GridConfig, widgetID string, dims []int) error {
	if (grid.Columns != 6 || grid.Rows != 2) && (grid.Columns != 3 || grid.Rows != 6) {
		return fmt.Errorf("grid dimensions must be 6x2 or 3x6 (got %dx%d)", grid.Columns, grid.Rows)
	}
	if len(dims) == 0 {
		return nil
	}
	if len(dims) != 2 {
		return fmt.Errorf("widget '%s': dimensions must contain exactly 2 integers: [cols, rows]", widgetID)
	}
	cols, rows := dims[0], dims[1]
	if cols < 1 || cols > grid.Columns || rows < 1 || rows > grid.Rows {
		return fmt.Errorf("widget '%s': invalid dimensions [%d, %d]: cols must be 1..%d, rows must be 1..%d", widgetID, cols, rows, grid.Columns, grid.Rows)
	}
	return nil
}

// WidgetConfig declares a self-contained widget instance with placement and domain settings.
type WidgetConfig struct {
	ID                     string            `yaml:"id"`
	Type                   string            `yaml:"type"`
	Dimensions             []int             `yaml:"dimensions,omitempty"`
	Pinned                 bool              `yaml:"pinned"`
	RefreshIntervalSeconds *int              `yaml:"refresh_interval_seconds,omitempty"`
	Endpoint               string            `yaml:"endpoint,omitempty"`
	Method                 string            `yaml:"method,omitempty"`
	TokenEnv               string            `yaml:"token_env,omitempty"`
	Token                  string            `yaml:"-"` // Resolved secret populated from TokenEnv
	Secrets                map[string]string `yaml:"-"` // Resolved secrets populated from *_env keys in Config
	Config                 map[string]any    `yaml:"config,omitempty"`
}

// ChatLogConfig tunes the in-memory conversation store behind the chat-log
// widget (nothing is persisted). Changes take effect on restart.
type ChatLogConfig struct {
	// TTLMinutes is how long a message stays visible (default 20).
	TTLMinutes *int `yaml:"ttl_minutes,omitempty"`
	// MaxMessagesPerNode caps retained messages per voice node (default 50).
	MaxMessagesPerNode *int `yaml:"max_messages_per_node,omitempty"`
}

// GetTTL returns the message lifetime (default: 20 minutes).
func (c *ChatLogConfig) GetTTL() time.Duration {
	if c == nil {
		return 20 * time.Minute
	}
	return time.Duration(positiveIntOr(c.TTLMinutes, 20)) * time.Minute
}

// GetMaxMessagesPerNode returns the per-node message cap (default: 50).
func (c *ChatLogConfig) GetMaxMessagesPerNode() int {
	if c == nil {
		return 50
	}
	return positiveIntOr(c.MaxMessagesPerNode, 50)
}

// VoiceHubConfig configures the LAN voice pipeline coordinator.
type VoiceHubConfig struct {
	Enabled             bool   `yaml:"enabled"`
	STTURL              string `yaml:"stt_url,omitempty"`
	BrainURL            string `yaml:"brain_url,omitempty"`
	BrainTimeoutSeconds *int   `yaml:"brain_timeout_seconds,omitempty"`
	TTSURL              string `yaml:"tts_url,omitempty"`
	TTSVoice            string `yaml:"tts_voice,omitempty"`
	TTSModel            string `yaml:"tts_model,omitempty"`
	TTSTimeoutSeconds   *int   `yaml:"tts_timeout_seconds,omitempty"`

	// SpeakerID enables matching each utterance against enrolled voice
	// fingerprints. Optional: when absent,
	// every turn carries an empty speaker.
	SpeakerID *SpeakerIDConfig `yaml:"speaker_id,omitempty"`

	// FastPath optionally routes each transcript to a deterministic intent
	// endpoint (POST /intent) before the brain. Absent or an empty url means
	// the feature is off and the hub never calls out.
	FastPath *FastPathConfig `yaml:"fast_path,omitempty"`
}

// FastPathConfig configures the optional deterministic voice fast path.
type FastPathConfig struct {
	// URL is the full POST /intent endpoint. Empty disables the fast path.
	URL string `yaml:"url,omitempty"`
	// TimeoutMS bounds the wait for the response headers (default 800). A
	// slower answer counts as no match and the turn goes to the brain.
	TimeoutMS *int `yaml:"timeout_ms,omitempty"`
}

// IsEnabled reports whether a fast-path URL is configured.
func (f *FastPathConfig) IsEnabled() bool {
	return f != nil && strings.TrimSpace(f.URL) != ""
}

// GetTimeoutMS returns the fast-path response timeout in milliseconds (default: 800).
func (f *FastPathConfig) GetTimeoutMS() int {
	if f == nil {
		return 800
	}
	return positiveIntOr(f.TimeoutMS, 800)
}

// SpeakerFingerprint is one enrolled speaker voiceprint centroid.
type SpeakerFingerprint struct {
	ID        string    `yaml:"id"        json:"id"`
	Embedding []float64 `yaml:"embedding" json:"embedding"`
}

// SpeakerIDConfig configures voice-fingerprint speaker matching.
type SpeakerIDConfig struct {
	// EmbedURL is an HTTP endpoint that accepts a raw WAV body and returns
	// {"embedding": [float...], "model": "<model id>"}.
	EmbedURL string `yaml:"embed_url"`
	// Model is the embedding model the fingerprints were generated with.
	// Embeddings from different models are not comparable.
	Model string `yaml:"model,omitempty"`
	// Speakers is the list of enrolled speaker fingerprints configured inline.
	Speakers []SpeakerFingerprint `yaml:"speakers,omitempty"`
	// Threshold is the minimum cosine similarity to accept a match (default 0.70).
	Threshold *float64 `yaml:"threshold,omitempty"`
	// TimeoutSeconds bounds the embed call (default 5).
	TimeoutSeconds *int `yaml:"timeout_seconds,omitempty"`
}

// IsEnabled reports whether speaker matching is configured with at least one enrolled speaker.
func (s *SpeakerIDConfig) IsEnabled() bool {
	return s != nil && strings.TrimSpace(s.EmbedURL) != "" && len(s.Speakers) > 0
}

// GetThreshold returns the match threshold (default: 0.70).
func (s *SpeakerIDConfig) GetThreshold() float64 {
	if s == nil {
		return 0.70
	}
	return derefOr(s.Threshold, 0.70)
}

// GetTimeoutSeconds returns the embed timeout in seconds (default: 5).
func (s *SpeakerIDConfig) GetTimeoutSeconds() int {
	if s == nil {
		return 5
	}
	return positiveIntOr(s.TimeoutSeconds, 5)
}

// IsEnabled reports whether the voice hub is enabled.
func (vh *VoiceHubConfig) IsEnabled() bool {
	return vh != nil && vh.Enabled
}

// GetBrainTimeoutSeconds returns the brain deliberation timeout in seconds (default: 30).
func (vh *VoiceHubConfig) GetBrainTimeoutSeconds() int {
	if vh == nil {
		return 30
	}
	return positiveIntOr(vh.BrainTimeoutSeconds, 30)
}

// GetTTSTimeoutSeconds returns the TTS synthesis timeout in seconds (default: 10).
func (vh *VoiceHubConfig) GetTTSTimeoutSeconds() int {
	if vh == nil {
		return 10
	}
	return positiveIntOr(vh.TTSTimeoutSeconds, 10)
}

// GetTTSVoice returns the voice model identifier (default: "af_bella").
func (vh *VoiceHubConfig) GetTTSVoice() string {
	if vh == nil {
		return "af_bella"
	}
	return trimmedOr(vh.TTSVoice, "af_bella")
}

// GetTTSModel returns the TTS engine/model identifier (default: "kokoro").
func (vh *VoiceHubConfig) GetTTSModel() string {
	if vh == nil {
		return "kokoro"
	}
	return trimmedOr(vh.TTSModel, "kokoro")
}

// Location returns the validated IANA time.Location pointer for the household.
func (c *Config) Location() *time.Location {
	if c.location != nil {
		return c.location
	}
	loc, err := time.LoadLocation(c.Timezone)
	if err != nil {
		return time.UTC
	}
	c.location = loc
	return loc
}

// GetIntervalSeconds returns rotation interval in seconds (default: 30).
func (r *RotationConfig) GetIntervalSeconds() int {
	if r == nil {
		return 30
	}
	return derefOr(r.IntervalSeconds, 30)
}

// GetPauseDurationSeconds returns touch interaction pause duration in seconds (default: 120).
func (r *RotationConfig) GetPauseDurationSeconds() int {
	if r == nil {
		return 120
	}
	return derefOr(r.PauseDurationSeconds, 120)
}

// IsEnabled returns whether the top banner header is active (default: true).
func (h *HeaderConfig) IsEnabled() bool {
	if h == nil {
		return true
	}
	return derefOr(h.Enabled, true)
}

// DefaultHeaderElements returns the standard header elements if none specified.
func DefaultHeaderElements() []string {
	return []string{"clock", "date", "weather_badge", "sync_status"}
}

func checkNodeForInterpolation(node *yaml.Node) error {
	if node == nil {
		return nil
	}
	if node.Kind == yaml.ScalarNode && interpolationRegex.MatchString(node.Value) {
		return fmt.Errorf("line %d: arbitrary '${...}' string interpolation is prohibited in '%s'; use explicit '*_env' keys instead (e.g. token_env, url_env)", node.Line, node.Value)
	}
	for _, child := range node.Content {
		if err := checkNodeForInterpolation(child); err != nil {
			return err
		}
	}
	return nil
}

func validateStructuralKeys(root *yaml.Node) error {
	if len(root.Content) == 0 {
		return fmt.Errorf("configuration file is empty")
	}
	topNode := root.Content[0]
	if topNode.Kind != yaml.MappingNode {
		return fmt.Errorf("configuration root must be a YAML mapping")
	}
	for i := 0; i < len(topNode.Content); i += 2 {
		keyNode, valNode := topNode.Content[i], topNode.Content[i+1]
		switch key := keyNode.Value; key {
		case "screens":
			return fmt.Errorf("line %d: configuration contains disallowed top-level key 'screens': screens are dynamically computed by the 6x2 layout solver", keyNode.Line)
		case "providers":
			return fmt.Errorf("line %d: configuration contains disallowed top-level key 'providers': widget instances configure their own data sources under display.widgets", keyNode.Line)
		case keyHeader:
			return fmt.Errorf("line %d: configuration contains disallowed top-level key 'header': header must be configured under display.header", keyNode.Line)
		case "timezone", "host", "port", "voice_hub", "chat_log", "location":
		case "display":
			if valNode.Kind == yaml.MappingNode {
				if err := validateDisplayKeys(valNode); err != nil {
					return err
				}
			}
		default:
			return fmt.Errorf("line %d: unknown or disallowed top-level key '%s'", keyNode.Line, key)
		}
	}
	return nil
}

// validateVoiceKeys rejects unknown keys under display.voice and display.voice.waveform,
// so a typo such as levles_url fails validation instead of being silently ignored.
func validateVoiceKeys(voiceNode *yaml.Node) error {
	if voiceNode.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(voiceNode.Content); i += 2 {
		keyNode, valNode := voiceNode.Content[i], voiceNode.Content[i+1]
		if keyNode.Value != "waveform" {
			return fmt.Errorf("line %d: unknown key '%s' under display.voice", keyNode.Line, keyNode.Value)
		}
		if valNode.Kind != yaml.MappingNode {
			continue
		}
		for j := 0; j+1 < len(valNode.Content); j += 2 {
			wk := valNode.Content[j]
			switch wk.Value {
			case keyEnabled, "levels_url", "gain":
			default:
				return fmt.Errorf("line %d: unknown key '%s' under display.voice.waveform", wk.Line, wk.Value)
			}
		}
	}
	return nil
}

// validateHeaderWeatherKeys rejects the removed display.header.weather latitude, longitude and
// location keys: coordinates come only from the top-level location block.
func validateHeaderWeatherKeys(headerNode *yaml.Node) error {
	if headerNode.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(headerNode.Content); i += 2 {
		weatherNode := headerNode.Content[i+1]
		if headerNode.Content[i].Value != "weather" || weatherNode.Kind != yaml.MappingNode {
			continue
		}
		for j := 0; j+1 < len(weatherNode.Content); j += 2 {
			switch wk := weatherNode.Content[j]; wk.Value {
			case "latitude", "longitude", "location":
				return fmt.Errorf("line %d: display.header.weather key '%s' was removed: set coordinates under the top-level location", wk.Line, wk.Value)
			}
		}
	}
	return nil
}

func validateNodeWidgetsKeys(nodeID string, widgetsNode *yaml.Node) error {
	if widgetsNode.Kind != yaml.SequenceNode {
		return nil
	}
	for _, item := range widgetsNode.Content {
		if item.Kind != yaml.MappingNode {
			continue
		}
		for i := 0; i+1 < len(item.Content); i += 2 {
			wk := item.Content[i]
			switch wk.Value {
			case "id", "dimensions", "pinned":
			default:
				return fmt.Errorf("line %d: unknown key '%s' under display.nodes.%s.widgets", wk.Line, wk.Value, nodeID)
			}
		}
	}
	return nil
}

func validateMappingKeys(node *yaml.Node, path string, allowed map[string]bool) error {
	if node.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(node.Content); i += 2 {
		kn := node.Content[i]
		if !allowed[kn.Value] {
			return fmt.Errorf("line %d: unknown key '%s' under %s", kn.Line, kn.Value, path)
		}
	}
	return nil
}

var (
	nightScheduleAllowedKeys = map[string]bool{"start": true, "end": true}
	ambientLightAllowedKeys  = map[string]bool{"enabled": true, "dark_lux": true, "bright_lux": true, "debounce_seconds": true}
)

func validatePowerKeys(powerNode *yaml.Node, path string) error {
	if powerNode.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(powerNode.Content); i += 2 {
		keyNode, valNode := powerNode.Content[i], powerNode.Content[i+1]
		switch keyNode.Value {
		case "mode", "dim_brightness", "overlay_opacity", "idle_timeout_seconds":
		case "night_schedule":
			if err := validateMappingKeys(valNode, path+".night_schedule", nightScheduleAllowedKeys); err != nil {
				return err
			}
		case "ambient_light":
			if err := validateMappingKeys(valNode, path+".ambient_light", ambientLightAllowedKeys); err != nil {
				return err
			}
		default:
			return fmt.Errorf("line %d: unknown key '%s' under %s", keyNode.Line, keyNode.Value, path)
		}
	}
	return nil
}

func validateSingleNodeKeys(nodeID string, nodeCfg *yaml.Node) error {
	if nodeCfg.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(nodeCfg.Content); i += 2 {
		keyNode, valNode := nodeCfg.Content[i], nodeCfg.Content[i+1]
		switch key := keyNode.Value; key {
		case keyHeader:
			if err := validateHeaderWeatherKeys(valNode); err != nil {
				return err
			}
		case "power":
			if err := validatePowerKeys(valNode, "display.nodes."+nodeID+".power"); err != nil {
				return err
			}
		case "video":
			if err := validateMappingKeys(valNode, "display.nodes."+nodeID+".video", displayVideoAllowedKeys); err != nil {
				return err
			}
		case "widgets":
			if err := validateNodeWidgetsKeys(nodeID, valNode); err != nil {
				return err
			}
		case "grid", "hide_cursor", "perf", "allow_layout_edit", "layout_override_path", "rotation":
		default:
			return fmt.Errorf("line %d: unknown key '%s' under display.nodes.%s", keyNode.Line, key, nodeID)
		}
	}
	return nil
}

func validateNodesKeys(nodesNode *yaml.Node) error {
	if nodesNode.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(nodesNode.Content); i += 2 {
		if err := validateSingleNodeKeys(nodesNode.Content[i].Value, nodesNode.Content[i+1]); err != nil {
			return err
		}
	}
	return nil
}

func validateDisplayKeys(displayNode *yaml.Node) error {
	for i := 0; i < len(displayNode.Content); i += 2 {
		keyNode := displayNode.Content[i]
		switch key := keyNode.Value; key {
		case "voice":
			if err := validateVoiceKeys(displayNode.Content[i+1]); err != nil {
				return err
			}
		case keyHeader:
			if err := validateHeaderWeatherKeys(displayNode.Content[i+1]); err != nil {
				return err
			}
		case "power":
			if err := validatePowerKeys(displayNode.Content[i+1], "display.power"); err != nil {
				return err
			}
		case "video":
			if err := validateMappingKeys(displayNode.Content[i+1], "display.video", displayVideoAllowedKeys); err != nil {
				return err
			}
		case "ember_ota":
			if err := validateMappingKeys(displayNode.Content[i+1], "display.ember_ota", emberOTAAllowedKeys); err != nil {
				return err
			}
		case "ember_twa":
			if err := validateMappingKeys(displayNode.Content[i+1], "display.ember_twa", emberTWAAllowedKeys); err != nil {
				return err
			}
		case "nodes":
			if err := validateNodesKeys(displayNode.Content[i+1]); err != nil {
				return err
			}
		case "rotation", "grid", "widgets", "hide_cursor", "perf", "remote_url", "theme", "allow_layout_edit", "layout_override_path":
		default:
			return fmt.Errorf("line %d: unknown key '%s' under display", keyNode.Line, key)
		}
	}
	return nil
}

func (c *Config) applyWeatherForecastDefaults(lat, lon float64, name string) {
	for i := range c.Display.Widgets {
		w := &c.Display.Widgets[i]
		if w.Type != "weather-forecast" {
			continue
		}
		if w.Config == nil {
			w.Config = make(map[string]any)
		}
		if w.Config["latitude"] == nil {
			w.Config["latitude"] = lat
		}
		if w.Config["longitude"] == nil {
			w.Config["longitude"] = lon
		}
		if w.Config["name"] == nil && w.Config["location_name"] == nil && name != "" {
			w.Config["location_name"] = name
		}
	}
}

func (c *Config) applyLocationDefaults() {
	lc := c.LocationConfig
	if lc != nil && lc.Latitude != nil && lc.Longitude != nil {
		c.applyConfiguredLocation(*lc.Latitude, *lc.Longitude, lc.Name)
	}
}

func (c *Config) applyConfiguredLocation(lat, lon float64, name string) {
	if hw := c.Display.Header.Weather; hw != nil {
		hw.Latitude, hw.Longitude, hw.Location = lat, lon, name
	}
	for _, node := range c.Display.Nodes {
		if node.Header != nil && node.Header.Weather != nil {
			node.Header.Weather.Latitude, node.Header.Weather.Longitude, node.Header.Weather.Location = lat, lon, name
		}
	}
	c.applyWeatherForecastDefaults(lat, lon, name)
}

func applyWeatherDefaults(hw *HeaderWeatherConfig) {
	if hw == nil {
		return
	}
	if hw.Units == "" {
		hw.Units = "imperial"
	}
	if hw.RefreshIntervalSeconds == nil {
		defaultInterval := 900
		hw.RefreshIntervalSeconds = &defaultInterval
	}
}

func (c *Config) applyHeaderAndThemeDefaults() {
	applyWeatherDefaults(c.Display.Header.Weather)
	for _, node := range c.Display.Nodes {
		if node.Header != nil {
			applyWeatherDefaults(node.Header.Weather)
		}
	}

	if c.Display.Theme == nil {
		c.Display.Theme = &ThemeConfig{Mode: ThemeModeDay}
	} else if c.Display.Theme.Mode == "" {
		c.Display.Theme.Mode = ThemeModeDay
	}

	if c.Display.Header.Elements == nil {
		c.Display.Header.Elements = DefaultHeaderElements()
	}
}

func (c *Config) applyDefaults() {
	if c.Display.Grid.Columns == 0 {
		c.Display.Grid.Columns = 6
	}
	if c.Display.Grid.Rows == 0 {
		c.Display.Grid.Rows = 2
	}

	c.applyLocationDefaults()
	c.applyHeaderAndThemeDefaults()
}

func validateThemeSchedule(tc *ThemeConfig) error {
	if !tc.HasNightSchedule() {
		return nil
	}
	if strings.TrimSpace(tc.NightStart) == "" || strings.TrimSpace(tc.NightEnd) == "" {
		return fmt.Errorf("theme night_start and night_end must both be set when configuring a night schedule")
	}
	startMins, err := ParseClockHHMM(tc.NightStart)
	if err != nil {
		return fmt.Errorf("invalid theme night_start: %w", err)
	}
	endMins, err := ParseClockHHMM(tc.NightEnd)
	if err != nil {
		return fmt.Errorf("invalid theme night_end: %w", err)
	}
	if startMins == endMins {
		return fmt.Errorf("theme night_start and night_end must not be equal (%s)", strings.TrimSpace(tc.NightStart))
	}
	return nil
}

func (c *Config) validateTheme() error {
	tc := c.Display.Theme
	if tc == nil {
		return nil
	}
	mode := tc.GetMode()
	switch mode {
	case ThemeModeAuto, ThemeModeDay, ThemeModeNight:
	default:
		return fmt.Errorf("invalid theme mode '%s': must be one of auto, day, night", tc.Mode)
	}
	if err := validateThemeSchedule(tc); err != nil {
		return err
	}
	if mode == ThemeModeAuto && !tc.HasNightSchedule() {
		locCfg := c.GetLocationConfig()
		if locCfg == nil || locCfg.Latitude == nil || locCfg.Longitude == nil {
			return fmt.Errorf("theme mode 'auto' requires location coordinates (latitude and longitude) to be configured")
		}
	}
	return nil
}

func validateHeaderWeatherConfig(hw *HeaderWeatherConfig, labelPrefix string) error {
	if hw == nil {
		return nil
	}
	if err := checkPositiveInt(hw.RefreshIntervalSeconds, labelPrefix+"header weather refresh_interval_seconds"); err != nil {
		return err
	}
	switch strings.ToLower(hw.Units) {
	case "imperial", "metric":
		return nil
	default:
		return fmt.Errorf("invalid %sheader weather units '%s': must be 'imperial' or 'metric'", labelPrefix, hw.Units)
	}
}

func (c *Config) validateHeaderWeather() error {
	return validateHeaderWeatherConfig(c.Display.Header.Weather, "")
}

func (c *Config) validateDisplayVoice() error {
	v := c.Display.Voice
	if v == nil || v.Waveform == nil {
		return nil
	}
	vw := v.Waveform
	if strings.TrimSpace(vw.LevelsURL) != "" && !isValidHTTPURL(vw.LevelsURL) {
		return fmt.Errorf("display voice waveform levels_url must be an http(s) URL (got %q)", vw.LevelsURL)
	}
	if vw.Gain != nil && !(*vw.Gain > 0) {
		return fmt.Errorf("display voice waveform gain must be positive (got %v)", *vw.Gain)
	}
	return nil
}

func checkUnitFloat(p *float64, minVal float64, label string) error {
	if p == nil {
		return nil
	}
	if math.IsNaN(*p) || math.IsInf(*p, 0) || *p < minVal || *p > 1.0 {
		return fmt.Errorf("%s must be between %v and 1 (got %v)", label, minVal, *p)
	}
	return nil
}

func validatePowerNightSchedule(ns *NightScheduleConfig, labelPrefix string) error {
	if ns == nil {
		return nil
	}
	if strings.TrimSpace(ns.Start) != "" {
		if _, err := ParseClockHHMM(ns.Start); err != nil {
			return fmt.Errorf("invalid %spower night_schedule.start: %w", labelPrefix, err)
		}
	}
	if strings.TrimSpace(ns.End) != "" {
		if _, err := ParseClockHHMM(ns.End); err != nil {
			return fmt.Errorf("invalid %spower night_schedule.end: %w", labelPrefix, err)
		}
	}
	return nil
}

func validatePowerAmbientLight(al *AmbientLightConfig, labelPrefix string) error {
	if al == nil {
		return nil
	}
	if al.DarkLux != nil && (math.IsNaN(*al.DarkLux) || math.IsInf(*al.DarkLux, 0) || *al.DarkLux < 0) {
		return fmt.Errorf("%spower ambient_light.dark_lux must be non-negative (got %v)", labelPrefix, *al.DarkLux)
	}
	if al.BrightLux != nil && (math.IsNaN(*al.BrightLux) || math.IsInf(*al.BrightLux, 0) || *al.BrightLux < 0) {
		return fmt.Errorf("%spower ambient_light.bright_lux must be non-negative (got %v)", labelPrefix, *al.BrightLux)
	}
	if al.DarkLux != nil && al.BrightLux != nil && *al.BrightLux < *al.DarkLux {
		return fmt.Errorf("%spower ambient_light.bright_lux (%v) must be >= dark_lux (%v)", labelPrefix, *al.BrightLux, *al.DarkLux)
	}
	return checkNonNegativeInt(al.DebounceSeconds, labelPrefix+"power ambient_light.debounce_seconds")
}

func validateDisplayPowerConfig(p *DisplayPowerConfig, labelPrefix string) error {
	if p == nil {
		return nil
	}
	switch p.Mode {
	case "", "none", "dim", "sleep":
	default:
		return fmt.Errorf("%spower mode must be one of none, dim, sleep (got %q)", labelPrefix, p.Mode)
	}
	if err := checkUnitFloat(p.DimBrightness, 0.01, labelPrefix+"power dim_brightness"); err != nil {
		return err
	}
	if err := checkUnitFloat(p.OverlayOpacity, 0.0, labelPrefix+"power overlay_opacity"); err != nil {
		return err
	}
	if err := checkNonNegativeInt(p.IdleTimeoutSeconds, labelPrefix+"power idle_timeout_seconds"); err != nil {
		return err
	}
	if err := validatePowerNightSchedule(p.NightSchedule, labelPrefix); err != nil {
		return err
	}
	return validatePowerAmbientLight(p.AmbientLight, labelPrefix)
}

func (c *Config) validateDisplayAndHeader() error {
	if err := validateGridAndWidgetDimensions(c.Display.Grid, "", nil); err != nil {
		return err
	}

	if err := checkNonNegativeInt(c.Display.Rotation.IntervalSeconds, "rotation interval_seconds"); err != nil {
		return err
	}
	if err := checkNonNegativeInt(c.Display.Rotation.PauseDurationSeconds, "rotation pause_duration_seconds"); err != nil {
		return err
	}
	if lc := c.LocationConfig; lc != nil && (lc.Latitude != nil || lc.Longitude != nil) {
		if err := checkLatLon(derefOr(lc.Latitude, 0), derefOr(lc.Longitude, 0), "location"); err != nil {
			return err
		}
	}

	if err := c.validateTheme(); err != nil {
		return err
	}
	if err := c.validateHeaderWeather(); err != nil {
		return err
	}
	if err := c.validateDisplayVoice(); err != nil {
		return err
	}
	if err := validateDisplayPowerConfig(c.Display.Power, ""); err != nil {
		return err
	}
	if err := validateDisplayVideoConfig(c.Display.Video, ""); err != nil {
		return err
	}
	if err := validateDisplayEmberOTA(c.Display.EmberOTA); err != nil {
		return err
	}
	return validateDisplayEmberTWA(c.Display.EmberTWA)
}

func (c *Config) validateWidgets() error {
	seenIDs := make(map[string]int, len(c.Display.Widgets))
	for i := range c.Display.Widgets {
		w := &c.Display.Widgets[i]
		if strings.TrimSpace(w.ID) == "" {
			return fmt.Errorf("widget at index %d is missing required field 'id'", i)
		}
		if prevIdx, exists := seenIDs[w.ID]; exists {
			return fmt.Errorf("duplicate widget id '%s' found in display.widgets (indices %d and %d)", w.ID, prevIdx, i)
		}
		seenIDs[w.ID] = i
		if strings.TrimSpace(w.Type) == "" {
			return fmt.Errorf("widget '%s' is missing required field 'type'", w.ID)
		}
		if err := validateGridAndWidgetDimensions(c.Display.Grid, w.ID, w.Dimensions); err != nil {
			return err
		}
		if err := checkPositiveInt(w.RefreshIntervalSeconds, fmt.Sprintf("widget '%s': refresh_interval_seconds", w.ID)); err != nil {
			return err
		}
		if w.Method != "" {
			upper := strings.ToUpper(strings.TrimSpace(w.Method))
			if upper != "GET" && upper != "POST" {
				return fmt.Errorf("widget '%s': invalid http method '%s': must be GET or POST", w.ID, w.Method)
			}
			w.Method = upper
		} else if w.Endpoint != "" {
			w.Method = "POST"
		}
		if w.Endpoint != "" && !isValidHTTPURL(w.Endpoint) {
			return fmt.Errorf("widget '%s': invalid endpoint URL '%s' (must be http:// or https:// with host)", w.ID, w.Endpoint)
		}
	}
	return nil
}

func validateVoiceHubFastPath(fp *FastPathConfig) error {
	if fp == nil {
		return nil
	}
	if err := checkPositiveInt(fp.TimeoutMS, "voice_hub fast_path timeout_ms"); err != nil {
		return err
	}
	if fp.IsEnabled() && !isValidHTTPURL(fp.URL) {
		return fmt.Errorf("voice_hub fast_path url must be an http(s) URL (got %q)", fp.URL)
	}
	return nil
}

func (c *Config) validateVoiceAndChatLog() error {
	if cl := c.ChatLog; cl != nil {
		if err := checkPositiveInt(cl.TTLMinutes, "chat_log ttl_minutes"); err != nil {
			return err
		}
		if err := checkPositiveInt(cl.MaxMessagesPerNode, "chat_log max_messages_per_node"); err != nil {
			return err
		}
	}

	vh := c.VoiceHub
	if vh == nil || !vh.Enabled {
		return nil
	}
	if strings.TrimSpace(vh.STTURL) != "" {
		stt := strings.TrimSpace(vh.STTURL)
		if !strings.HasPrefix(stt, "tcp://") && !strings.HasPrefix(stt, "wyoming://") {
			return fmt.Errorf("voice_hub stt_url must use tcp:// or wyoming:// scheme (got %q)", vh.STTURL)
		}
	}
	if err := checkPositiveInt(vh.BrainTimeoutSeconds, "voice_hub brain_timeout_seconds"); err != nil {
		return err
	}
	if err := checkPositiveInt(vh.TTSTimeoutSeconds, "voice_hub tts_timeout_seconds"); err != nil {
		return err
	}
	if err := validateVoiceHubFastPath(vh.FastPath); err != nil {
		return err
	}
	return validateSpeakerID(vh.SpeakerID)
}

func validateNodeConfig(nodeID string, node NodeDisplayConfig, baseGrid GridConfig, baseIDs map[string]bool) error {
	if !IsValidNodeID(nodeID) {
		return fmt.Errorf("invalid display node id '%s': must match ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$", nodeID)
	}
	effGrid := baseGrid
	if node.Grid != nil {
		if err := validateGridAndWidgetDimensions(*node.Grid, "", nil); err != nil {
			return fmt.Errorf("node '%s': %w", nodeID, err)
		}
		effGrid = *node.Grid
	}
	if node.Rotation != nil {
		prefix := fmt.Sprintf("node '%s' rotation ", nodeID)
		if err := checkNonNegativeInt(node.Rotation.IntervalSeconds, prefix+"interval_seconds"); err != nil {
			return err
		}
		if err := checkNonNegativeInt(node.Rotation.PauseDurationSeconds, prefix+"pause_duration_seconds"); err != nil {
			return err
		}
	}
	if node.Header != nil {
		if err := validateHeaderWeatherConfig(node.Header.Weather, fmt.Sprintf("node '%s' ", nodeID)); err != nil {
			return err
		}
	}
	if err := validateDisplayPowerConfig(node.Power, fmt.Sprintf("node '%s' ", nodeID)); err != nil {
		return err
	}
	if err := validateDisplayVideoConfig(node.Video, fmt.Sprintf("node '%s' ", nodeID)); err != nil {
		return err
	}
	seen := make(map[string]bool, len(node.Widgets))
	for i, nw := range node.Widgets {
		if strings.TrimSpace(nw.ID) == "" {
			return fmt.Errorf("node '%s': widget at index %d is missing required field 'id'", nodeID, i)
		}
		if seen[nw.ID] {
			return fmt.Errorf("node '%s': duplicate widget id '%s'", nodeID, nw.ID)
		}
		seen[nw.ID] = true
		if !baseIDs[nw.ID] {
			return fmt.Errorf("node '%s': widget '%s' does not exist in display.widgets", nodeID, nw.ID)
		}
		if err := validateGridAndWidgetDimensions(effGrid, nw.ID, nw.Dimensions); err != nil {
			return fmt.Errorf("node '%s': %w", nodeID, err)
		}
	}
	return nil
}

func (c *Config) validateNodes() error {
	if len(c.Display.Nodes) == 0 {
		return nil
	}
	baseIDs := make(map[string]bool, len(c.Display.Widgets))
	for _, w := range c.Display.Widgets {
		baseIDs[w.ID] = true
	}
	for _, nodeID := range slices.Sorted(maps.Keys(c.Display.Nodes)) {
		if err := validateNodeConfig(nodeID, c.Display.Nodes[nodeID], c.Display.Grid, baseIDs); err != nil {
			return err
		}
	}
	return nil
}

// Validate checks the semantic correctness of the parsed configuration.
func (c *Config) Validate() error {
	// 1. Timezone
	if strings.TrimSpace(c.Timezone) == "" {
		return fmt.Errorf("missing required configuration field 'timezone'")
	}
	loc, err := time.LoadLocation(c.Timezone)
	if err != nil {
		return fmt.Errorf("invalid timezone '%s': %w", c.Timezone, err)
	}
	c.location = loc

	// 2. Display, Header, Location, Theme
	if err := c.validateDisplayAndHeader(); err != nil {
		return err
	}

	// 3. Widgets
	if err := c.validateWidgets(); err != nil {
		return err
	}

	// 4. Per-node display overrides
	if err := c.validateNodes(); err != nil {
		return err
	}

	// 5. Voice and ChatLog
	return c.validateVoiceAndChatLog()
}

func validateSpeakerVector(id string, vec []float64) error {
	if len(vec) == 0 {
		return fmt.Errorf("voice_hub speaker_id speaker %q has an empty embedding", id)
	}
	var norm float64
	for _, x := range vec {
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return fmt.Errorf("voice_hub speaker_id speaker %q: embedding contains NaN or Inf", id)
		}
		norm += x * x
	}
	if norm == 0 {
		return fmt.Errorf("voice_hub speaker_id speaker %q: embedding has zero magnitude", id)
	}
	return nil
}

func validateSpeakerID(sid *SpeakerIDConfig) error {
	if sid == nil {
		return nil
	}
	if strings.TrimSpace(sid.EmbedURL) == "" {
		return fmt.Errorf("voice_hub speaker_id requires embed_url")
	}
	if sid.Threshold != nil && (*sid.Threshold <= 0 || *sid.Threshold > 1) {
		return fmt.Errorf("voice_hub speaker_id threshold must be in (0, 1] (got %v)", *sid.Threshold)
	}
	if err := checkPositiveInt(sid.TimeoutSeconds, "voice_hub speaker_id timeout_seconds"); err != nil {
		return err
	}
	seen := make(map[string]bool, len(sid.Speakers))
	dim := 0
	for i, sp := range sid.Speakers {
		id := strings.TrimSpace(sp.ID)
		if id == "" {
			return fmt.Errorf("voice_hub speaker_id speaker %d has an empty id", i)
		}
		if seen[id] {
			return fmt.Errorf("voice_hub speaker_id duplicate speaker id %q", id)
		}
		seen[id] = true
		if err := validateSpeakerVector(id, sp.Embedding); err != nil {
			return err
		}
		if dim == 0 {
			dim = len(sp.Embedding)
		} else if len(sp.Embedding) != dim {
			return fmt.Errorf("voice_hub speaker_id speaker %q has dimension %d, expected %d", id, len(sp.Embedding), dim)
		}
	}
	return nil
}

// ResolveEnv resolves secret environment variables for all widget instances into isolated Secrets maps.
func (c *Config) ResolveEnv(getenv func(string) string) error {
	if getenv == nil {
		getenv = os.Getenv
	}

	for i := range c.Display.Widgets {
		w := &c.Display.Widgets[i]
		if w.Secrets == nil {
			w.Secrets = make(map[string]string)
		}

		if w.TokenEnv != "" {
			envVar := strings.TrimSpace(w.TokenEnv)
			val := getenv(envVar)
			if val == "" {
				return fmt.Errorf("widget '%s': environment variable '%s' defined in token_env is unset or empty", w.ID, envVar)
			}
			w.Token = val
			w.Secrets["token"] = val
		}

		if w.Config != nil {
			if err := resolveEnvInMap(w.ID, w.Config, "", w.Secrets, getenv); err != nil {
				return err
			}
		}
	}

	return nil
}

func resolveEnvInValue(widgetID string, v any, prefix string, secrets map[string]string, getenv func(string) string) (any, error) {
	switch val := v.(type) {
	case map[string]any:
		if err := resolveEnvInMap(widgetID, val, prefix, secrets, getenv); err != nil {
			return nil, err
		}
		return val, nil
	case map[any]any:
		converted := make(map[string]any, len(val))
		for subK, subV := range val {
			converted[fmt.Sprint(subK)] = subV
		}
		if err := resolveEnvInMap(widgetID, converted, prefix, secrets, getenv); err != nil {
			return nil, err
		}
		return converted, nil
	case []any:
		if err := resolveEnvInSlice(widgetID, val, prefix, secrets, getenv); err != nil {
			return nil, err
		}
		return val, nil
	default:
		return v, nil
	}
}

func resolveEnvInMap(widgetID string, m map[string]any, prefix string, secrets map[string]string, getenv func(string) string) error {
	for k, v := range m {
		if before, ok := strings.CutSuffix(k, "_env"); ok {
			baseKey := before
			if _, exists := m[baseKey]; exists {
				return fmt.Errorf("widget '%s': cannot specify both '%s' and '%s'", widgetID, baseKey, k)
			}

			envVarName, ok := v.(string)
			if !ok || strings.TrimSpace(envVarName) == "" {
				return fmt.Errorf("widget '%s': key '%s' must specify a non-empty environment variable name", widgetID, k)
			}
			envVarName = strings.TrimSpace(envVarName)
			val := getenv(envVarName)
			if val == "" {
				return fmt.Errorf("widget '%s': environment variable '%s' defined in %s is unset or empty", widgetID, envVarName, k)
			}

			secretPath := baseKey
			if prefix != "" {
				secretPath = prefix + "." + baseKey
			}
			secrets[secretPath] = val
		}

		childPrefix := k
		if prefix != "" {
			childPrefix = prefix + "." + k
		}

		updated, err := resolveEnvInValue(widgetID, v, childPrefix, secrets, getenv)
		if err != nil {
			return err
		}
		m[k] = updated
	}
	return nil
}

func resolveEnvInSlice(widgetID string, s []any, prefix string, secrets map[string]string, getenv func(string) string) error {
	for i, item := range s {
		childPrefix := fmt.Sprintf("%s[%d]", prefix, i)
		updated, err := resolveEnvInValue(widgetID, item, childPrefix, secrets, getenv)
		if err != nil {
			return err
		}
		s[i] = updated
	}
	return nil
}
