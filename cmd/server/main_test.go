package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/azylman/mirrormere/internal/api"
	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/events"
	"github.com/azylman/mirrormere/internal/render"
)

type failWriter struct{}

func WithAddrChan(ch chan<- string) Option   { return func(rc *runConfig) { rc.addrChan = ch } }
func WithHupChan(ch <-chan os.Signal) Option { return func(rc *runConfig) { rc.hupChan = ch } }
func WithOnReload(fn func()) Option          { return func(rc *runConfig) { rc.onReload = fn } }
func WithConfigPollInterval(d time.Duration) Option {
	return func(rc *runConfig) { rc.configPollInterval = d }
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func (failWriter) Write(p []byte) (int, error) {
	return 0, errors.New("simulated stdout write failure")
}

type testDaemon struct {
	baseURL, configPath, tmpDir string
	hupChan                     chan os.Signal
	reloadedChan                chan struct{}
	stdout, stderr              *bytes.Buffer
	cancel                      context.CancelFunc
}

func writeTestCustomWidget(t *testing.T, tmpDir string, customWidget map[string]string) {
	t.Helper()
	if customWidget == nil {
		return
	}
	wDir := filepath.Join(tmpDir, "widgets", customWidget["name"])
	if m, ok := customWidget["manifest"]; ok {
		if err := os.MkdirAll(wDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(wDir, "manifest.yaml"), []byte(m), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if v, ok := customWidget["view"]; ok {
		if err := os.MkdirAll(filepath.Join(wDir, "views"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(wDir, "views", "widget.html"), []byte(v), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func startDaemon(t *testing.T, yamlContent, customCSS string, customWidget map[string]string) *testDaemon {
	t.Helper()
	tmpDir := t.TempDir()
	configPath := filepath.Join(tmpDir, "config.yaml")
	if yamlContent == "" {
		yamlContent = "timezone: UTC\ndisplay:\n  widgets:\n    - id: spacer\n      type: spacer\n      dimensions: [6, 2]\n"
	}
	if err := os.WriteFile(configPath, []byte(yamlContent), 0o644); err != nil {
		t.Fatal(err)
	}
	if customCSS != "" {
		if err := os.WriteFile(filepath.Join(tmpDir, "custom.css"), []byte(customCSS), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(filepath.Join(tmpDir, "web", "static", "ui"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tmpDir, "web", "static", "ui", "app.js"), []byte("console.log('init');"), 0o644); err != nil {
		t.Fatal(err)
	}
	writeTestCustomWidget(t, tmpDir, customWidget)

	ctx, cancel := context.WithCancel(context.Background())
	readyChan, addrChan, hupChan, reloadedChan := make(chan struct{}, 1), make(chan string, 1), make(chan os.Signal, 1), make(chan struct{}, 1)
	var stdout, stderr bytes.Buffer
	errChan := make(chan error, 1)

	go func() {
		errChan <- RunWithReady(ctx, []string{configPath}, &stdout, &stderr, readyChan,
			WithAddrChan(addrChan), WithHupChan(hupChan), WithOnReload(func() {
				select {
				case reloadedChan <- struct{}{}:
				default:
				}
			}))
	}()

	var baseURL string
	select {
	case <-readyChan:
		baseURL = "http://" + <-addrChan
	case err := <-errChan:
		t.Fatalf("RunWithReady failed: %v", err)
	case <-time.After(3 * time.Second):
		t.Fatal("timeout waiting ready")
	}

	t.Cleanup(func() {
		cancel()
		select {
		case <-errChan:
		case <-time.After(3 * time.Second):
		}
	})

	return &testDaemon{
		baseURL: baseURL, hupChan: hupChan, reloadedChan: reloadedChan,
		stdout: &stdout, stderr: &stderr, tmpDir: tmpDir, configPath: configPath, cancel: cancel,
	}
}

func TestRunMain(t *testing.T) {
	tests := []struct {
		name, wantErr string
		args          []string
	}{
		{name: "help", args: []string{"-help"}},
		{name: "unsupported_flag", args: []string{"-invalid-arg"}, wantErr: "flags are not supported"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := run(tc.args)
			if (err == nil) != (tc.wantErr == "") || (err != nil && !strings.Contains(err.Error(), tc.wantErr)) {
				t.Fatalf("run(%q) error = %v, want %q", tc.args, err, tc.wantErr)
			}
		})
	}
}

type fakeSnapProvider struct {
	snap  *config.Snapshot
	theme string
}

func (f *fakeSnapProvider) CurrentSnapshot() *config.Snapshot { return f.snap }
func (*fakeSnapProvider) GetWidgetState(string) (any, string, string, bool) {
	return nil, "", "", false
}
func (*fakeSnapProvider) CurrentStatus() config.Status { return config.Status{} }
func (f *fakeSnapProvider) GetTheme() string           { return f.theme }
func (f *fakeSnapProvider) SetTheme(s string)          { f.theme = s }

func householdSnap(tz, themeMode string, withCoords bool) *fakeSnapProvider {
	cfg := &config.Config{Timezone: tz, Display: config.DisplayConfig{Theme: &config.ThemeConfig{Mode: themeMode}}}
	if withCoords {
		lat, lon := 37.7749, -122.4194
		cfg.LocationConfig = &config.LocationConfig{Latitude: &lat, Longitude: &lon}
	}
	return &fakeSnapProvider{theme: "day", snap: &config.Snapshot{Config: cfg}}
}

func TestHouseholdNowFunc(t *testing.T) {
	tests := []struct {
		name     string
		sp       render.StateSnapshotProvider
		wantZone string
	}{
		{"nil_provider", nil, time.Local.String()},
		{"nil_snapshot", &fakeSnapProvider{}, time.Local.String()},
		{"valid_tz", householdSnap("Asia/Tokyo", "", false), "Asia/Tokyo"},
		{"invalid_tz", householdSnap("Invalid/TZ", "", false), "UTC"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := householdNowFunc(tc.sp)().Location().String(); got != tc.wantZone {
				t.Fatalf("location = %q, want %q", got, tc.wantZone)
			}
		})
	}
}

func TestHouseholdThemeFunc(t *testing.T) {
	tests := []struct {
		name  string
		sp    render.StateSnapshotProvider
		oneOf []string
	}{
		{"nil_provider", nil, []string{"day"}},
		{"nil_snapshot", &fakeSnapProvider{}, []string{"day"}},
		{"fixed_day", householdSnap("", "day", false), []string{"day"}},
		{"fixed_night", householdSnap("", "night", false), []string{"night"}},
		{"auto_without_coords", householdSnap("", "auto", false), []string{"day"}},
		{"auto_with_coords_follows_sun", householdSnap("", "auto", true), []string{"day", "night"}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := householdThemeFunc(tc.sp)(); !slices.Contains(tc.oneOf, got) {
				t.Fatalf("theme = %q, want one of %q", got, tc.oneOf)
			}
		})
	}
}

func TestEvaluateThemeTransition(t *testing.T) {
	tests := []struct {
		name, currentTheme string // "" means no theme func
		sp                 *fakeSnapProvider
		want               bool
		wantTheme          string
	}{
		{name: "nil_theme_func", sp: &fakeSnapProvider{theme: "day"}, wantTheme: "day"},
		{name: "nil_provider", currentTheme: "night"},
		{name: "unchanged", currentTheme: "day", sp: &fakeSnapProvider{theme: "day"}, wantTheme: "day"},
		{name: "changed", currentTheme: "night", sp: &fakeSnapProvider{theme: "day"}, want: true, wantTheme: "night"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var cur func() string
			if tc.currentTheme != "" {
				cur = func() string { return tc.currentTheme }
			}
			var prov interface {
				GetTheme() string
				SetTheme(theme string)
			}
			if tc.sp != nil {
				prov = tc.sp
			}
			hub := events.NewHub(events.HubConfig{}, nil, nil)
			defer hub.Close()
			if got := evaluateThemeTransition(cur, prov, hub, slog.Default()); got != tc.want {
				t.Fatalf("transition = %v, want %v", got, tc.want)
			}
			if tc.sp != nil && tc.sp.theme != tc.wantTheme {
				t.Fatalf("provider theme = %q, want %q", tc.sp.theme, tc.wantTheme)
			}
		})
	}
}

func TestBuildDisplayHandler_Getters(t *testing.T) {
	enabled := true
	configured := &config.Config{Timezone: "Asia/Tokyo", Display: config.DisplayConfig{
		HideCursor: true, Perf: true, RemoteURL: "http://remote.example.com", Grid: config.GridConfig{Columns: 3, Rows: 6},
		Header: config.HeaderConfig{Video: &config.HeaderVideoConfig{Enabled: &enabled, StreamURL: "http://camera.example.com/stream"}},
	}}
	tests := []struct {
		name, wantGrid, wantTZ, wantRemote, wantVideoStream string
		sp                                                  *fakeSnapProvider
		wantHideCursor, wantPerf                            bool
	}{
		{name: "no_snapshot_defaults", sp: &fakeSnapProvider{}, wantGrid: "6x2", wantTZ: "UTC"},
		{
			name: "configured_portrait", sp: &fakeSnapProvider{snap: &config.Snapshot{Config: configured}}, wantGrid: "3x6", wantTZ: "Asia/Tokyo",
			wantRemote: "http://remote.example.com", wantVideoStream: "http://camera.example.com/stream", wantHideCursor: true, wantPerf: true,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			h := buildDisplayHandler(tc.sp, func() string { return "night" })
			var gotStream string
			if v := h.HeaderVideo(); v != nil {
				gotStream = v.StreamURL
			}
			if h.Grid() != tc.wantGrid || h.Timezone() != tc.wantTZ || h.RemoteURL() != tc.wantRemote || h.HideCursor() != tc.wantHideCursor ||
				h.Perf() != tc.wantPerf || gotStream != tc.wantVideoStream || h.Theme() != "night" {
				t.Fatalf("grid=%q tz=%q remote=%q hide=%v perf=%v stream=%q theme=%q", h.Grid(), h.Timezone(), h.RemoteURL(), h.HideCursor(), h.Perf(), gotStream, h.Theme())
			}
		})
	}
}

func TestBuildDisplayHandler_NodeAware(t *testing.T) {
	t.Parallel()
	enabled := true
	cfg := &config.Config{
		Timezone: "UTC",
		Display:  config.DisplayConfig{Grid: config.GridConfig{Columns: 6, Rows: 2}},
	}
	snap := &config.Snapshot{
		Config: cfg,
		Nodes: map[string]*config.NodeSnapshot{
			"apolosign": {
				NodeID:     "apolosign",
				Grid:       config.GridConfig{Columns: 3, Rows: 6},
				HideCursor: true,
				Perf:       true,
				Header:     config.HeaderConfig{Video: &config.HeaderVideoConfig{Enabled: &enabled, StreamURL: "http://apolo.example/stream"}},
				Power:      &config.DisplayPowerConfig{Mode: "dim"},
			},
		},
	}
	h := buildDisplayHandler(&fakeSnapProvider{snap: snap}, func() string { return "day" })
	rec := httptest.NewRecorder()
	h.GetDisplay(rec, httptest.NewRequest(http.MethodGet, "/display?node=apolosign", http.NoBody))
	if rec.Code != http.StatusOK {
		t.Fatalf("code = %d, want 200", rec.Code)
	}
	body := rec.Body.String()
	for _, want := range []string{`data-node="apolosign"`, `data-grid="3x6"`, `data-hide-cursor="true"`, `data-power-policy="{&#34;mode&#34;:&#34;dim&#34;}"`, `data-header-video="true"`, `data-stream-url="http://apolo.example/stream"`, `<script defer src="static/js/perf.js"></script>`} {
		if !strings.Contains(body, want) {
			t.Fatalf("body missing %q: %s", want, body)
		}
	}
}

func TestHouseholdThemeAt(t *testing.T) {
	t.Parallel()
	lat, lon := 37.7749, -122.4194
	scheduledCfg := &config.Config{
		Timezone: "America/Los_Angeles",
		Display: config.DisplayConfig{
			Theme: &config.ThemeConfig{Mode: "auto", NightStart: "20:30", NightEnd: "06:30"},
		},
	}
	solarCfg := &config.Config{
		Timezone:       "America/Los_Angeles",
		LocationConfig: &config.LocationConfig{Latitude: &lat, Longitude: &lon},
		Display: config.DisplayConfig{
			Theme: &config.ThemeConfig{Mode: "auto"},
		},
	}
	tests := []struct {
		name string
		cfg  *config.Config
		utc  time.Time
		want string
	}{
		{name: "schedule before start 20:29 local", cfg: scheduledCfg, utc: time.Date(2026, 1, 16, 4, 29, 0, 0, time.UTC), want: "day"},
		{name: "schedule at start 20:30 local", cfg: scheduledCfg, utc: time.Date(2026, 1, 16, 4, 30, 0, 0, time.UTC), want: "night"},
		{name: "schedule before end 06:29 local", cfg: scheduledCfg, utc: time.Date(2026, 1, 15, 14, 29, 0, 0, time.UTC), want: "night"},
		{name: "schedule at end 06:30 local", cfg: scheduledCfg, utc: time.Date(2026, 1, 15, 14, 30, 0, 0, time.UTC), want: "day"},
		{name: "solar fallback midday local", cfg: solarCfg, utc: time.Date(2026, 1, 15, 20, 0, 0, 0, time.UTC), want: "day"},
		{name: "solar fallback 02:00 local", cfg: solarCfg, utc: time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC), want: "night"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			cfgCopy := *tc.cfg
			sp := &fakeSnapProvider{snap: &config.Snapshot{Config: &cfgCopy}}
			if got := householdThemeAt(sp, tc.utc); got != tc.want {
				t.Fatalf("householdThemeAt(%v) = %q, want %q", tc.utc, got, tc.want)
			}
		})
	}
}

func TestBuildDisplayHandler_VoiceWaveform(t *testing.T) {
	t.Parallel()
	enabled := true
	tests := []struct {
		name    string
		voice   *config.DisplayVoiceConfig
		wantNil bool
	}{
		{name: "no voice section", voice: nil, wantNil: true},
		{name: "voice without waveform", voice: &config.DisplayVoiceConfig{}, wantNil: true},
		{name: "waveform disabled", voice: &config.DisplayVoiceConfig{Waveform: &config.VoiceWaveformConfig{Enabled: new(false)}}, wantNil: true},
		{name: "waveform enabled", voice: &config.DisplayVoiceConfig{Waveform: &config.VoiceWaveformConfig{Enabled: &enabled, LevelsURL: "http://127.0.0.1:9100/levels", Gain: new(1.5)}}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			sp := &fakeSnapProvider{theme: "day", snap: &config.Snapshot{Config: &config.Config{Timezone: "UTC", Display: config.DisplayConfig{Voice: tc.voice}}}}
			h := buildDisplayHandler(sp, func() string { return "day" })
			wv := h.VoiceWaveform()
			if tc.wantNil {
				if wv != nil {
					t.Fatalf("voice waveform = %+v, want nil", wv)
				}
				return
			}
			if wv == nil || !wv.Enabled || wv.LevelsURL != "http://127.0.0.1:9100/levels" || wv.Gain != 1.5 {
				t.Fatalf("voice waveform = %+v", wv)
			}
		})
	}
}

func setupRunCLIArgs(t *testing.T, tmpDir string, chdir bool, yamlData string, defaultArgs []string) []string {
	t.Helper()
	if chdir {
		repoWidgets, err := filepath.Abs(filepath.Join("..", "..", "widgets"))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(repoWidgets, filepath.Join(tmpDir, "widgets")); err != nil {
			t.Fatal(err)
		}
		t.Chdir(tmpDir)
	}
	if yamlData != "" {
		cfgFile := filepath.Join(tmpDir, "config.yaml")
		if err := os.WriteFile(cfgFile, []byte(yamlData), 0o644); err != nil {
			t.Fatal(err)
		}
		return []string{cfgFile}
	}
	return defaultArgs
}

func TestRun_CLIAndErrors(t *testing.T) {
	tests := []struct {
		name, envCfg, yamlData, wantErr string
		args                            []string
		useFailOut, useFailErr, chdir   bool
	}{
		{name: "flag_h", args: []string{"-h"}},
		{name: "flag_help", args: []string{"-help"}},
		{name: "flag_double_dash_help", args: []string{"--help"}},
		{name: "help_fail_stderr", args: []string{"-h"}, useFailErr: true, wantErr: "simulated"},
		{name: "invalid_flag", args: []string{"-nonexistent"}, wantErr: "flags are not supported"},
		{name: "flag_port_rejected", args: []string{"-port", "8080"}, wantErr: "flags are not supported"},
		{name: "missing_config_arg", args: []string{"/nonexistent/missing.yaml"}, wantErr: "failed to read configuration file"},
		{name: "missing_config_env", envCfg: "/nonexistent/from/env.yaml", args: []string{}, wantErr: "failed to read configuration file"},
		{name: "invalid_yaml", yamlData: "timezone: [invalid yaml", wantErr: "failed to initialize configuration manager"},
		{name: "bind_error", yamlData: "timezone: UTC\nhost: \"999.999.999.999\"\nport: 80\ndisplay:\n  widgets:\n    - id: spacer\n      type: spacer\n      dimensions: [6, 2]\n", wantErr: "failed to bind address"},
		{name: "fail_stdout", yamlData: "timezone: UTC\nhost: \"127.0.0.1\"\nport: 0\ndisplay:\n  widgets:\n    - id: spacer\n      type: spacer\n      dimensions: [6, 2]\n", useFailOut: true, wantErr: "simulated stdout write failure"},
		{name: "fail_stdout_outside_repo_css_fallback", yamlData: "timezone: UTC\nhost: \"127.0.0.1\"\nport: 0\ndisplay:\n  widgets:\n    - id: spacer\n      type: spacer\n      dimensions: [6, 2]\n", useFailOut: true, chdir: true, wantErr: "simulated stdout write failure"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			tmpDir := t.TempDir()
			args := setupRunCLIArgs(t, tmpDir, tc.chdir, tc.yamlData, tc.args)
			t.Setenv("CONFIG_PATH", tc.envCfg)
			var stdout, stderr bytes.Buffer
			var outW, errW io.Writer = &stdout, &stderr
			if tc.useFailOut {
				outW = failWriter{}
			}
			if tc.useFailErr {
				errW = failWriter{}
			}

			err := Run(context.Background(), args, outW, errW)
			if tc.wantErr == "" {
				if err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
			} else if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("expected error containing %q, got %v", tc.wantErr, err)
			}
		})
	}
}

type safeTestTransport struct {
	base http.RoundTripper
}

func (s safeTestTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return s.base.RoundTrip(req)
}

func newTestClient() *http.Client {
	return &http.Client{
		Transport: safeTestTransport{base: http.DefaultTransport},
		Timeout:   5 * time.Second,
	}
}

func runDaemonSmokeEndpoints(t *testing.T, baseURL string) {
	t.Helper()
	c := newTestClient()
	endpoints := []struct {
		path, match string
		status      int
	}{
		{"/healthz", "", 200},
		{"/api/audio", `"volume":75`, 200},
		{"/api/video/state", `"mode":"widgets"`, 200},
		{"/display", "static/ui/app.js", 200},
		{"/display?ui=react", "static/ui/app.js", 200},
		{"/style.css", "", 200},
	}
	for _, ep := range endpoints {
		req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, baseURL+ep.path, http.NoBody)
		if err != nil {
			t.Fatal(err)
		}
		r, err := c.Do(req)
		if err != nil || r.StatusCode != ep.status {
			t.Fatalf("GET %s = %v, err=%v", ep.path, r.StatusCode, err)
		}
		b, err := io.ReadAll(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		_ = r.Body.Close()
		if ep.match != "" && !strings.Contains(string(b), ep.match) {
			t.Fatalf("GET %s = %s", ep.path, string(b))
		}
	}

	completeReq, err := http.NewRequestWithContext(context.Background(), http.MethodPost, baseURL+"/api/lists/test/items/item-1/complete", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	completeResp, err := c.Do(completeReq)
	if err != nil || completeResp.StatusCode != http.StatusNotFound {
		t.Fatalf("POST /api/lists/test/items/item-1/complete = %v, err=%v", completeResp.StatusCode, err)
	}
	_ = completeResp.Body.Close()

	artworkReq, err := http.NewRequestWithContext(context.Background(), http.MethodGet, baseURL+"/api/widgets/missing/artwork?entity_id=media_player.one", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	artworkResp, err := c.Do(artworkReq)
	if err != nil || artworkResp.StatusCode != http.StatusNotFound {
		t.Fatalf("GET /api/widgets/missing/artwork = %v, err=%v", artworkResp.StatusCode, err)
	}
	_ = artworkResp.Body.Close()

	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, baseURL+"/api/events", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	r, err := c.Do(req)
	if err != nil || r.StatusCode != http.StatusOK {
		t.Fatalf("events: %v", err)
	}
	buf := make([]byte, 256)
	n, err := r.Body.Read(buf)
	if err != nil && !errors.Is(err, io.EOF) {
		t.Fatal(err)
	}
	_ = r.Body.Close()
	if n == 0 {
		t.Fatal("empty events chunk")
	}
}

func TestRun_DaemonLifecycleAndSmoke(t *testing.T) {
	tests := []struct {
		name, envHost, envPort string
		smokeCheck             bool
	}{
		{name: "composition_smoke", smokeCheck: true},
		{name: "env_host_port_ignored", envHost: "1.2.3.4", envPort: "9999"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if tc.envHost != "" {
				t.Setenv("HOST", tc.envHost)
			}
			if tc.envPort != "" {
				t.Setenv("PORT", tc.envPort)
			}

			yamlContent := "host: \"127.0.0.1\"\nport: 0\ntimezone: America/New_York\ndisplay:\n  header:\n    video:\n      enabled: true\n      stream_id: \"test-cam\"\n      stream_url: \"http://camera.example.com/stream.m3u8\"\n      control_url: \"http://controller.example.com/wake\"\n      type: \"webrtc\"\n  widgets:\n    - id: default-spacer\n      type: spacer\n      dimensions: [6, 2]\n"
			d := startDaemon(t, yamlContent, "", nil)

			if tc.smokeCheck {
				runDaemonSmokeEndpoints(t, d.baseURL)
				return
			}
			if tc.envHost != "" {
				if strings.Contains(d.baseURL, "1.2.3.4") || strings.HasSuffix(d.baseURL, ":9999") {
					t.Fatalf("env host/port not ignored: %s", d.baseURL)
				}
			}
		})
	}
}

func applySighupAction(t *testing.T, d *testDaemon, action string) {
	t.Helper()
	var err error
	switch action {
	case "valid_yaml":
		err = os.WriteFile(d.configPath, []byte("host: \"127.0.0.1\"\nport: 0\ntimezone: UTC\ndisplay:\n  widgets:\n    - id: s\n      type: spacer\n      dimensions: [6, 2]\n"), 0o644)
	case "invalid_yaml":
		err = os.WriteFile(d.configPath, []byte("timezone: [invalid: -"), 0o644)
	case "read_error":
		err = os.Remove(d.configPath)
	case "style_reload":
		err = os.WriteFile(filepath.Join(d.tmpDir, "custom.css"), []byte("body { background: #9b59b6; }"), 0o644)
	case "widget_reload":
		err = os.WriteFile(filepath.Join(d.tmpDir, "widgets", "clock", "views", "widget.html"), []byte("<div>Hot Reloaded Clock View</div>"), 0o644)
	case "web_reload":
		err = os.WriteFile(filepath.Join(d.tmpDir, "web", "static", "ui", "app.js"), []byte("console.log('hot-reloaded');"), 0o644)
	case "host_port_change":
		err = os.WriteFile(d.configPath, []byte("host: \"127.0.0.2\"\nport: 9090\ntimezone: UTC\ndisplay:\n  widgets:\n    - id: s\n      type: spacer\n      dimensions: [6, 2]\n"), 0o644)
	}
	if err != nil {
		t.Fatal(err)
	}
}

func listenSseEvents(ctx context.Context, t *testing.T, baseURL string) <-chan string {
	t.Helper()
	sseEvents := make(chan string, 20)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/api/events", http.NoBody)
	if err != nil {
		t.Fatalf("SSE request: %v", err)
	}
	resp, err := newTestClient().Do(req)
	if err != nil {
		t.Fatalf("SSE connect: %v", err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	go func() {
		scanner := bufio.NewScanner(resp.Body)
		for scanner.Scan() {
			line := scanner.Text()
			if after, ok := strings.CutPrefix(line, "event: "); ok {
				sseEvents <- after
			}
		}
	}()
	return sseEvents
}

func waitSseEvent(t *testing.T, sseEvents <-chan string, wantEvt string) {
	t.Helper()
	deadline := time.After(3 * time.Second)
	for {
		select {
		case evt := <-sseEvents:
			if evt == wantEvt {
				return
			}
		case <-deadline:
			t.Fatalf("timeout waiting for SSE event %s", wantEvt)
		}
	}
}

func assertDaemonHTTPResponse(t *testing.T, baseURL, path, wantBody string) {
	t.Helper()
	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, baseURL+path, http.NoBody)
	if err != nil {
		t.Fatalf("assert response request: %v", err)
	}
	r, err := newTestClient().Do(req)
	if err != nil || r.StatusCode != http.StatusOK {
		t.Fatalf("GET %s failed: %v", path, err)
	}
	b, err := io.ReadAll(r.Body)
	if err != nil {
		t.Fatalf("read response body: %v", err)
	}
	_ = r.Body.Close()
	if !strings.Contains(string(b), wantBody) {
		t.Fatalf("GET %s = %s, want %s", path, string(b), wantBody)
	}
}

func assertDaemonDisplayLKGC(t *testing.T, baseURL string) {
	t.Helper()
	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, baseURL+"/display", http.NoBody)
	if err != nil {
		t.Fatalf("display request: %v", err)
	}
	r, err := newTestClient().Do(req)
	if err != nil || r.StatusCode != http.StatusOK {
		t.Fatalf("display LKGC: %v", err)
	}
	_ = r.Body.Close()
}

func TestRun_SIGHUP(t *testing.T) {
	tests := []struct {
		name, action, wantEvtType, wantLogSub, wantHTTPPath, wantHTTPBody string
	}{
		{name: "valid_yaml", action: "valid_yaml", wantLogSub: "configuration reloaded successfully on SIGHUP"},
		{name: "invalid_yaml_lkgc", action: "invalid_yaml", wantLogSub: "failed to validate configuration on SIGHUP; retaining LKGC"},
		{name: "read_error_lkgc", action: "read_error", wantLogSub: "failed to read configuration file on SIGHUP"},
		{name: "style_reload", action: "style_reload", wantEvtType: events.EventStyleReload, wantHTTPPath: "/style.css", wantHTTPBody: "body { background: #9b59b6; }"},
		{name: "widget_reload", action: "widget_reload", wantEvtType: events.EventWidgetReload, wantHTTPPath: "/api/widgets/clock-instance/render", wantHTTPBody: "<div>Hot Reloaded Clock View</div>"},
		{name: "web_reload", action: "web_reload", wantEvtType: events.EventSystemReload, wantLogSub: "web_reloaded=true"},
		{name: "host_port_change", action: "host_port_change", wantLogSub: "host or port changed in configuration; server restart required"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			initYAML := "host: \"127.0.0.1\"\nport: 0\ntimezone: UTC\ndisplay:\n  widgets:\n    - id: clock-instance\n      type: clock\n      dimensions: [6, 2]\n"
			customWidget := map[string]string{
				"name":     "clock",
				"manifest": "name: clock\nversion: \"1.0.0\"\nprovider: spacer\ndefault_dimensions: [6, 2]\n",
				"view":     "<div>Original Clock View</div>",
			}
			initCSS := "body { background: #000; }"
			d := startDaemon(t, initYAML, initCSS, customWidget)

			var sseEvents <-chan string
			if tc.wantEvtType != "" {
				sseEvents = listenSseEvents(t.Context(), t, d.baseURL)
			}

			applySighupAction(t, d, tc.action)

			d.hupChan <- syscall.SIGHUP
			select {
			case <-d.reloadedChan:
			case <-time.After(3 * time.Second):
				t.Fatal("timeout waiting for reload")
			}

			if tc.wantEvtType != "" {
				waitSseEvent(t, sseEvents, tc.wantEvtType)
			}

			if tc.wantHTTPPath != "" {
				assertDaemonHTTPResponse(t, d.baseURL, tc.wantHTTPPath, tc.wantHTTPBody)
			}

			if tc.wantLogSub != "" {
				if out := d.stdout.String() + d.stderr.String(); !strings.Contains(out, tc.wantLogSub) {
					t.Fatalf("expected log containing %q, got: %s", tc.wantLogSub, out)
				}
			}
			if tc.action == "invalid_yaml" || tc.action == "read_error" {
				assertDaemonDisplayLKGC(t, d.baseURL)
			}
		})
	}
}

func doDaemonJSONRequest(t *testing.T, method, url, body string, out any) {
	t.Helper()
	var bodyReader io.Reader = http.NoBody
	if body != "" {
		bodyReader = strings.NewReader(body)
	}
	req, err := http.NewRequestWithContext(t.Context(), method, url, bodyReader)
	if err != nil {
		t.Fatalf("build %s %s: %v", method, url, err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := newTestClient().Do(req)
	if err != nil {
		t.Fatalf("%s %s failed: %v", method, url, err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read %s %s body: %v", method, url, err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("%s %s status = %d, want 200: %s", method, url, resp.StatusCode, string(raw))
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			t.Fatalf("unmarshal %s %s: %v (%s)", method, url, err, string(raw))
		}
	}
}

func doDaemonGetBody(t *testing.T, url string) string {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, url, http.NoBody)
	if err != nil {
		t.Fatalf("build GET %s: %v", url, err)
	}
	resp, err := newTestClient().Do(req)
	if err != nil {
		t.Fatalf("GET %s failed: %v", url, err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read GET %s body: %v", url, err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET %s status = %d, want 200: %s", url, resp.StatusCode, string(raw))
	}
	return string(raw)
}

func assertDisplayNodeShell(t *testing.T, url string, want, notWant []string) {
	t.Helper()
	body := doDaemonGetBody(t, url)
	for _, s := range want {
		if !strings.Contains(body, s) {
			t.Fatalf("GET %s missing %s: %s", url, s, body)
		}
	}
	for _, s := range notWant {
		if strings.Contains(body, s) {
			t.Fatalf("GET %s unexpectedly contained %s: %s", url, s, body)
		}
	}
}

func TestRun_MultiNodeEndToEnd(t *testing.T) {
	t.Parallel()
	overrideDir := t.TempDir()
	baseOverride := filepath.Join(overrideDir, "layout-override.yaml")
	apoloOverride := filepath.Join(overrideDir, "layout-override-apolosign.yaml")
	yamlContent := fmt.Sprintf(`host: "127.0.0.1"
port: 0
timezone: UTC
display:
  grid:
    columns: 6
    rows: 2
  allow_layout_edit: true
  layout_override_path: %q
  header:
    video:
      enabled: true
      stream_id: "front-door"
      stream_url: "http://camera.example.com/stream.m3u8"
      control_url: "http://controller.example.com/wake"
      type: "webrtc"
  widgets:
    - id: spacer-a
      type: spacer
      dimensions: [3, 2]
    - id: spacer-b
      type: spacer
      dimensions: [3, 2]
  nodes:
    apolosign:
      grid:
        columns: 3
        rows: 6
      allow_layout_edit: true
      header:
        video:
          enabled: false
      widgets:
        - id: spacer-a
          dimensions: [3, 3]
        - id: spacer-b
          dimensions: [3, 3]
`, baseOverride)

	d := startDaemon(t, yamlContent, "", nil)

	assertDisplayNodeShell(t, d.baseURL+"/display", []string{`data-grid="6x2"`, `data-header-video="true"`}, []string{`data-node=`})
	assertDisplayNodeShell(t, d.baseURL+"/display?node=apolosign", []string{`data-grid="3x6"`, `data-node="apolosign"`}, []string{`data-header-video="true"`})
	assertDisplayNodeShell(t, d.baseURL+"/display?node=unknown", []string{`data-grid="6x2"`, `data-header-video="true"`}, nil)

	var defaultScreens, apoloScreens api.ScreensResponse
	doDaemonJSONRequest(t, http.MethodGet, d.baseURL+"/api/screens", "", &defaultScreens)
	doDaemonJSONRequest(t, http.MethodGet, d.baseURL+"/api/screens?node=apolosign", "", &apoloScreens)
	if len(defaultScreens.Screens) == 0 || len(defaultScreens.Screens[0].Widgets) != 2 || !slices.Equal(defaultScreens.Screens[0].Widgets[0].Dimensions, []int{3, 2}) {
		t.Fatalf("unexpected default screens: %+v", defaultScreens)
	}
	if len(apoloScreens.Screens) == 0 || len(apoloScreens.Screens[0].Widgets) != 2 || !slices.Equal(apoloScreens.Screens[0].Widgets[0].Dimensions, []int{3, 3}) {
		t.Fatalf("unexpected apolosign screens: %+v", apoloScreens)
	}

	putBody := `{"widgets":[{"widget_id":"spacer-b","screen":0,"origin":[0,0],"dimensions":[3,3]},{"widget_id":"spacer-a","screen":0,"origin":[0,3],"dimensions":[3,3]}]}`
	var apoloPutResp api.LayoutEditorResponse
	doDaemonJSONRequest(t, http.MethodPut, d.baseURL+"/api/layout/editor?node=apolosign", putBody, &apoloPutResp)
	if !apoloPutResp.HasOverride || !slices.Equal(apoloPutResp.Grid, []int{3, 6}) {
		t.Fatalf("unexpected PUT /api/layout/editor?node=apolosign response: %+v", apoloPutResp)
	}
	if _, err := os.Stat(apoloOverride); err != nil {
		t.Fatalf("expected apolosign override file at %s: %v", apoloOverride, err)
	}
	if _, err := os.Stat(baseOverride); !os.IsNotExist(err) {
		t.Fatalf("expected default override file %s to remain absent, err=%v", baseOverride, err)
	}

	var defaultEditorResp api.LayoutEditorResponse
	doDaemonJSONRequest(t, http.MethodGet, d.baseURL+"/api/layout/editor", "", &defaultEditorResp)
	if defaultEditorResp.HasOverride || !slices.Equal(defaultEditorResp.Grid, []int{6, 2}) {
		t.Fatalf("default layout editor affected by node override: %+v", defaultEditorResp)
	}
}

func TestRun_EmberOTAEndToEnd(t *testing.T) {
	t.Parallel()
	manifestSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if _, err := w.Write([]byte(`{"version_code":9,"version_name":"1.9.0","sha256":"abc","apk_url":"https://releases.example.com/ember.apk"}`)); err != nil {
			t.Errorf("write manifest: %v", err)
		}
	}))
	t.Cleanup(manifestSrv.Close)

	yamlContent := fmt.Sprintf(`host: "127.0.0.1"
port: 0
timezone: UTC
display:
  ember_ota:
    enabled: true
    manifest_url: %q
  widgets:
    - id: spacer
      type: spacer
      dimensions: [6, 2]
`, manifestSrv.URL)
	d := startDaemon(t, yamlContent, "", nil)

	assertDisplayNodeShell(t, d.baseURL+"/display", []string{`data-ember-ota="true"`}, nil)

	var got struct {
		VersionCode int    `json:"version_code"`
		APKURL      string `json:"apk_url"`
	}
	doDaemonJSONRequest(t, http.MethodGet, d.baseURL+"/ember/latest.json", "", &got)
	if got.VersionCode != 9 || got.APKURL != "/ember/ember.apk" {
		t.Fatalf("unexpected /ember/latest.json payload: %+v", got)
	}

	if gotNil := newEmberOTAConfigProvider(events.NewInMemoryStateProvider(nil))(); gotNil != nil {
		t.Fatalf("expected nil ember OTA config for empty snapshot, got %+v", gotNil)
	}
	if gotNil := newEmberTWAConfigProvider(events.NewInMemoryStateProvider(nil))(); gotNil != nil {
		t.Fatalf("expected nil ember TWA config for empty snapshot, got %+v", gotNil)
	}
}

func startDaemonAtConfigPath(t *testing.T, tmpDir, configPath string, extraOpts ...Option) (*testDaemon, *syncBuffer) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	readyChan := make(chan struct{}, 1)
	addrChan := make(chan string, 1)
	hupChan := make(chan os.Signal, 1)
	reloadedChan := make(chan struct{}, 8)
	var stdout bytes.Buffer
	var stderr syncBuffer
	errChan := make(chan error, 1)

	opts := make([]Option, 0, 3+len(extraOpts))
	opts = append(opts,
		WithAddrChan(addrChan),
		WithHupChan(hupChan),
		WithOnReload(func() {
			select {
			case reloadedChan <- struct{}{}:
			default:
			}
		}),
	)
	opts = append(opts, extraOpts...)

	go func() {
		errChan <- RunWithReady(ctx, []string{configPath}, &stdout, &stderr, readyChan, opts...)
	}()

	var baseURL string
	select {
	case <-readyChan:
		baseURL = "http://" + <-addrChan
	case err := <-errChan:
		t.Fatalf("RunWithReady failed: %v", err)
	case <-time.After(3 * time.Second):
		t.Fatal("timeout waiting ready")
	}

	t.Cleanup(func() {
		cancel()
		select {
		case <-errChan:
		case <-time.After(3 * time.Second):
			t.Error("timeout waiting for daemon shutdown")
		}
	})

	return &testDaemon{
		baseURL:      baseURL,
		hupChan:      hupChan,
		reloadedChan: reloadedChan,
		stdout:       &stdout,
		tmpDir:       tmpDir,
		configPath:   configPath,
		cancel:       cancel,
	}, &stderr
}

func waitReload(t *testing.T, ch <-chan struct{}, timeout time.Duration) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(timeout):
		t.Fatal("timeout waiting for reload")
	}
}

func assertNoReload(t *testing.T, ch <-chan struct{}, wait time.Duration) {
	t.Helper()
	select {
	case <-ch:
		t.Fatal("unexpected reload occurred")
	case <-time.After(wait):
	}
}

func pollWidgetYAML(widgetID string) string {
	return fmt.Sprintf("host: \"127.0.0.1\"\nport: 0\ntimezone: UTC\ndisplay:\n  widgets:\n    - id: %s\n      type: spacer\n      dimensions: [6, 2]\n", widgetID)
}

func firstScreenWidgetID(t *testing.T, baseURL string) string {
	t.Helper()
	var resp api.ScreensResponse
	doDaemonJSONRequest(t, http.MethodGet, baseURL+"/api/screens", "", &resp)
	if len(resp.Screens) == 0 || len(resp.Screens[0].Widgets) == 0 {
		t.Fatalf("expected at least one widget in /api/screens, got %+v", resp)
	}
	return resp.Screens[0].Widgets[0].WidgetID
}

func TestConfigHashWatcher(t *testing.T) {
	t.Parallel()
	v1 := []byte("timezone: UTC\n")
	v2 := []byte("timezone: America/Los_Angeles\n")
	w := newConfigHashWatcher(v1)

	cfgPath := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(cfgPath, v1, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, changed := w.check(cfgPath); changed {
		t.Fatal("expected initial unchanged file not to trigger reload")
	}

	if err := os.WriteFile(cfgPath, v2, 0o644); err != nil {
		t.Fatal(err)
	}
	got, changed := w.check(cfgPath)
	if !changed || !bytes.Equal(got, v2) {
		t.Fatalf("expected change with v2 bytes, got changed=%v data=%q", changed, got)
	}
	if _, changed = w.check(cfgPath); changed {
		t.Fatal("expected repeated read of v2 not to trigger reload")
	}

	if err := os.Remove(cfgPath); err != nil {
		t.Fatal(err)
	}
	if _, changed = w.check(cfgPath); changed {
		t.Fatal("expected missing file to be ignored")
	}
	// Restoring the last seen content must not trigger a spurious reload.
	if err := os.WriteFile(cfgPath, v2, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, changed = w.check(cfgPath); changed {
		t.Fatal("expected restored identical file not to trigger reload")
	}

	w.record(v1)
	if got, changed = w.check(cfgPath); !changed || !bytes.Equal(got, v2) {
		t.Fatalf("expected change after record(v1), got changed=%v data=%q", changed, got)
	}
}

func prepareConfigPollPath(t *testing.T, tmpDir, v1YAML, v2YAML string, useSymlink bool) string {
	t.Helper()
	if !useSymlink {
		configPath := filepath.Join(tmpDir, "config.yaml")
		if err := os.WriteFile(configPath, []byte(v1YAML), 0o644); err != nil {
			t.Fatal(err)
		}
		return configPath
	}
	v1Dir := filepath.Join(tmpDir, "v1")
	v2Dir := filepath.Join(tmpDir, "v2")
	for _, dir := range []string{v1Dir, v2Dir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(v1Dir, "config.yaml"), []byte(v1YAML), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(v2Dir, "config.yaml"), []byte(v2YAML), 0o644); err != nil {
		t.Fatal(err)
	}
	linkPath := filepath.Join(tmpDir, "current")
	if err := os.Symlink(v1Dir, linkPath); err != nil {
		t.Fatal(err)
	}
	return filepath.Join(linkPath, "config.yaml")
}

func writeFileAtomic(t *testing.T, path, content string) {
	t.Helper()
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp, path); err != nil {
		t.Fatal(err)
	}
}

func mutateConfigPollPath(t *testing.T, tmpDir, configPath, v2YAML string, useSymlink bool) {
	t.Helper()
	if !useSymlink {
		writeFileAtomic(t, configPath, v2YAML)
		return
	}
	nextLink := filepath.Join(tmpDir, "current.next")
	if err := os.Symlink(filepath.Join(tmpDir, "v2"), nextLink); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(nextLink, filepath.Join(tmpDir, "current")); err != nil {
		t.Fatal(err)
	}
}

func TestRun_ConfigPollUpdatesAndNoOp(t *testing.T) {
	tests := []struct {
		name       string
		useSymlink bool
		mutate     bool
		wantWidget string
	}{
		{name: "direct_file_edit", mutate: true, wantWidget: "spacer-v2"},
		{name: "parent_symlink_swap", useSymlink: true, mutate: true, wantWidget: "spacer-v2"},
		{name: "unchanged_file_noop", mutate: false, wantWidget: "spacer-v1"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			tmpDir := t.TempDir()
			v1YAML := pollWidgetYAML("spacer-v1")
			v2YAML := pollWidgetYAML("spacer-v2")
			configPath := prepareConfigPollPath(t, tmpDir, v1YAML, v2YAML, tc.useSymlink)

			d, stderr := startDaemonAtConfigPath(t, tmpDir, configPath, WithConfigPollInterval(25*time.Millisecond))
			if got := firstScreenWidgetID(t, d.baseURL); got != "spacer-v1" {
				t.Fatalf("initial widget = %q, want spacer-v1", got)
			}

			if !tc.mutate {
				assertNoReload(t, d.reloadedChan, 120*time.Millisecond)
				if got := firstScreenWidgetID(t, d.baseURL); got != tc.wantWidget {
					t.Fatalf("widget = %q, want %q", got, tc.wantWidget)
				}
				if strings.Contains(stderr.String(), "level=ERROR") {
					t.Fatalf("unexpected error log on unchanged file: %s", stderr.String())
				}
				return
			}

			mutateConfigPollPath(t, tmpDir, configPath, v2YAML, tc.useSymlink)

			waitReload(t, d.reloadedChan, 2*time.Second)
			if got := firstScreenWidgetID(t, d.baseURL); got != tc.wantWidget {
				t.Fatalf("reloaded widget = %q, want %q", got, tc.wantWidget)
			}
			assertNoReload(t, d.reloadedChan, 100*time.Millisecond)
			if strings.Contains(stderr.String(), "level=ERROR") {
				t.Fatalf("unexpected error log during config poll reload: %s", stderr.String())
			}
		})
	}
}

func TestRun_ConfigPollInvalidYAMLLKGCAndRecovery(t *testing.T) {
	tmpDir := t.TempDir()
	configPath := filepath.Join(tmpDir, "config.yaml")
	if err := os.WriteFile(configPath, []byte(pollWidgetYAML("spacer-v1")), 0o644); err != nil {
		t.Fatal(err)
	}
	d, stderr := startDaemonAtConfigPath(t, tmpDir, configPath, WithConfigPollInterval(25*time.Millisecond))

	writeFileAtomic(t, configPath, "timezone: [invalid: -")
	waitReload(t, d.reloadedChan, 2*time.Second)
	if got := firstScreenWidgetID(t, d.baseURL); got != "spacer-v1" {
		t.Fatalf("expected LKGC spacer-v1, got %q", got)
	}
	const errLog = "failed to validate configuration on config poll; retaining LKGC"
	if n := strings.Count(stderr.String(), errLog); n != 1 {
		t.Fatalf("expected 1 validation error log, got %d: %s", n, stderr.String())
	}

	// Same invalid content must not re-trigger reloads or spam error logs.
	assertNoReload(t, d.reloadedChan, 120*time.Millisecond)
	if n := strings.Count(stderr.String(), errLog); n != 1 {
		t.Fatalf("expected validation error log to stay at 1, got %d: %s", n, stderr.String())
	}

	writeFileAtomic(t, configPath, pollWidgetYAML("spacer-v2"))
	waitReload(t, d.reloadedChan, 2*time.Second)
	if got := firstScreenWidgetID(t, d.baseURL); got != "spacer-v2" {
		t.Fatalf("expected recovered spacer-v2, got %q", got)
	}
}

func TestRun_ConfigPollTransientMissingFile(t *testing.T) {
	tmpDir := t.TempDir()
	configPath := filepath.Join(tmpDir, "config.yaml")
	if err := os.WriteFile(configPath, []byte(pollWidgetYAML("spacer-v1")), 0o644); err != nil {
		t.Fatal(err)
	}
	d, stderr := startDaemonAtConfigPath(t, tmpDir, configPath, WithConfigPollInterval(25*time.Millisecond))

	if err := os.Remove(configPath); err != nil {
		t.Fatal(err)
	}
	assertNoReload(t, d.reloadedChan, 120*time.Millisecond)
	if got := firstScreenWidgetID(t, d.baseURL); got != "spacer-v1" {
		t.Fatalf("expected LKGC spacer-v1 while missing, got %q", got)
	}
	if strings.Contains(stderr.String(), "level=ERROR") {
		t.Fatalf("expected no error spam on transient missing file, got: %s", stderr.String())
	}

	writeFileAtomic(t, configPath, pollWidgetYAML("spacer-v2"))
	waitReload(t, d.reloadedChan, 2*time.Second)
	if got := firstScreenWidgetID(t, d.baseURL); got != "spacer-v2" {
		t.Fatalf("expected restored spacer-v2, got %q", got)
	}
}

func TestRun_ConfigPollDeduplicatedAfterSIGHUP(t *testing.T) {
	tmpDir := t.TempDir()
	configPath := filepath.Join(tmpDir, "config.yaml")
	if err := os.WriteFile(configPath, []byte(pollWidgetYAML("spacer-v1")), 0o644); err != nil {
		t.Fatal(err)
	}
	d, stderr := startDaemonAtConfigPath(t, tmpDir, configPath, WithConfigPollInterval(100*time.Millisecond))

	if err := os.WriteFile(configPath, []byte(pollWidgetYAML("spacer-v2")), 0o644); err != nil {
		t.Fatal(err)
	}
	d.hupChan <- syscall.SIGHUP
	waitReload(t, d.reloadedChan, 2*time.Second)
	if got := firstScreenWidgetID(t, d.baseURL); got != "spacer-v2" {
		t.Fatalf("expected SIGHUP reload spacer-v2, got %q", got)
	}
	if !strings.Contains(stderr.String(), "configuration reloaded successfully on SIGHUP") {
		t.Fatalf("expected SIGHUP reload log, got: %s", stderr.String())
	}

	// Next poll ticks must see the synced hash and not duplicate the reload.
	assertNoReload(t, d.reloadedChan, 260*time.Millisecond)
	if strings.Contains(stderr.String(), "configuration change detected on config poll") {
		t.Fatalf("expected poll not to duplicate SIGHUP reload, got: %s", stderr.String())
	}
}

func TestRun_ConfigPollSymlinkSwapCSSOnly(t *testing.T) {
	tmpDir := t.TempDir()
	sameYAML := pollWidgetYAML("spacer-v1")
	v1Dir := filepath.Join(tmpDir, "v1")
	v2Dir := filepath.Join(tmpDir, "v2")
	for _, dir := range []string{v1Dir, v2Dir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "config.yaml"), []byte(sameYAML), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(v1Dir, "custom.css"), []byte("body { color: #111; }"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(v2Dir, "custom.css"), []byte("body { color: #222; }"), 0o644); err != nil {
		t.Fatal(err)
	}
	linkPath := filepath.Join(tmpDir, "current")
	if err := os.Symlink(v1Dir, linkPath); err != nil {
		t.Fatal(err)
	}
	configPath := filepath.Join(linkPath, "config.yaml")

	d, stderr := startDaemonAtConfigPath(t, tmpDir, configPath, WithConfigPollInterval(25*time.Millisecond))
	sseEvents := listenSseEvents(t.Context(), t, d.baseURL)
	assertDaemonHTTPResponse(t, d.baseURL, "/style.css", "body { color: #111; }")

	nextLink := filepath.Join(tmpDir, "current.next")
	if err := os.Symlink(v2Dir, nextLink); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(nextLink, linkPath); err != nil {
		t.Fatal(err)
	}

	waitReload(t, d.reloadedChan, 2*time.Second)
	waitSseEvent(t, sseEvents, events.EventStyleReload)
	assertDaemonHTTPResponse(t, d.baseURL, "/style.css", "body { color: #222; }")
	assertNoReload(t, d.reloadedChan, 120*time.Millisecond)
	if strings.Contains(stderr.String(), "configuration change detected on config poll") {
		t.Fatalf("expected asset-only reload without config reload log, got: %s", stderr.String())
	}
	if strings.Contains(stderr.String(), "level=ERROR") {
		t.Fatalf("unexpected error log during CSS-only symlink swap: %s", stderr.String())
	}
}
