package config_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/testutil"
	"github.com/azylman/mirrormere/internal/widget"
)

func assertEq[T comparable](t *testing.T, label string, got, want T) {
	t.Helper()
	if got != want {
		t.Errorf("%s = %v, want %v", label, got, want)
	}
}

func mockGetenv(vars map[string]string) func(string) string {
	return func(k string) string {
		if vars == nil {
			return ""
		}
		return vars[k]
	}
}

// parseConfig runs ValidatePipeline's syntax and instance-schema stages (1-2)
// over yaml; package, layout and domain stages are covered by lkgc_test.
func parseConfig(yaml string, getenv func(string) string) (*config.Config, error) {
	cfg, err := config.ParseYAMLStage([]byte(yaml))
	if err != nil {
		return nil, err
	}
	if err := config.ValidateCoreInstancesStage(cfg, getenv); err != nil {
		return nil, err
	}
	return cfg, nil
}

func withBaseYAML(extra string) string {
	return "timezone: America/Los_Angeles\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n" + extra
}

func mkWidgetConfig(tokenEnv string, cfg map[string]any) *config.Config {
	return &config.Config{
		Timezone: "UTC",
		Display: config.DisplayConfig{
			Grid:    config.GridConfig{Columns: 6, Rows: 2},
			Widgets: []config.WidgetConfig{{ID: "w1", Type: "custom", TokenEnv: tokenEnv, Config: cfg}},
		},
	}
}

const (
	locationPropagateYAML = "timezone: America/Los_Angeles\nlocation:\n  name: Alpha Hills\n  latitude: 45.5051\n  longitude: -100.4372\ndisplay:\n  theme:\n    mode: auto\n  header:\n    weather:\n      units: imperial\n  widgets:\n    - id: forecast-1\n      type: weather-forecast\n"
)

func TestLoad_ExampleConfig(t *testing.T) {
	t.Parallel()
	raw, err := os.ReadFile(filepath.Join("..", "..", "deploy", "examples", "config.yaml"))
	if err != nil {
		t.Fatalf("read example config: %v", err)
	}

	loader := widget.NewLoader(filepath.Join("..", "..", "widgets"), t.TempDir())

	_, err = config.ValidatePipeline(raw, loader, mockGetenv(nil))
	if err == nil || !strings.Contains(err.Error(), "FAMILY_CALENDAR_URL") {
		t.Fatalf("expected error mentioning FAMILY_CALENDAR_URL, got: %v", err)
	}

	mockEnv := map[string]string{
		"FAMILY_CALENDAR_URL":     "https://calendar.google.com/calendar/ical/example%40gmail.com/private-token/basic.ics",
		"TODOIST_API_TOKEN":       "todoist-test-token",
		"GOOGLE_PHOTOS_ALBUM_URL": "https://photos.app.goo.gl/example-album",
	}
	snap, err := config.ValidatePipeline(raw, loader, mockGetenv(mockEnv))
	if err != nil {
		t.Fatalf("unexpected error validating example config: %v", err)
	}
	cfg := snap.Config

	assertEq(t, "timezone", cfg.Timezone, "America/Los_Angeles")
	assertEq(t, "location", cfg.Location().String(), "America/Los_Angeles")
	assertEq(t, "rotation interval", cfg.Display.Rotation.GetIntervalSeconds(), 30)
	assertEq(t, "pause_duration", cfg.Display.Rotation.GetPauseDurationSeconds(), 120)
	assertEq(t, "header enabled", cfg.Display.Header.IsEnabled(), true)
	assertEq(t, "elements len", len(cfg.Display.Header.Elements), 4)
	if cfg.Display.Header.Weather == nil {
		t.Fatal("expected header weather to be configured")
	}
	assertEq(t, "weather interval", cfg.Display.Header.Weather.GetRefreshIntervalSeconds(), 900)
	assertEq(t, "weather units", cfg.Display.Header.Weather.Units, "imperial")
	assertEq(t, "weather latitude from location", cfg.Display.Header.Weather.Latitude, 37.8044)
	assertEq(t, "weather longitude from location", cfg.Display.Header.Weather.Longitude, -122.2712)
	assertEq(t, "weather name from location", cfg.Display.Header.Weather.Location, "Oakland")
	if len(cfg.Display.Widgets) < 5 {
		t.Fatalf("expected at least 5 widgets, got %d", len(cfg.Display.Widgets))
	}

	cal := cfg.Display.Widgets[0]
	if cal.ID != "family-calendar" || cal.Type != "calendar-feed" {
		t.Errorf("unexpected first widget: %+v", cal)
	}
	cals, _ := cal.Config["calendars"].([]any)
	firstCal, _ := cals[0].(map[string]any)
	if _, exists := firstCal["url"]; exists {
		t.Errorf("expected secret key 'url' NOT to exist in Config map, got %v", firstCal["url"])
	}
	assertEq(t, "secret url", cal.Secrets["calendars[0].url"], mockEnv["FAMILY_CALENDAR_URL"])

	photos := cfg.Display.Widgets[3]
	if photos.ID != "family-photos" || photos.Type != "photo-carousel" {
		t.Errorf("unexpected photos widget: %+v", photos)
	}
	assertEq(t, "secret album_url", photos.Secrets["albums[0].url"], mockEnv["GOOGLE_PHOTOS_ALBUM_URL"])
}

func TestValidateConfigFile_PhotoCarouselLegacyRejected(t *testing.T) {
	t.Parallel()

	loader := widget.NewLoader(filepath.Join("..", "..", "widgets"), t.TempDir())
	legacyYAML := []byte("timezone: America/Los_Angeles\ndisplay:\n  widgets:\n    - id: photos\n      type: photo-carousel\n      dimensions: [3, 2]\n      config:\n        source: share_url\n        album_url: https://photos.app.goo.gl/example\n    - id: pad\n      type: spacer\n      dimensions: [3, 2]\n")

	_, err := config.ValidatePipeline(legacyYAML, loader, mockGetenv(nil))
	if err == nil || !strings.Contains(err.Error(), "manifest config_schema validation error for widget 'photos'") {
		t.Fatalf("expected manifest config_schema validation error, got: %v", err)
	}
}

func TestParseConfig_ValidationErrors(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name, yaml, wantErr string
	}{
		{"empty input", "", "configuration file is empty"},
		{"whitespace only", "   \n\t  \n", "configuration file is empty"},
		{"comments only", "# Just a comment\n# Another comment\n", "configuration file is empty"},
		{"syntax error", "display: [unclosed", "YAML syntax error"},
		{"root not mapping", "- item 1\n- item 2\n", "configuration root must be a YAML mapping"},
		{"decode error", "timezone: UTC\ndisplay:\n  rotation: \"scalar-not-mapping\"\n  widgets:\n    - id: w1\n      type: spacer\n", "failed to decode configuration"},
		{"interpolation prohibited", "timezone: ${TZ}\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n", "arbitrary '${...}' string interpolation is prohibited"},
		{"disallowed screens top-level", "screens:\n  - id: s1\n" + withBaseYAML(""), "disallowed top-level key 'screens'"},
		{"disallowed providers top-level", "providers:\n  p1: {}\n" + withBaseYAML(""), "disallowed top-level key 'providers'"},
		{"disallowed header top-level", "header:\n  enabled: true\n" + withBaseYAML(""), "disallowed top-level key 'header'"},
		{"unknown top-level key", "bogus_key: 123\n" + withBaseYAML(""), "unknown or disallowed top-level key 'bogus_key'"},
		{"removed header weather latitude rejected", withBaseYAML("  header:\n    weather:\n      latitude: 37.0\n      units: imperial\n"), "display.header.weather key 'latitude' was removed"},
		{"removed header weather location rejected", withBaseYAML("  header:\n    enabled: true\n    weather:\n      units: imperial\n      location: Alpha\n"), "display.header.weather key 'location' was removed"},
		{"unknown display key", "timezone: UTC\ndisplay:\n  bogus_display: 1\n  widgets:\n    - id: w1\n      type: spacer\n", "unknown key 'bogus_display' under display"},
		{"missing timezone", "display:\n  widgets:\n    - id: w1\n      type: spacer\n", "missing required configuration field 'timezone'"},
		{"invalid timezone", "timezone: Invalid/Zone_Name\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n", "invalid timezone 'Invalid/Zone_Name'"},
		{"grid columns invalid", withBaseYAML("  grid:\n    columns: 5\n    rows: 2\n"), "grid dimensions must be 6x2 or 3x6"},
		{"grid rows invalid", withBaseYAML("  grid:\n    columns: 6\n    rows: 4\n"), "grid dimensions must be 6x2 or 3x6"},
		{"grid arbitrary 3x4 invalid", withBaseYAML("  grid:\n    columns: 3\n    rows: 4\n"), "grid dimensions must be 6x2 or 3x6"},
		{"negative rotation interval", withBaseYAML("  rotation:\n    interval_seconds: -5\n"), "rotation interval_seconds must be non-negative"},
		{"negative rotation pause", withBaseYAML("  rotation:\n    pause_duration_seconds: -1\n"), "rotation pause_duration_seconds must be non-negative"},
		{"location lat out of bounds", withBaseYAML("location:\n  latitude: 95.0\n  longitude: -100.4\n"), "location latitude must be between -90 and 90"},
		{"location lon out of bounds", withBaseYAML("location:\n  latitude: 45.5\n  longitude: -195.0\n"), "location longitude must be between -180 and 180"},
		{"theme invalid mode", withBaseYAML("  theme:\n    mode: cyberpunk\n"), "invalid theme mode 'cyberpunk'"},
		{"theme auto without coordinates", withBaseYAML("  theme:\n    mode: auto\n"), "theme mode 'auto' requires location coordinates"},
		{"header weather non-positive interval", withBaseYAML("  header:\n    weather:\n      refresh_interval_seconds: 0\n      units: imperial\n"), "header weather refresh_interval_seconds must be positive"},
		{"voice unknown key", withBaseYAML("  voice:\n    wave:\n      enabled: true\n"), "unknown key 'wave' under display.voice"},
		{"voice waveform unknown key", withBaseYAML("  voice:\n    waveform:\n      levles_url: \"http://127.0.0.1:8765/levels\"\n"), "unknown key 'levles_url' under display.voice.waveform"},
		{"voice waveform bad levels url", withBaseYAML("  voice:\n    waveform:\n      levels_url: \"ftp://127.0.0.1/levels\"\n"), "display voice waveform levels_url must be an http(s) URL"},
		{"voice waveform non-positive gain", withBaseYAML("  voice:\n    waveform:\n      gain: 0\n"), "display voice waveform gain must be positive"},
		{"header weather invalid units", withBaseYAML("  header:\n    weather:\n      units: kelvin\n"), "invalid header weather units 'kelvin'"},
		{"widget missing id", "timezone: UTC\ndisplay:\n  widgets:\n    - type: spacer\n", "missing required field 'id'"},
		{"widget duplicate id", "timezone: UTC\ndisplay:\n  widgets:\n    - id: dup\n      type: spacer\n    - id: dup\n      type: spacer\n", "duplicate widget id 'dup'"},
		{"widget missing type", "timezone: UTC\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n    - id: w2\n", "widget 'w2' is missing required field 'type'"},
		{"widget invalid dimensions count", "timezone: UTC\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n      dimensions: [1, 2, 3]\n", "dimensions must contain exactly 2 integers"},
		{"widget dimensions cols out of range", "timezone: UTC\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n      dimensions: [7, 1]\n", "cols must be 1..6, rows must be 1..2"},
		{"widget dimensions rows out of range", "timezone: UTC\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n      dimensions: [1, 3]\n", "cols must be 1..6, rows must be 1..2"},
		{"widget dimensions out of range for 3x6 grid", "timezone: UTC\ndisplay:\n  grid:\n    columns: 3\n    rows: 6\n  widgets:\n    - id: w1\n      type: spacer\n      dimensions: [4, 2]\n", "cols must be 1..3, rows must be 1..6"},
		{"widget dimensions zero", "timezone: UTC\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n      dimensions: [0, 1]\n", "cols must be 1..6, rows must be 1..2"},
		{"widget non-positive refresh", "timezone: UTC\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n      refresh_interval_seconds: 0\n", "refresh_interval_seconds must be positive"},
		{"widget invalid http method", "timezone: UTC\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n      method: DELETE\n", "invalid http method 'DELETE'"},
		{"widget invalid endpoint url", "timezone: UTC\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n      endpoint: ftp://example.com/api\n", "invalid endpoint URL 'ftp://example.com/api'"},
		{"widget whitespace padded endpoint url", "timezone: UTC\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n      endpoint: \" http://example.com/api \"\n", "invalid endpoint URL"},
		{"chat_log non-positive ttl", withBaseYAML("chat_log:\n  ttl_minutes: 0\n"), "chat_log ttl_minutes must be positive"},
		{"chat_log non-positive max_messages", withBaseYAML("chat_log:\n  max_messages_per_node: -1\n"), "chat_log max_messages_per_node must be positive"},
		{"voice_hub invalid stt_url scheme", withBaseYAML("voice_hub:\n  enabled: true\n  stt_url: http://127.0.0.1:10300\n"), "voice_hub stt_url must use tcp:// or wyoming:// scheme"},
		{"voice_hub brain timeout non-positive", withBaseYAML("voice_hub:\n  enabled: true\n  brain_timeout_seconds: 0\n"), "voice_hub brain_timeout_seconds must be positive"},
		{"voice_hub tts timeout non-positive", withBaseYAML("voice_hub:\n  enabled: true\n  tts_timeout_seconds: -2\n"), "voice_hub tts_timeout_seconds must be positive"},
		{"fast_path timeout_ms non-positive", withBaseYAML("voice_hub:\n  enabled: true\n  fast_path:\n    url: http://127.0.0.1:8000/intent\n    timeout_ms: 0\n"), "voice_hub fast_path timeout_ms must be positive"},
		{"fast_path invalid url", withBaseYAML("voice_hub:\n  enabled: true\n  fast_path:\n    url: not-a-valid-url\n"), "voice_hub fast_path url must be an http(s) URL"},
		{"speaker_id missing embed_url", withBaseYAML("voice_hub:\n  enabled: true\n  speaker_id:\n    model: ecapa\n"), "voice_hub speaker_id requires embed_url"},
		{"speaker_id empty speaker id", withBaseYAML("voice_hub:\n  enabled: true\n  speaker_id:\n    embed_url: http://127.0.0.1:8080/embed\n    speakers:\n      - id: \"\"\n        embedding: [1.0]\n"), "voice_hub speaker_id speaker 0 has an empty id"},
		{"speaker_id duplicate speaker id", withBaseYAML("voice_hub:\n  enabled: true\n  speaker_id:\n    embed_url: http://127.0.0.1:8080/embed\n    speakers:\n      - id: a\n        embedding: [1.0]\n      - id: a\n        embedding: [1.0]\n"), "voice_hub speaker_id duplicate speaker id \"a\""},
		{"speaker_id empty embedding", withBaseYAML("voice_hub:\n  enabled: true\n  speaker_id:\n    embed_url: http://127.0.0.1:8080/embed\n    speakers:\n      - id: a\n"), "voice_hub speaker_id speaker \"a\" has an empty embedding"},
		{"speaker_id nan embedding", withBaseYAML("voice_hub:\n  enabled: true\n  speaker_id:\n    embed_url: http://127.0.0.1:8080/embed\n    speakers:\n      - id: a\n        embedding: [.nan]\n"), "voice_hub speaker_id speaker \"a\": embedding contains NaN or Inf"},
		{"speaker_id zero magnitude embedding", withBaseYAML("voice_hub:\n  enabled: true\n  speaker_id:\n    embed_url: http://127.0.0.1:8080/embed\n    speakers:\n      - id: a\n        embedding: [0.0, 0.0]\n"), "voice_hub speaker_id speaker \"a\": embedding has zero magnitude"},
		{"speaker_id dimension mismatch", withBaseYAML("voice_hub:\n  enabled: true\n  speaker_id:\n    embed_url: http://127.0.0.1:8080/embed\n    speakers:\n      - id: a\n        embedding: [1.0, 0.0]\n      - id: b\n        embedding: [1.0]\n"), "voice_hub speaker_id speaker \"b\" has dimension 1, expected 2"},
		{"speaker_id threshold zero", withBaseYAML("voice_hub:\n  enabled: true\n  speaker_id:\n    embed_url: http://127.0.0.1:8080/embed\n    threshold: 0.0\n"), "voice_hub speaker_id threshold must be in (0, 1]"},
		{"speaker_id threshold greater than 1", withBaseYAML("voice_hub:\n  enabled: true\n  speaker_id:\n    embed_url: http://127.0.0.1:8080/embed\n    threshold: 1.5\n"), "voice_hub speaker_id threshold must be in (0, 1]"},
		{"speaker_id timeout_seconds non-positive", withBaseYAML("voice_hub:\n  enabled: true\n  speaker_id:\n    embed_url: http://127.0.0.1:8080/embed\n    timeout_seconds: -1\n"), "voice_hub speaker_id timeout_seconds must be positive"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			_, err := parseConfig(tc.yaml, mockGetenv(nil))
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("parseConfig() err = %v, want substring %q", err, tc.wantErr)
			}
		})
	}
}

func TestParseConfig_ValidDisplayConfigs(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name, yaml                   string
		wantWeatherUnits, wantMethod string
		wantRemoteURL                string
		wantWeatherInterval          int
		wantHideCursor               bool
	}{
		{name: "comment interpolation allowed", yaml: "# ${VAR} in comment is allowed\n" + withBaseYAML("")},
		{name: "portrait 3x6 grid valid", yaml: "timezone: UTC\ndisplay:\n  grid:\n    columns: 3\n    rows: 6\n  widgets:\n    - id: w1\n      type: spacer\n      dimensions: [3, 6]\n"},
		{name: "header weather metric and omitted refresh interval", yaml: withBaseYAML("  header:\n    weather:\n      units: metric\n"), wantWeatherUnits: "metric", wantWeatherInterval: 900},
		{name: "widget http method get normalization", yaml: "timezone: UTC\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n      method: get\n", wantMethod: "GET"},
		{name: "widget default method POST with endpoint", yaml: "timezone: UTC\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n      endpoint: http://example.com/api\n", wantMethod: "POST"},
		{name: "hide_cursor and remote_url", yaml: withBaseYAML("  hide_cursor: true\n  remote_url: http://localhost:8080/display\n"), wantHideCursor: true, wantRemoteURL: "http://localhost:8080/display"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			cfg, err := parseConfig(tc.yaml, mockGetenv(nil))
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if tc.wantWeatherUnits != "" && cfg.Display.Header.Weather != nil {
				assertEq(t, "weather units", cfg.Display.Header.Weather.Units, tc.wantWeatherUnits)
			}
			if tc.wantWeatherInterval != 0 && cfg.Display.Header.Weather != nil {
				assertEq(t, "weather interval", cfg.Display.Header.Weather.GetRefreshIntervalSeconds(), tc.wantWeatherInterval)
			}
			if tc.wantMethod != "" && len(cfg.Display.Widgets) > 0 {
				assertEq(t, "widget method", cfg.Display.Widgets[0].Method, tc.wantMethod)
			}
			if tc.wantHideCursor {
				assertEq(t, "hide cursor", cfg.Display.HideCursor, true)
			}
			if tc.wantRemoteURL != "" {
				assertEq(t, "remote url", cfg.Display.RemoteURL, tc.wantRemoteURL)
			}
		})
	}
}

func TestParseConfig_ValidVoiceVideoAndChatConfigs(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name, yaml                                                  string
		wantVideoStream                                             string
		wantChatMax                                                 int
		wantVoiceHub, wantSpeakerID, wantFastPath, wantVideoEnabled bool
		wantChatTTL                                                 time.Duration
	}{
		{name: "voice hub speaker id and fast path valid", yaml: withBaseYAML("voice_hub:\n  enabled: true\n  fast_path:\n    url: http://127.0.0.1:8000/intent\n  speaker_id:\n    embed_url: http://127.0.0.1:8080/embed\n    model: ecapa\n    speakers:\n      - id: mike\n        embedding: [1.0, 0.0]\n"), wantVoiceHub: true, wantFastPath: true, wantSpeakerID: true},
		{name: "header video valid config", yaml: withBaseYAML("  header:\n    video:\n      enabled: true\n      stream_id: frontdoor\n      type: webrtc\n"), wantVideoEnabled: true, wantVideoStream: "frontdoor"},
		{name: "chat log defaults when omitted", yaml: withBaseYAML(""), wantChatTTL: 20 * time.Minute, wantChatMax: 50},
		{name: "chat log custom values", yaml: withBaseYAML("chat_log:\n  ttl_minutes: 5\n  max_messages_per_node: 12\n"), wantChatTTL: 5 * time.Minute, wantChatMax: 12},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			cfg, err := parseConfig(tc.yaml, mockGetenv(nil))
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if tc.wantVoiceHub {
				assertEq(t, "voice hub", cfg.VoiceHub.IsEnabled(), true)
			}
			if tc.wantFastPath {
				assertEq(t, "fast path", cfg.VoiceHub != nil && cfg.VoiceHub.FastPath.IsEnabled(), true)
			}
			if tc.wantSpeakerID {
				assertEq(t, "speaker id", cfg.VoiceHub != nil && cfg.VoiceHub.SpeakerID.IsEnabled(), true)
			}
			if tc.wantVideoEnabled {
				assertEq(t, "video enabled", cfg.Display.Header.Video != nil && cfg.Display.Header.Video.IsEnabled(), true)
			}
			if tc.wantVideoStream != "" && cfg.Display.Header.Video != nil {
				assertEq(t, "video stream", cfg.Display.Header.Video.GetStreamID(), tc.wantVideoStream)
			}
			if tc.wantChatTTL != 0 {
				assertEq(t, "chat ttl", cfg.ChatLog.GetTTL(), tc.wantChatTTL)
			}
			if tc.wantChatMax != 0 {
				assertEq(t, "chat max", cfg.ChatLog.GetMaxMessagesPerNode(), tc.wantChatMax)
			}
		})
	}
}

func TestParseConfig_ValidLocationAndThemeConfigs(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name, yaml                                  string
		wantLocName, wantThemeMode, wantForecastLoc string
		wantLat                                     float64
	}{
		{name: "location and theme propagation", yaml: locationPropagateYAML, wantLocName: "Alpha Hills", wantLat: 45.5051, wantThemeMode: "auto", wantForecastLoc: "Alpha Hills"},
		{name: "empty theme mode defaults to day", yaml: withBaseYAML("  theme:\n    mode: \"\"\n"), wantThemeMode: "day"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			cfg, err := parseConfig(tc.yaml, mockGetenv(nil))
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if tc.wantLocName != "" && cfg.GetLocationConfig() != nil {
				assertEq(t, "loc name", cfg.GetLocationConfig().Name, tc.wantLocName)
			}
			if tc.wantLat != 0 && cfg.GetLocationConfig() != nil {
				assertEq(t, "latitude", cfg.GetLocationConfig().GetLatitude(), tc.wantLat)
			}
			if tc.wantThemeMode != "" && cfg.Display.Theme != nil {
				assertEq(t, "theme mode", cfg.Display.Theme.GetMode(), tc.wantThemeMode)
			}
			if tc.wantForecastLoc != "" {
				for _, w := range cfg.Display.Widgets {
					if w.Type == "weather-forecast" && w.Config != nil {
						assertEq(t, "forecast loc", testutil.As[string](t, w.Config["location_name"]), tc.wantForecastLoc)
					}
				}
			}
		})
	}
}

func TestResolveEnv(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name        string
		cfg         *config.Config
		env         map[string]string
		wantToken   string
		wantSecrets map[string]string
		wantErr     string
	}{
		{name: "token_env valid", cfg: mkWidgetConfig("MY_TOKEN", nil), env: map[string]string{"MY_TOKEN": "secret-123"}, wantToken: "secret-123", wantSecrets: map[string]string{"token": "secret-123"}},
		{name: "token_env unset error", cfg: mkWidgetConfig("UNSET_TOKEN", nil), wantErr: "environment variable 'UNSET_TOKEN' defined in token_env is unset or empty"},
		{name: "nested map valid", cfg: mkWidgetConfig("", map[string]any{"sub": map[string]any{"secret_env": "SUB_SECRET"}}), env: map[string]string{"SUB_SECRET": "nested-val"}, wantSecrets: map[string]string{"sub.secret": "nested-val"}},
		{name: "nested slice valid", cfg: mkWidgetConfig("", map[string]any{"items": []any{map[string]any{"url_env": "ITEM_URL"}}}), env: map[string]string{"ITEM_URL": "http://api.example.com"}, wantSecrets: map[string]string{"items[0].url": "http://api.example.com"}},
		{name: "nested slice of slices matrix valid", cfg: mkWidgetConfig("", map[string]any{"matrix": []any{[]any{map[string]any{"m_env": "M_VAL"}}}}), env: map[string]string{"M_VAL": "matrix-ok"}, wantSecrets: map[string]string{"matrix[0][0].m": "matrix-ok"}},
		{name: "map[any]any in map and slice valid", cfg: mkWidgetConfig("", map[string]any{"sub": map[any]any{"token_env": "ANY_TOK"}, "slice": []any{map[any]any{"url_env": "SLICE_URL"}}}), env: map[string]string{"ANY_TOK": "token-123", "SLICE_URL": "http://example.org"}, wantSecrets: map[string]string{"sub.token": "token-123", "slice[0].url": "http://example.org"}},
		{name: "error unset env in nested map", cfg: mkWidgetConfig("", map[string]any{"sub": map[string]any{"secret_env": "MISSING_VAR"}}), wantErr: "environment variable 'MISSING_VAR' defined in secret_env is unset or empty"},
		{name: "error non-string *_env", cfg: mkWidgetConfig("", map[string]any{"sub_env": 123}), wantErr: "key 'sub_env' must specify a non-empty environment variable name"},
		{name: "error conflicting key and key_env", cfg: mkWidgetConfig("", map[string]any{"api_key": "val", "api_key_env": "ENV_VAR"}), wantErr: "cannot specify both 'api_key' and 'api_key_env'"},
		{name: "error map[any]any unset var", cfg: mkWidgetConfig("", map[string]any{"sub": map[any]any{"token_env": "UNSET_ANY"}}), wantErr: "environment variable 'UNSET_ANY' defined in token_env is unset or empty"},
		{name: "error slice map[any]any unset var", cfg: mkWidgetConfig("", map[string]any{"slice": []any{map[any]any{"token_env": "UNSET_SLICE"}}}), wantErr: "environment variable 'UNSET_SLICE' defined in token_env is unset or empty"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			err := tc.cfg.ResolveEnv(mockGetenv(tc.env))
			if tc.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
					t.Fatalf("ResolveEnv() err = %v, want substring %q", err, tc.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("ResolveEnv() unexpected error: %v", err)
			}
			w := tc.cfg.Display.Widgets[0]
			if tc.wantToken != "" {
				assertEq(t, "Token", w.Token, tc.wantToken)
			}
			for k, wantV := range tc.wantSecrets {
				assertEq(t, "Secrets["+k+"]", w.Secrets[k], wantV)
			}
		})
	}
}

func TestDisplayVoiceWaveform_Parse(t *testing.T) {
	t.Parallel()

	cfg, err := parseConfig(withBaseYAML("  voice:\n    waveform:\n      enabled: true\n      levels_url: \"http://127.0.0.1:9100/levels\"\n      gain: 3.0\n"), mockGetenv(nil))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.Display.Voice == nil || cfg.Display.Voice.Waveform == nil {
		t.Fatal("display.voice.waveform not parsed")
	}
	wave := cfg.Display.Voice.Waveform
	assertEq(t, "wave enabled", wave.IsEnabled(), true)
	assertEq(t, "wave url", wave.GetLevelsURL(), "http://127.0.0.1:9100/levels")
	assertEq(t, "wave gain", wave.GetGain(), 3.0)

	cfg, err = parseConfig(withBaseYAML(""), mockGetenv(nil))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.Display.Voice != nil {
		t.Fatal("display.voice should be nil when omitted")
	}
}

func assertLocationAndThemeAccessors(t *testing.T) {
	t.Helper()
	var nilLoc *config.LocationConfig
	assertEq(t, "nil loc lat", nilLoc.GetLatitude(), 0)
	assertEq(t, "nil loc lon", nilLoc.GetLongitude(), 0)
	assertEq(t, "zero loc lat", (&config.LocationConfig{}).GetLatitude(), 0)
	assertEq(t, "zero loc lon", (&config.LocationConfig{}).GetLongitude(), 0)
	popLoc := &config.LocationConfig{Latitude: new(45.5), Longitude: new(-100.4)}
	assertEq(t, "pop loc lat", popLoc.GetLatitude(), 45.5)
	assertEq(t, "pop loc lon", popLoc.GetLongitude(), -100.4)

	var nilTheme *config.ThemeConfig
	assertEq(t, "theme nil", nilTheme.GetMode(), "day")
	assertEq(t, "theme zero", (&config.ThemeConfig{}).GetMode(), "day")
	assertEq(t, "theme ws", (&config.ThemeConfig{Mode: "   "}).GetMode(), "day")
	assertEq(t, "theme upper", (&config.ThemeConfig{Mode: "NIGHT"}).GetMode(), "night")
}

func assertVideoAndWaveformAccessors(t *testing.T) {
	t.Helper()
	var nilVid *config.HeaderVideoConfig
	assertEq(t, "vid nil", !nilVid.IsEnabled() && nilVid.GetStreamID() == "chromecast" && nilVid.GetType() == "webrtc", true)
	assertEq(t, "vid zero", !(&config.HeaderVideoConfig{}).IsEnabled() && (&config.HeaderVideoConfig{}).GetStreamID() == "chromecast" && (&config.HeaderVideoConfig{}).GetType() == "webrtc", true)
	popVid := &config.HeaderVideoConfig{Enabled: new(true), StreamID: "cam", Type: "hls"}
	assertEq(t, "vid pop", popVid.IsEnabled() && popVid.GetStreamID() == "cam" && popVid.GetType() == "hls", true)

	var nilWave *config.VoiceWaveformConfig
	assertEq(t, "wave nil", !nilWave.IsEnabled() && nilWave.GetLevelsURL() == "http://127.0.0.1:8765/levels" && nilWave.GetGain() == 2.2, true)
	assertEq(t, "wave zero", !(&config.VoiceWaveformConfig{}).IsEnabled() && (&config.VoiceWaveformConfig{}).GetLevelsURL() == "http://127.0.0.1:8765/levels" && (&config.VoiceWaveformConfig{}).GetGain() == 2.2, true)
	popWave := &config.VoiceWaveformConfig{Enabled: new(true), LevelsURL: "http://10.0.0.5:9000/levels", Gain: new(1.5)}
	assertEq(t, "wave pop", popWave.IsEnabled() && popWave.GetLevelsURL() == "http://10.0.0.5:9000/levels" && popWave.GetGain() == 1.5, true)
	assertEq(t, "wave blank url", (&config.VoiceWaveformConfig{LevelsURL: "  "}).GetLevelsURL(), "http://127.0.0.1:8765/levels")
}

func assertSpeakerIDAccessors(t *testing.T) {
	t.Helper()
	var nilSID *config.SpeakerIDConfig
	assertEq(t, "sid nil", !nilSID.IsEnabled() && nilSID.GetThreshold() == 0.70 && nilSID.GetTimeoutSeconds() == 5, true)
	assertEq(t, "sid zero", !(&config.SpeakerIDConfig{}).IsEnabled() && (&config.SpeakerIDConfig{}).GetThreshold() == 0.70 && (&config.SpeakerIDConfig{}).GetTimeoutSeconds() == 5, true)
	assertEq(t, "sid nonpos", (&config.SpeakerIDConfig{TimeoutSeconds: new(-5)}).GetTimeoutSeconds(), 5)
	popSID := &config.SpeakerIDConfig{EmbedURL: "http://embed", Model: "ecapa", Speakers: []config.SpeakerFingerprint{{ID: "a", Embedding: []float64{1.0}}}, Threshold: new(0.85), TimeoutSeconds: new(10)}
	assertEq(t, "sid pop", popSID.IsEnabled() && popSID.GetThreshold() == 0.85 && popSID.GetTimeoutSeconds() == 10, true)
}

func assertVoiceHubSubconfigs(t *testing.T) {
	t.Helper()
	var nilFP *config.FastPathConfig
	assertEq(t, "fp nil", !nilFP.IsEnabled() && nilFP.GetTimeoutMS() == 800, true)
	assertEq(t, "fp zero", !(&config.FastPathConfig{}).IsEnabled() && (&config.FastPathConfig{}).GetTimeoutMS() == 800, true)
	assertEq(t, "fp nonpos", (&config.FastPathConfig{URL: "http://intent", TimeoutMS: new(-5)}).IsEnabled() && (&config.FastPathConfig{URL: "http://intent", TimeoutMS: new(-5)}).GetTimeoutMS() == 800, true)
	popFP := &config.FastPathConfig{URL: "http://intent", TimeoutMS: new(500)}
	assertEq(t, "fp pop", popFP.IsEnabled() && popFP.GetTimeoutMS() == 500, true)

	assertSpeakerIDAccessors(t)

	var nilVH *config.VoiceHubConfig
	assertEq(t, "vh nil", !nilVH.IsEnabled() && nilVH.GetBrainTimeoutSeconds() == 30 && nilVH.GetTTSTimeoutSeconds() == 10 && nilVH.GetTTSVoice() == "af_bella" && nilVH.GetTTSModel() == "kokoro", true)
	assertEq(t, "vh zero", !(&config.VoiceHubConfig{}).IsEnabled() && (&config.VoiceHubConfig{}).GetBrainTimeoutSeconds() == 30 && (&config.VoiceHubConfig{}).GetTTSTimeoutSeconds() == 10 && (&config.VoiceHubConfig{}).GetTTSVoice() == "af_bella" && (&config.VoiceHubConfig{}).GetTTSModel() == "kokoro", true)
	nonPosVH := &config.VoiceHubConfig{BrainTimeoutSeconds: new(-5), TTSTimeoutSeconds: new(0)}
	assertEq(t, "vh nonpos", nonPosVH.GetBrainTimeoutSeconds() == 30 && nonPosVH.GetTTSTimeoutSeconds() == 10, true)
	popVH := &config.VoiceHubConfig{Enabled: true, BrainTimeoutSeconds: new(60), TTSTimeoutSeconds: new(20), TTSVoice: "custom_v", TTSModel: "custom_m"}
	assertEq(t, "vh pop", popVH.IsEnabled() && popVH.GetBrainTimeoutSeconds() == 60 && popVH.GetTTSTimeoutSeconds() == 20 && popVH.GetTTSVoice() == "custom_v" && popVH.GetTTSModel() == "custom_m", true)
}

func assertVoiceHubAndChatAccessors(t *testing.T) {
	t.Helper()
	var nilWeather *config.HeaderWeatherConfig
	assertEq(t, "weather nil", nilWeather.GetRefreshIntervalSeconds(), 900)
	assertEq(t, "weather zero", (&config.HeaderWeatherConfig{}).GetRefreshIntervalSeconds(), 900)
	assertEq(t, "weather pop", (&config.HeaderWeatherConfig{RefreshIntervalSeconds: new(10)}).GetRefreshIntervalSeconds(), 10)

	var nilChat *config.ChatLogConfig
	assertEq(t, "chat nil", nilChat.GetTTL() == 20*time.Minute && nilChat.GetMaxMessagesPerNode() == 50, true)
	assertEq(t, "chat zero", (&config.ChatLogConfig{}).GetTTL() == 20*time.Minute && (&config.ChatLogConfig{}).GetMaxMessagesPerNode() == 50, true)
	nonPosChat := &config.ChatLogConfig{TTLMinutes: new(0), MaxMessagesPerNode: new(-5)}
	assertEq(t, "chat nonpos", nonPosChat.GetTTL() == 20*time.Minute && nonPosChat.GetMaxMessagesPerNode() == 50, true)
	popChat := &config.ChatLogConfig{TTLMinutes: new(5), MaxMessagesPerNode: new(10)}
	assertEq(t, "chat pop", popChat.GetTTL() == 5*time.Minute && popChat.GetMaxMessagesPerNode() == 10, true)

	assertVoiceHubSubconfigs(t)
}

func assertHeaderAndDisplayAccessors(t *testing.T) {
	t.Helper()
	var nilRot *config.RotationConfig
	assertEq(t, "rot nil", nilRot.GetIntervalSeconds() == 30 && nilRot.GetPauseDurationSeconds() == 120, true)
	zeroRot := config.RotationConfig{}
	assertEq(t, "rot zero", zeroRot.GetIntervalSeconds() == 30 && zeroRot.GetPauseDurationSeconds() == 120, true)
	popRot := config.RotationConfig{IntervalSeconds: new(10), PauseDurationSeconds: new(60)}
	assertEq(t, "rot pop", popRot.GetIntervalSeconds() == 10 && popRot.GetPauseDurationSeconds() == 60, true)

	var nilHdr *config.HeaderConfig
	assertEq(t, "hdr nil", nilHdr.IsEnabled(), true)
	assertEq(t, "hdr zero", (&config.HeaderConfig{}).IsEnabled(), true)
	assertEq(t, "hdr pop", (&config.HeaderConfig{Enabled: new(false)}).IsEnabled(), false)

	elems := config.DefaultHeaderElements()
	assertEq(t, "hdr elems", len(elems) == 4 && elems[0] == "clock", true)

	locCfg := &config.Config{Timezone: "America/Denver"}
	firstLoc := locCfg.Location()
	assertEq(t, "cached loc", firstLoc == locCfg.Location() && firstLoc.String() == "America/Denver", true)
	assertEq(t, "invalid loc fallback", (&config.Config{Timezone: "Invalid/Zone_Name"}).Location(), time.UTC)

	var nilCfg *config.Config
	assertEq(t, "nil cfg loc", nilCfg.GetLocationConfig() == nil, true)
	assertEq(t, "empty cfg loc", (&config.Config{}).GetLocationConfig() == nil, true)
	dl := (&config.Config{LocationConfig: &config.LocationConfig{Name: "Direct"}}).GetLocationConfig()
	assertEq(t, "direct loc", dl != nil && dl.Name == "Direct", true)

	var zeroDisplay config.DisplayConfig
	assertEq(t, "layout edit default", zeroDisplay.IsLayoutEditAllowed(), true)
	assertEq(t, "override path default", zeroDisplay.GetLayoutOverridePath(), config.DefaultLayoutOverridePath)
	disabledDisplay := config.DisplayConfig{AllowLayoutEdit: new(false), LayoutOverridePath: "/tmp/custom.yaml"}
	assertEq(t, "layout edit disabled", disabledDisplay.IsLayoutEditAllowed(), false)
	assertEq(t, "override path custom", disabledDisplay.GetLayoutOverridePath(), "/tmp/custom.yaml")
}

func TestConfig_Accessors(t *testing.T) {
	t.Parallel()
	assertLocationAndThemeAccessors(t)
	assertVideoAndWaveformAccessors(t)
	assertVoiceHubAndChatAccessors(t)
	assertHeaderAndDisplayAccessors(t)
}

func TestThemeNightSchedule(t *testing.T) {
	t.Parallel()

	for _, tc := range []struct {
		in      string
		want    int
		wantErr bool
	}{
		{in: "00:00", want: 0},
		{in: "06:30", want: 390},
		{in: "20:30", want: 1230},
		{in: "23:59", want: 1439},
		{in: "24:00", wantErr: true},
		{in: "12:60", wantErr: true},
		{in: "8:30", wantErr: true},
		{in: "abc", wantErr: true},
		{in: "ab:cd", wantErr: true},
		{in: "12:ab", wantErr: true},
		{in: "12-30", wantErr: true},
	} {
		got, err := config.ParseClockHHMM(tc.in)
		if tc.wantErr && err == nil {
			t.Fatalf("ParseClockHHMM(%q) expected error, got %d", tc.in, got)
		}
		if !tc.wantErr && (err != nil || got != tc.want) {
			t.Fatalf("ParseClockHHMM(%q) = (%d, %v), want (%d, nil)", tc.in, got, err, tc.want)
		}
	}

	for _, tc := range []struct {
		name, yaml, wantErr string
	}{
		{name: "valid overnight without coordinates", yaml: withBaseYAML("  theme:\n    mode: auto\n    night_start: \"20:30\"\n    night_end: \"06:30\"\n")},
		{name: "valid same-day without coordinates", yaml: withBaseYAML("  theme:\n    mode: auto\n    night_start: \"01:00\"\n    night_end: \"05:30\"\n")},
		{name: "missing night_end", yaml: withBaseYAML("  theme:\n    mode: auto\n    night_start: \"20:30\"\n"), wantErr: "night_start and night_end must both be set"},
		{name: "missing night_start", yaml: withBaseYAML("  theme:\n    mode: auto\n    night_end: \"06:30\"\n"), wantErr: "night_start and night_end must both be set"},
		{name: "invalid night_start 24:00", yaml: withBaseYAML("  theme:\n    mode: auto\n    night_start: \"24:00\"\n    night_end: \"06:30\"\n"), wantErr: "invalid theme night_start"},
		{name: "invalid night_start 8:30", yaml: withBaseYAML("  theme:\n    mode: auto\n    night_start: \"8:30\"\n    night_end: \"06:30\"\n"), wantErr: "invalid theme night_start"},
		{name: "invalid night_end abc", yaml: withBaseYAML("  theme:\n    mode: auto\n    night_start: \"20:30\"\n    night_end: \"abc\"\n"), wantErr: "invalid theme night_end"},
		{name: "equal start and end", yaml: withBaseYAML("  theme:\n    mode: auto\n    night_start: \"20:30\"\n    night_end: \"20:30\"\n"), wantErr: "night_start and night_end must not be equal"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			cfg, err := parseConfig(tc.yaml, mockGetenv(nil))
			if tc.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
					t.Fatalf("parseConfig() err = %v, want substring %q", err, tc.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			assertEq(t, "has schedule", cfg.Display.Theme.HasNightSchedule(), true)
		})
	}

	var nilTheme *config.ThemeConfig
	assertEq(t, "nil HasNightSchedule", nilTheme.HasNightSchedule(), false)
	active, ok := nilTheme.IsNightAt(time.Date(2026, 1, 15, 22, 0, 0, 0, time.UTC))
	assertEq(t, "nil IsNightAt", !active && !ok, true)
	active, ok = (&config.ThemeConfig{Mode: "auto"}).IsNightAt(time.Date(2026, 1, 15, 22, 0, 0, 0, time.UTC))
	assertEq(t, "unset IsNightAt", !active && !ok, true)
	active, ok = (&config.ThemeConfig{NightStart: "20:30", NightEnd: "20:30"}).IsNightAt(time.Date(2026, 1, 15, 22, 0, 0, 0, time.UTC))
	assertEq(t, "equal IsNightAt", !active && !ok, true)

	overnight := &config.ThemeConfig{Mode: "auto", NightStart: "20:30", NightEnd: "06:30"}
	sameDay := &config.ThemeConfig{Mode: "auto", NightStart: "01:00", NightEnd: "05:30"}
	for _, tc := range []struct {
		theme      *config.ThemeConfig
		hour, min  int
		wantActive bool
	}{
		{overnight, 20, 29, false},
		{overnight, 20, 30, true},
		{overnight, 23, 59, true},
		{overnight, 0, 0, true},
		{overnight, 6, 29, true},
		{overnight, 6, 30, false},
		{sameDay, 0, 59, false},
		{sameDay, 1, 0, true},
		{sameDay, 5, 29, true},
		{sameDay, 5, 30, false},
	} {
		gotActive, gotOK := tc.theme.IsNightAt(time.Date(2026, 1, 15, tc.hour, tc.min, 0, 0, time.UTC))
		if !gotOK || gotActive != tc.wantActive {
			t.Fatalf("IsNightAt(%02d:%02d) = (%v, %v), want (%v, true)", tc.hour, tc.min, gotActive, gotOK, tc.wantActive)
		}
	}
}

func TestIsValidNodeID(t *testing.T) {
	t.Parallel()
	tests := []struct {
		id   string
		want bool
	}{
		{"a", true},
		{"apolosign", true},
		{"node-1_test", true},
		{strings.Repeat("a", 64), true},
		{"", false},
		{"-bad", false},
		{"_bad", false},
		{"../evil", false},
		{"a/b", false},
		{"a.b", false},
		{"a b", false},
		{strings.Repeat("a", 65), false},
	}
	for _, tc := range tests {
		assertEq(t, "IsValidNodeID("+tc.id+")", config.IsValidNodeID(tc.id), tc.want)
	}
}

func TestDisplayConfig_GetLayoutOverridePathForNode(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name   string
		dc     config.DisplayConfig
		nodeID string
		want   string
	}{
		{
			name:   "empty node returns default",
			dc:     config.DisplayConfig{},
			nodeID: "",
			want:   config.DefaultLayoutOverridePath,
		},
		{
			name:   "derived from default path",
			dc:     config.DisplayConfig{},
			nodeID: "apolosign",
			want:   "/data/layout-override-apolosign.yaml",
		},
		{
			name:   "derived from custom path with ext",
			dc:     config.DisplayConfig{LayoutOverridePath: "/tmp/custom.yaml"},
			nodeID: "kiosk-1",
			want:   "/tmp/custom-kiosk-1.yaml",
		},
		{
			name:   "derived from custom path without ext",
			dc:     config.DisplayConfig{LayoutOverridePath: "/tmp/custom"},
			nodeID: "kiosk-1",
			want:   "/tmp/custom-kiosk-1",
		},
		{
			name: "explicit node override path wins",
			dc: config.DisplayConfig{
				LayoutOverridePath: "/tmp/base.yaml",
				Nodes: map[string]config.NodeDisplayConfig{
					"apolosign": {LayoutOverridePath: "/var/lib/mirror/apolo.yaml"},
				},
			},
			nodeID: "apolosign",
			want:   "/var/lib/mirror/apolo.yaml",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			assertEq(t, "path", tc.dc.GetLayoutOverridePathForNode(tc.nodeID), tc.want)
		})
	}
}

func TestParseConfig_NodeValidationErrors(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name, yaml, wantErr string
	}{
		{"unknown node key", withBaseYAML("  nodes:\n    apolosign:\n      bogus: 1\n"), "unknown key 'bogus' under display.nodes.apolosign"},
		{"unknown node widget key", withBaseYAML("  nodes:\n    apolosign:\n      widgets:\n        - id: w1\n          extra: true\n"), "unknown key 'extra' under display.nodes.apolosign.widgets"},
		{"removed header weather latitude in node", withBaseYAML("  nodes:\n    apolosign:\n      header:\n        weather:\n          latitude: 37.0\n"), "display.header.weather key 'latitude' was removed"},
		{"invalid node id traversal", withBaseYAML("  nodes:\n    \"../evil\":\n      hide_cursor: true\n"), "invalid display node id '../evil'"},
		{"invalid node grid", withBaseYAML("  nodes:\n    apolosign:\n      grid:\n        columns: 3\n        rows: 4\n"), "node 'apolosign': grid dimensions must be 6x2 or 3x6"},
		{"negative node rotation interval", withBaseYAML("  nodes:\n    apolosign:\n      rotation:\n        interval_seconds: -1\n"), "node 'apolosign' rotation interval_seconds must be non-negative"},
		{"negative node rotation pause", withBaseYAML("  nodes:\n    apolosign:\n      rotation:\n        pause_duration_seconds: -2\n"), "node 'apolosign' rotation pause_duration_seconds must be non-negative"},
		{"invalid node header weather refresh", withBaseYAML("  nodes:\n    apolosign:\n      header:\n        weather:\n          refresh_interval_seconds: 0\n"), "node 'apolosign' header weather refresh_interval_seconds must be positive"},
		{"invalid node header weather units", withBaseYAML("  nodes:\n    apolosign:\n      header:\n        weather:\n          units: kelvin\n"), "invalid node 'apolosign' header weather units 'kelvin'"},
		{"node widget missing id", withBaseYAML("  nodes:\n    apolosign:\n      widgets:\n        - dimensions: [2, 1]\n"), "node 'apolosign': widget at index 0 is missing required field 'id'"},
		{"node widget duplicate id", withBaseYAML("  nodes:\n    apolosign:\n      widgets:\n        - id: w1\n        - id: w1\n"), "node 'apolosign': duplicate widget id 'w1'"},
		{"node widget unknown id", withBaseYAML("  nodes:\n    apolosign:\n      widgets:\n        - id: ghost\n"), "node 'apolosign': widget 'ghost' does not exist in display.widgets"},
		{"node widget dims exceed node grid", withBaseYAML("  nodes:\n    apolosign:\n      grid:\n        columns: 3\n        rows: 6\n      widgets:\n        - id: w1\n          dimensions: [4, 2]\n"), "node 'apolosign': widget 'w1': invalid dimensions [4, 2]"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			_, err := parseConfig(tc.yaml, mockGetenv(nil))
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("parseConfig() err = %v, want substring %q", err, tc.wantErr)
			}
		})
	}
}

func TestParseConfig_ValidNodeConfig(t *testing.T) {
	t.Parallel()
	yamlText := "timezone: America/Los_Angeles\nlocation:\n  name: Home\n  latitude: 37.8\n  longitude: -122.2\ndisplay:\n  widgets:\n    - id: w1\n      type: spacer\n      dimensions: [4, 2]\n  nodes:\n    apolosign:\n      grid:\n        columns: 3\n        rows: 6\n      hide_cursor: true\n      allow_layout_edit: false\n      layout_override_path: /data/apolo-override.yaml\n      rotation:\n        interval_seconds: 45\n      header:\n        enabled: true\n        weather:\n          units: metric\n      widgets:\n        - id: w1\n          dimensions: [3, 4]\n          pinned: true\n"
	cfg, err := parseConfig(yamlText, mockGetenv(nil))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	node, ok := cfg.Display.Nodes["apolosign"]
	if !ok {
		t.Fatal("expected apolosign node")
	}
	assertEq(t, "node grid cols", node.Grid.Columns, 3)
	assertEq(t, "node grid rows", node.Grid.Rows, 6)
	assertEq(t, "node hide_cursor", *node.HideCursor, true)
	assertEq(t, "node allow_layout_edit", *node.AllowLayoutEdit, false)
	assertEq(t, "node weather lat", node.Header.Weather.Latitude, 37.8)
	assertEq(t, "node weather lon", node.Header.Weather.Longitude, -122.2)
	assertEq(t, "node weather loc", node.Header.Weather.Location, "Home")
	assertEq(t, "node weather refresh default", node.Header.Weather.GetRefreshIntervalSeconds(), 900)
	assertEq(t, "node widget pinned", *node.Widgets[0].Pinned, true)
}

func TestParseConfig_PowerValidationErrors(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name, yaml, wantErr string
	}{
		{"unknown display power key", withBaseYAML("  power:\n    bogus: 1\n"), "unknown key 'bogus' under display.power"},
		{"unknown night_schedule key", withBaseYAML("  power:\n    night_schedule:\n      bogus: '22:00'\n"), "unknown key 'bogus' under display.power.night_schedule"},
		{"unknown ambient_light key", withBaseYAML("  power:\n    ambient_light:\n      dark_luux: 10\n"), "unknown key 'dark_luux' under display.power.ambient_light"},
		{"unknown node power key", withBaseYAML("  nodes:\n    apolosign:\n      power:\n        bogus: 1\n"), "unknown key 'bogus' under display.nodes.apolosign.power"},
		{"invalid mode", withBaseYAML("  power:\n    mode: hibernate\n"), "power mode must be one of none, dim, sleep"},
		{"node invalid mode", withBaseYAML("  nodes:\n    apolosign:\n      power:\n        mode: standby\n"), "node 'apolosign' power mode must be one of none, dim, sleep"},
		{"dim_brightness below min", withBaseYAML("  power:\n    dim_brightness: 0.0\n"), "power dim_brightness must be between 0.01 and 1"},
		{"dim_brightness above max", withBaseYAML("  power:\n    dim_brightness: 1.5\n"), "power dim_brightness must be between 0.01 and 1"},
		{"dim_brightness nan", withBaseYAML("  power:\n    dim_brightness: .nan\n"), "power dim_brightness must be between 0.01 and 1"},
		{"overlay_opacity below min", withBaseYAML("  power:\n    overlay_opacity: -0.1\n"), "power overlay_opacity must be between 0 and 1"},
		{"overlay_opacity above max", withBaseYAML("  power:\n    overlay_opacity: 1.1\n"), "power overlay_opacity must be between 0 and 1"},
		{"idle_timeout negative", withBaseYAML("  power:\n    idle_timeout_seconds: -5\n"), "power idle_timeout_seconds must be non-negative"},
		{"night_schedule invalid start", withBaseYAML("  power:\n    night_schedule:\n      start: '24:00'\n"), "invalid power night_schedule.start"},
		{"night_schedule invalid end", withBaseYAML("  power:\n    night_schedule:\n      end: 'bad'\n"), "invalid power night_schedule.end"},
		{"ambient dark_lux negative", withBaseYAML("  power:\n    ambient_light:\n      dark_lux: -1\n"), "power ambient_light.dark_lux must be non-negative"},
		{"ambient bright_lux negative", withBaseYAML("  power:\n    ambient_light:\n      bright_lux: -1\n"), "power ambient_light.bright_lux must be non-negative"},
		{"ambient bright_lux less than dark_lux", withBaseYAML("  power:\n    ambient_light:\n      dark_lux: 50\n      bright_lux: 40\n"), "must be >= dark_lux"},
		{"ambient debounce negative", withBaseYAML("  power:\n    ambient_light:\n      debounce_seconds: -2\n"), "power ambient_light.debounce_seconds must be non-negative"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			_, err := parseConfig(tc.yaml, mockGetenv(nil))
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("parseConfig() err = %v, want substring %q", err, tc.wantErr)
			}
		})
	}
}

func TestDisplayPowerConfig_ParseAndResolve(t *testing.T) {
	t.Parallel()
	yamlText := withBaseYAML(`  power:
    mode: sleep
    idle_timeout_seconds: 300
    overlay_opacity: 1.0
    night_schedule:
      start: "23:00"
      end: "06:30"
  nodes:
    kiosk-dim:
      power:
        mode: dim
        dim_brightness: 0.12
        overlay_opacity: 0.0
        idle_timeout_seconds: 0
        night_schedule:
          start: "21:00"
          end: "21:00"
        ambient_light:
          enabled: true
          dark_lux: 20
          bright_lux: 100
          debounce_seconds: 15
    kiosk-inherit:
      hide_cursor: true
`)
	cfg, err := parseConfig(yamlText, mockGetenv(nil))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	def := cfg.Display.ResolvePowerForNode("unknown")
	if def == nil {
		t.Fatal("expected default power policy")
	}
	assertEq(t, "default mode", def.Mode, "sleep")
	assertEq(t, "default idle timeout", *def.IdleTimeoutSeconds, 300)
	if cfg.Display.ResolvePowerForNode("kiosk-inherit") != def {
		t.Fatal("expected kiosk-inherit to inherit display.power")
	}
	assertDimPowerOverride(t, cfg.Display.ResolvePowerForNode("kiosk-dim"))

	var emptyDisplay config.DisplayConfig
	if emptyDisplay.ResolvePowerForNode("any") != nil {
		t.Fatal("expected nil power policy when neither display nor node sets power")
	}
}

func assertDimPowerOverride(t *testing.T, dim *config.DisplayPowerConfig) {
	t.Helper()
	if dim == nil || dim.AmbientLight == nil {
		t.Fatalf("expected non-nil dim policy with ambient_light, got %+v", dim)
	}
	assertEq(t, "dim mode", dim.Mode, "dim")
	assertEq(t, "dim brightness", *dim.DimBrightness, 0.12)
	assertEq(t, "dim overlay_opacity", *dim.OverlayOpacity, 0.0)
	assertEq(t, "dim idle_timeout_seconds", *dim.IdleTimeoutSeconds, 0)
	assertEq(t, "ambient enabled", dim.AmbientLight.Enabled, true)
	assertEq(t, "ambient dark_lux", *dim.AmbientLight.DarkLux, 20.0)
	assertEq(t, "ambient bright_lux", *dim.AmbientLight.BrightLux, 100.0)
	assertEq(t, "ambient debounce_seconds", *dim.AmbientLight.DebounceSeconds, 15)
}

func TestEmberOTAConfig_ValidationAndAccessors(t *testing.T) {
	t.Parallel()
	var nilOTA *config.EmberOTAConfig
	assertEq(t, "nil enabled", nilOTA.IsEnabled(), false)
	assertEq(t, "nil interval default", nilOTA.GetCheckIntervalSeconds(), 300)
	zeroOTA := &config.EmberOTAConfig{}
	assertEq(t, "zero enabled", zeroOTA.IsEnabled(), false)
	assertEq(t, "zero interval default", zeroOTA.GetCheckIntervalSeconds(), 300)
	explicitZero := 0
	assertEq(t, "explicit zero interval", (&config.EmberOTAConfig{CheckIntervalSeconds: &explicitZero}).GetCheckIntervalSeconds(), 0)
	custom := 600
	enabled := true
	popOTA := &config.EmberOTAConfig{Enabled: &enabled, CheckIntervalSeconds: &custom}
	assertEq(t, "pop enabled", popOTA.IsEnabled(), true)
	assertEq(t, "pop interval", popOTA.GetCheckIntervalSeconds(), 600)

	invalidCases := []struct {
		name, yaml, wantErr string
	}{
		{"unknown key", withBaseYAML("  ember_ota:\n    bogus: true\n"), "unknown key 'bogus' under display.ember_ota"},
		{"negative check interval", withBaseYAML("  ember_ota:\n    check_interval_seconds: -1\n"), "display ember_ota check_interval_seconds must be non-negative"},
		{"enabled missing manifest_url", withBaseYAML("  ember_ota:\n    enabled: true\n"), "manifest_url must be an http(s) URL when enabled"},
		{"enabled invalid manifest_url", withBaseYAML("  ember_ota:\n    enabled: true\n    manifest_url: ftp://example.com/latest.json\n"), "manifest_url must be an http(s) URL when enabled"},
		{"disabled invalid manifest_url", withBaseYAML("  ember_ota:\n    enabled: false\n    manifest_url: not-a-url\n"), "manifest_url must be an http(s) URL"},
	}
	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			_, err := parseConfig(tc.yaml, mockGetenv(nil))
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("parseConfig() err = %v, want substring %q", err, tc.wantErr)
			}
		})
	}

	validCases := []struct {
		name, yaml   string
		wantEnabled  bool
		wantInterval int
		wantURL      string
	}{
		{"omitted defaults disabled", withBaseYAML(""), false, 300, ""},
		{"disabled empty url", withBaseYAML("  ember_ota:\n    enabled: false\n"), false, 300, ""},
		{"enabled https url", withBaseYAML("  ember_ota:\n    enabled: true\n    manifest_url: https://example.com/ember/latest.json\n    check_interval_seconds: 120\n"), true, 120, "https://example.com/ember/latest.json"},
		{"enabled http url zero ttl", withBaseYAML("  ember_ota:\n    enabled: true\n    manifest_url: http://127.0.0.1:9000/latest.json\n    check_interval_seconds: 0\n"), true, 0, "http://127.0.0.1:9000/latest.json"},
	}
	for _, tc := range validCases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			cfg, err := parseConfig(tc.yaml, mockGetenv(nil))
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			assertEq(t, "enabled", cfg.Display.EmberOTA.IsEnabled(), tc.wantEnabled)
			assertEq(t, "interval", cfg.Display.EmberOTA.GetCheckIntervalSeconds(), tc.wantInterval)
			if tc.wantURL != "" {
				assertEq(t, "manifest_url", cfg.Display.EmberOTA.ManifestURL, tc.wantURL)
			}
		})
	}
}

func TestDisplayVideoConfig_ValidationAndResolve(t *testing.T) {
	t.Parallel()
	var nilVideo *config.DisplayVideoConfig
	assertEq(t, "nil allows temp", nilVideo.AllowsTemporaryStreams(), true)
	assertEq(t, "nil allows persist", nilVideo.AllowsPersistentStreams(), true)
	zeroVideo := &config.DisplayVideoConfig{}
	assertEq(t, "zero allows temp", zeroVideo.AllowsTemporaryStreams(), true)
	assertEq(t, "zero allows persist", zeroVideo.AllowsPersistentStreams(), true)

	for _, tc := range []struct{ name, yaml, wantErr string }{
		{"unknown display video key", withBaseYAML("  video:\n    bogus: true\n"), "unknown key 'bogus' under display.video"},
		{"unknown node video key", withBaseYAML("  nodes:\n    apolosign:\n      video:\n        bogus: false\n"), "unknown key 'bogus' under display.nodes.apolosign.video"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			_, err := parseConfig(tc.yaml, mockGetenv(nil))
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("parseConfig() err = %v, want substring %q", err, tc.wantErr)
			}
		})
	}

	var emptyDisplay config.DisplayConfig
	if emptyDisplay.ResolveVideoForNode("any") != nil {
		t.Fatal("expected nil video policy when neither display nor node sets video")
	}

	baseOnlyYAML := withBaseYAML("  video:\n    temporary_streams: false\n    persistent_streams: false\n")
	baseCfg, err := parseConfig(baseOnlyYAML, mockGetenv(nil))
	if err != nil {
		t.Fatalf("parseConfig baseOnly failed: %v", err)
	}
	basePolicy := baseCfg.Display.ResolveVideoForNode("cockpit")
	assertEq(t, "base-only temp", basePolicy.AllowsTemporaryStreams(), false)
	assertEq(t, "base-only persist", basePolicy.AllowsPersistentStreams(), false)

	nodeOnlyYAML := withBaseYAML("  nodes:\n    apolosign:\n      video:\n        temporary_streams: false\n")
	nodeOnlyCfg, err := parseConfig(nodeOnlyYAML, mockGetenv(nil))
	if err != nil {
		t.Fatalf("parseConfig nodeOnly failed: %v", err)
	}
	if nodeOnlyCfg.Display.ResolveVideoForNode("other") != nil {
		t.Fatal("expected nil for node without video override when base is nil")
	}
	assertEq(t, "node-only temp", nodeOnlyCfg.Display.ResolveVideoForNode("apolosign").AllowsTemporaryStreams(), false)
	assertEq(t, "node-only persist default", nodeOnlyCfg.Display.ResolveVideoForNode("apolosign").AllowsPersistentStreams(), true)

	mergedYAML := withBaseYAML(`  video:
    temporary_streams: false
    persistent_streams: false
  nodes:
    apolosign:
      video:
        temporary_streams: true
    cockpit:
      video:
        persistent_streams: true
    inherit:
      hide_cursor: true
`)
	mergedCfg, err := parseConfig(mergedYAML, mockGetenv(nil))
	if err != nil {
		t.Fatalf("parseConfig merged failed: %v", err)
	}
	for _, tc := range []struct {
		nodeID      string
		wantTemp    bool
		wantPersist bool
	}{
		{"", false, false},
		{"unknown", false, false},
		{"inherit", false, false},
		{"apolosign", true, false},
		{"cockpit", false, true},
	} {
		got := mergedCfg.Display.ResolveVideoForNode(tc.nodeID)
		assertEq(t, tc.nodeID+" temp", got.AllowsTemporaryStreams(), tc.wantTemp)
		assertEq(t, tc.nodeID+" persist", got.AllowsPersistentStreams(), tc.wantPersist)
	}
}

func TestDisplayVideoConfig_VolumeScalingDefaultsAndPrecedence(t *testing.T) {
	t.Parallel()
	var nilVideo *config.DisplayVideoConfig
	assertEq(t, "nil HasVolumeScaling", nilVideo.HasVolumeScaling(), false)
	assertEq(t, "nil ResolveVolumeScale", nilVideo.ResolveVolumeScale("front_door", "temporary"), 1.0)

	zeroVideo := &config.DisplayVideoConfig{}
	assertEq(t, "zero HasVolumeScaling", zeroVideo.HasVolumeScaling(), false)
	assertEq(t, "zero ResolveVolumeScale", zeroVideo.ResolveVolumeScale("front_door", "temporary"), 1.0)

	half := 0.5
	scaled := &config.DisplayVideoConfig{
		TemporaryVolumeScale: &half,
		StreamVolumeScales: map[string]float64{
			"front_door": 1.0,
			"quiet_cam":  0.0,
			"cast_media": 0.25,
		},
	}
	assertEq(t, "scaled HasVolumeScaling", scaled.HasVolumeScaling(), true)

	mapOnly := &config.DisplayVideoConfig{
		StreamVolumeScales: map[string]float64{"front_door": 0.8},
	}
	assertEq(t, "map-only HasVolumeScaling", mapOnly.HasVolumeScaling(), true)

	for _, tc := range []struct {
		name     string
		cfg      *config.DisplayVideoConfig
		streamID string
		priority string
		want     float64
	}{
		{"temp uses temporary_volume_scale", scaled, "yard_cam", "temporary", 0.5},
		{"persistent defaults to 1.0", scaled, "other_cast", "persistent", 1.0},
		{"empty priority defaults to 1.0", scaled, "other_cast", "", 1.0},
		{"explicit 1.0 overrides temporary_volume_scale", scaled, "front_door", "temporary", 1.0},
		{"explicit 0.0 overrides temporary_volume_scale", scaled, "quiet_cam", "temporary", 0.0},
		{"explicit override applies to persistent stream", scaled, "cast_media", "persistent", 0.25},
		{"map-only unmapped temp defaults to 1.0", mapOnly, "yard_cam", "temporary", 1.0},
		{"map-only mapped temp uses override", mapOnly, "front_door", "temporary", 0.8},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			assertEq(t, tc.name, tc.cfg.ResolveVolumeScale(tc.streamID, tc.priority), tc.want)
		})
	}
}

func TestDisplayVideoConfig_VolumeScalingValidationErrors(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name, yaml, wantErr string
	}{
		{"base temp scale negative", withBaseYAML("  video:\n    temporary_volume_scale: -0.1\n"), "video temporary_volume_scale must be between 0 and 1"},
		{"base temp scale above 1", withBaseYAML("  video:\n    temporary_volume_scale: 1.2\n"), "video temporary_volume_scale must be between 0 and 1"},
		{"base temp scale nan", withBaseYAML("  video:\n    temporary_volume_scale: .nan\n"), "video temporary_volume_scale must be between 0 and 1"},
		{"base stream scale empty key", withBaseYAML("  video:\n    stream_volume_scales:\n      \"\": 0.5\n"), "video stream_volume_scales keys must be non-empty"},
		{"base stream scale whitespace key", withBaseYAML("  video:\n    stream_volume_scales:\n      \"   \": 0.5\n"), "video stream_volume_scales keys must be non-empty"},
		{"base stream scale negative", withBaseYAML("  video:\n    stream_volume_scales:\n      front_door: -0.01\n"), `video stream_volume_scales["front_door"] must be between 0 and 1`},
		{"base stream scale above 1", withBaseYAML("  video:\n    stream_volume_scales:\n      front_door: 1.01\n"), `video stream_volume_scales["front_door"] must be between 0 and 1`},
		{"base stream scale nan", withBaseYAML("  video:\n    stream_volume_scales:\n      front_door: .nan\n"), `video stream_volume_scales["front_door"] must be between 0 and 1`},
		{"node temp scale negative", withBaseYAML("  nodes:\n    wall-kiosk:\n      video:\n        temporary_volume_scale: -0.5\n"), "node 'wall-kiosk' video temporary_volume_scale must be between 0 and 1"},
		{"node stream scale empty key", withBaseYAML("  nodes:\n    wall-kiosk:\n      video:\n        stream_volume_scales:\n          \" \": 0.5\n"), "node 'wall-kiosk' video stream_volume_scales keys must be non-empty"},
		{"node stream scale inf", withBaseYAML("  nodes:\n    wall-kiosk:\n      video:\n        stream_volume_scales:\n          front_door: .inf\n"), `node 'wall-kiosk' video stream_volume_scales["front_door"] must be between 0 and 1`},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			_, err := parseConfig(tc.yaml, mockGetenv(nil))
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("parseConfig() err = %v, want substring %q", err, tc.wantErr)
			}
		})
	}
}

func TestDisplayVideoConfig_ResolveVolumeScalingMerge(t *testing.T) {
	t.Parallel()
	yamlText := withBaseYAML(`  video:
    temporary_volume_scale: 0.4
    stream_volume_scales:
      front_door: 0.9
      yard_cam: 0.2
  nodes:
    override-node:
      video:
        temporary_volume_scale: 0.6
        stream_volume_scales:
          front_door: 1.0
          side_cam: 0.0
    map-only-node:
      video:
        stream_volume_scales:
          yard_cam: 0.8
    inherit-node:
      video:
        temporary_streams: true
`)
	cfg, err := parseConfig(yamlText, mockGetenv(nil))
	if err != nil {
		t.Fatalf("parseConfig failed: %v", err)
	}

	overridePolicy := cfg.Display.ResolveVideoForNode("override-node")
	assertEq(t, "override temp scale", overridePolicy.ResolveVolumeScale("unknown_cam", "temporary"), 0.6)
	assertEq(t, "override front_door", overridePolicy.ResolveVolumeScale("front_door", "temporary"), 1.0)
	assertEq(t, "override inherits yard_cam", overridePolicy.ResolveVolumeScale("yard_cam", "temporary"), 0.2)
	assertEq(t, "override adds side_cam", overridePolicy.ResolveVolumeScale("side_cam", "temporary"), 0.0)

	// Base map must remain untouched after node merge.
	assertEq(t, "base front_door unchanged", cfg.Display.Video.StreamVolumeScales["front_door"], 0.9)
	if _, leaked := cfg.Display.Video.StreamVolumeScales["side_cam"]; leaked {
		t.Fatal("expected node stream_volume_scales entry not to mutate base map")
	}

	mapOnlyPolicy := cfg.Display.ResolveVideoForNode("map-only-node")
	assertEq(t, "map-only inherits temp scale", mapOnlyPolicy.ResolveVolumeScale("unknown_cam", "temporary"), 0.4)
	assertEq(t, "map-only overrides yard_cam", mapOnlyPolicy.ResolveVolumeScale("yard_cam", "temporary"), 0.8)
	assertEq(t, "map-only inherits front_door", mapOnlyPolicy.ResolveVolumeScale("front_door", "temporary"), 0.9)

	inheritPolicy := cfg.Display.ResolveVideoForNode("inherit-node")
	assertEq(t, "inherit temp scale", inheritPolicy.ResolveVolumeScale("unknown_cam", "temporary"), 0.4)
	assertEq(t, "inherit yard_cam", inheritPolicy.ResolveVolumeScale("yard_cam", "temporary"), 0.2)

	// Base has no StreamVolumeScales; node supplies StreamVolumeScales.
	noBaseMapYAML := withBaseYAML(`  video:
    temporary_volume_scale: 0.5
  nodes:
    kiosk:
      video:
        stream_volume_scales:
          front_door: 1.0
`)
	noBaseMapCfg, err := parseConfig(noBaseMapYAML, mockGetenv(nil))
	if err != nil {
		t.Fatalf("parseConfig noBaseMap failed: %v", err)
	}
	kioskPolicy := noBaseMapCfg.Display.ResolveVideoForNode("kiosk")
	assertEq(t, "kiosk temp scale", kioskPolicy.ResolveVolumeScale("yard_cam", "temporary"), 0.5)
	assertEq(t, "kiosk front_door", kioskPolicy.ResolveVolumeScale("front_door", "temporary"), 1.0)
}

func TestDisplayEmberTWAConfig(t *testing.T) {
	t.Parallel()

	const validFP = "eb:d9:92:22:03:4e:eb:34:2b:3b:5f:9a:5f:c9:e8:f8:01:12:2e:df:f9:ae:ec:60:22:a2:43:d7:13:c1:1a:8d"
	const validFPUpper = "EB:D9:92:22:03:4E:EB:34:2B:3B:5F:9A:5F:C9:E8:F8:01:12:2E:DF:F9:AE:EC:60:22:A2:43:D7:13:C1:1A:8D"

	var nilCfg *config.EmberTWAConfig
	assertEq(t, "nil enabled", nilCfg.IsEnabled(), false)
	assertEq(t, "nil pkg", nilCfg.GetPackageName(), config.DefaultEmberTWAPackageName)
	assertEq(t, "nil fps len", len(nilCfg.GetNormalizedFingerprints()), 0)

	cfg, err := parseConfig(withBaseYAML("  ember_twa:\n    sha256_cert_fingerprints:\n      - "+validFP+"\n"), mockGetenv(nil))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	assertEq(t, "enabled", cfg.Display.EmberTWA.IsEnabled(), true)
	assertEq(t, "default pkg", cfg.Display.EmberTWA.GetPackageName(), "ventures.brock.ember")
	fps := cfg.Display.EmberTWA.GetNormalizedFingerprints()
	assertEq(t, "fps len", len(fps), 1)
	assertEq(t, "normalized fp", fps[0], validFPUpper)

	for _, tc := range []struct {
		name, yaml, wantErr string
	}{
		{"unknown key", withBaseYAML("  ember_twa:\n    bogus: 1\n"), "unknown key 'bogus' under display.ember_twa"},
		{"invalid package name", withBaseYAML("  ember_twa:\n    package_name: notapackage\n"), "display ember_twa package_name must be a valid dot-separated Android package name"},
		{"invalid fingerprint", withBaseYAML("  ember_twa:\n    sha256_cert_fingerprints:\n      - deadbeef\n"), "display ember_twa sha256_cert_fingerprints[0] must be a colon-separated 32-byte hex SHA-256 fingerprint"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			_, err := parseConfig(tc.yaml, mockGetenv(nil))
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("parseConfig() err = %v, want substring %q", err, tc.wantErr)
			}
		})
	}
}
