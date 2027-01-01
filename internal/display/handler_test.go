package display_test

import (
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/display"
)

// writeTemplate writes content to a fresh display template file and returns a HandlerOption
// pointing the handler at it with no local fallback.
func writeTemplate(t *testing.T, content []byte) display.HandlerOption {
	t.Helper()
	path := filepath.Join(t.TempDir(), "display_react.html")
	if err := os.WriteFile(path, content, 0o644); err != nil {
		t.Fatalf("write template: %v", err)
	}
	return display.WithTemplatePath(path)
}

func displayString(s string) func() string { return func() string { return s } }
func displayBool(b bool) func() bool       { return func() bool { return b } }

func displayVideo(v *display.HeaderVideoTemplateData) func() *display.HeaderVideoTemplateData {
	return func() *display.HeaderVideoTemplateData { return v }
}

func displayWave(v *display.VoiceWaveformTemplateData) func() *display.VoiceWaveformTemplateData {
	return func() *display.VoiceWaveformTemplateData { return v }
}

func TestGetDisplay_RoutingAndResolution(t *testing.T) {
	t.Parallel()
	tempDir := t.TempDir()
	primPath := filepath.Join(tempDir, "display_react.html")
	localPath := filepath.Join(tempDir, "local.html")
	malformedPath := filepath.Join(tempDir, "malformed.html")
	if err := os.WriteFile(primPath, []byte("<h1>primary</h1>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(localPath, []byte("<h1>local</h1>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(malformedPath, []byte("<div>{{ bad"), 0o644); err != nil {
		t.Fatal(err)
	}
	primary := []display.HandlerOption{display.WithTemplatePath(primPath), display.WithLocalTemplatePath("")}
	missing := []display.HandlerOption{display.WithTemplatePath("/no/such/file"), display.WithLocalTemplatePath("/no/such/local")}

	tests := []struct {
		name     string
		method   string
		opts     []display.HandlerOption
		wantCode int
		wantSub  string
		wantHead bool
	}{
		{"options", http.MethodOptions, nil, http.StatusNoContent, "", false},
		{"post_not_allowed", http.MethodPost, nil, http.StatusMethodNotAllowed, `"status":"error"`, false},
		{"head_ok", http.MethodHead, primary, http.StatusOK, "", true},
		{"head_missing", http.MethodHead, missing, http.StatusNotFound, "", false},
		{"primary_path", http.MethodGet, primary, http.StatusOK, "<h1>primary</h1>", false},
		{"local_fallback", http.MethodGet, []display.HandlerOption{display.WithTemplatePath("/no/such/file"), display.WithLocalTemplatePath(localPath)}, http.StatusOK, "<h1>local</h1>", false},
		{"malformed_syntax", http.MethodGet, []display.HandlerOption{display.WithTemplatePath(malformedPath), display.WithLocalTemplatePath("")}, http.StatusOK, "<div>{{ bad", false},
		{"not_found", http.MethodGet, missing, http.StatusNotFound, "display template not found", false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			h := display.NewHandler(tc.opts...)
			rec := httptest.NewRecorder()
			h.GetDisplay(rec, httptest.NewRequest(tc.method, "/display", http.NoBody))
			if rec.Code != tc.wantCode {
				t.Fatalf("code: got %d, want %d", rec.Code, tc.wantCode)
			}
			if tc.wantHead && rec.Body.Len() != 0 {
				t.Fatalf("head body: got %d bytes, want 0", rec.Body.Len())
			}
			if tc.wantSub != "" && !strings.Contains(rec.Body.String(), tc.wantSub) {
				t.Fatalf("body: got %q, want substring %q", rec.Body.String(), tc.wantSub)
			}
			if tc.method == http.MethodOptions && rec.Header().Get("Access-Control-Allow-Origin") != "*" {
				t.Fatalf("cors header missing: %v", rec.Header())
			}
		})
	}
}

type displayGetters struct {
	tz, remote, theme, grid string
	hide, perf              bool
	video                   *display.HeaderVideoTemplateData
	wave                    *display.VoiceWaveformTemplateData
}

func TestHandler_Getters(t *testing.T) {
	t.Parallel()
	video := &display.HeaderVideoTemplateData{Enabled: true, StreamID: "cam1"}
	wave := &display.VoiceWaveformTemplateData{Enabled: true, LevelsURL: "http://127.0.0.1:8765/levels", Gain: 2.2}
	defaults := displayGetters{tz: "UTC", theme: "day", grid: "6x2"}

	tests := []struct {
		name string
		opts []display.HandlerOption
		want displayGetters
	}{
		{"no_providers", nil, defaults},
		{"empty_or_invalid_provider_values", []display.HandlerOption{
			display.WithTimezoneProvider(displayString("")), display.WithRemoteURLProvider(displayString("")), display.WithThemeProvider(displayString("")),
			display.WithGridProvider(displayString("4x4")), display.WithHideCursorProvider(displayBool(false)),
		}, defaults},
		{"provider_values", []display.HandlerOption{
			display.WithTimezoneProvider(displayString("America/Los_Angeles")), display.WithRemoteURLProvider(displayString("http://remote.example.com")),
			display.WithThemeProvider(displayString("night")), display.WithGridProvider(displayString("3x6")), display.WithHideCursorProvider(displayBool(true)),
			display.WithPerfProvider(displayBool(true)),
			display.WithHeaderVideoProvider(displayVideo(video)), display.WithVoiceWaveformProvider(displayWave(wave)),
		}, displayGetters{tz: "America/Los_Angeles", remote: "http://remote.example.com", theme: "night", grid: "3x6", hide: true, perf: true, video: video, wave: wave}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			h := display.NewHandler(tc.opts...)
			got := displayGetters{tz: h.Timezone(), remote: h.RemoteURL(), theme: h.Theme(), grid: h.Grid(), hide: h.HideCursor(), perf: h.Perf(), video: h.HeaderVideo(), wave: h.VoiceWaveform()}
			if got != tc.want {
				t.Fatalf("getters = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestGetDisplay_TemplateDataAndProviders(t *testing.T) {
	t.Parallel()
	tmpl := []byte(`<body data-tz="{{ .Timezone }}" class="{{ if .HideCursor }}cursor-hidden{{ end }}" data-remote="{{ .RemoteURL }}" data-theme="{{ .Theme }}" data-grid="{{ .Grid }}">{{ if .HeaderVideo }}<div id="video" data-id="{{ .HeaderVideo.StreamID }}" data-url="{{ .HeaderVideo.StreamURL }}" data-ctrl="{{ .HeaderVideo.ControlURL }}" data-type="{{ .HeaderVideo.Type }}"></div>{{ end }}</body>`)
	video := &display.HeaderVideoTemplateData{Enabled: true, StreamID: "cam1", StreamURL: "http://cam.example.com", ControlURL: "http://ctrl.example.com", Type: "webrtc"}

	tests := []struct {
		name, path, wantSub, wantNotSub string
		opts                            []display.HandlerOption
	}{
		{name: "default_values", path: "/display", wantSub: `<body data-tz="UTC" class="" data-remote="" data-theme="day" data-grid="6x2"></body>`},
		{name: "timezone", path: "/display", wantSub: `data-tz="America/Los_Angeles"`, opts: []display.HandlerOption{display.WithTimezoneProvider(displayString("America/Los_Angeles"))}},
		{name: "hide_cursor", path: "/display", wantSub: `class="cursor-hidden"`, opts: []display.HandlerOption{display.WithHideCursorProvider(displayBool(true))}},
		{name: "query_hide_true", path: "/display?hide_cursor=true", wantSub: `class="cursor-hidden"`, opts: []display.HandlerOption{display.WithHideCursorProvider(displayBool(false))}},
		{name: "query_hide_false", path: "/display?hide_cursor=false", wantNotSub: "cursor-hidden", opts: []display.HandlerOption{display.WithHideCursorProvider(displayBool(true))}},
		{name: "remote_url", path: "/display", wantSub: `data-remote="http://remote.example.com"`, opts: []display.HandlerOption{display.WithRemoteURLProvider(displayString("http://remote.example.com"))}},
		{
			name: "header_video", path: "/display", wantSub: `<div id="video" data-id="cam1" data-url="http://cam.example.com" data-ctrl="http://ctrl.example.com" data-type="webrtc">`,
			opts: []display.HandlerOption{display.WithHeaderVideoProvider(displayVideo(video))},
		},
		{name: "theme", path: "/display", wantSub: `data-theme="night"`, opts: []display.HandlerOption{display.WithThemeProvider(displayString("night"))}},
		{name: "grid_3x6", path: "/display", wantSub: `data-grid="3x6"`, opts: []display.HandlerOption{display.WithGridProvider(displayString("3x6"))}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			h := display.NewHandler(append([]display.HandlerOption{writeTemplate(t, tmpl)}, tc.opts...)...)
			rec := httptest.NewRecorder()
			h.GetDisplay(rec, httptest.NewRequest(http.MethodGet, tc.path, http.NoBody))
			if tc.wantSub != "" && !strings.Contains(rec.Body.String(), tc.wantSub) {
				t.Fatalf("body missing %q: %s", tc.wantSub, rec.Body.String())
			}
			if tc.wantNotSub != "" && strings.Contains(rec.Body.String(), tc.wantNotSub) {
				t.Fatalf("body contains unwanted %q: %s", tc.wantNotSub, rec.Body.String())
			}
		})
	}
}

func TestGetStatic(t *testing.T) {
	t.Parallel()
	tempDir := t.TempDir()
	localDir := t.TempDir()

	files := map[string][]byte{
		"app.js":                      []byte("console.log('primary');"),
		"ui/app.js":                   []byte("console.log('entry');"),
		"ui/app.css":                  []byte(".entry { color: blue; }"),
		"js/perf.js":                  []byte("console.log('perf');"),
		"ui/chunks/widget-abc123.js":  []byte("export const w = 1;"),
		"ui/fonts/inter-def456.woff2": []byte("wOF2"),
		"test.css":                    []byte(".a { color: red; }"),
		"test.js":                     []byte("const x = 1;"),
		"test.svg":                    []byte("<svg></svg>"),
		"test.png":                    {0x89, 'P', 'N', 'G'},
		"test.jpg":                    {0xFF, 0xD8, 0xFF},
		"test.woff2":                  []byte("wOF2"),
		"test.html":                   []byte("<html>test</html>"),
		"test.bin":                    []byte("binary data"),
		"test.custom":                 []byte("custom data"),
	}
	for relPath, data := range files {
		fullPath := filepath.Join(tempDir, relPath)
		if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(fullPath, data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(localDir, "theme.css"), []byte("body { background: #000; }"), 0o644); err != nil {
		t.Fatal(err)
	}

	h := display.NewHandler(display.WithStaticDir(tempDir), display.WithLocalStaticDir(localDir))
	hFallback := display.NewHandler(display.WithStaticDir(""), display.WithLocalStaticDir(localDir))

	tests := []struct {
		name      string
		method    string
		path      string
		useEmpty  bool
		wantCode  int
		wantMime  string
		wantCache string
		wantSub   string
		wantHead  bool
	}{
		{"options", http.MethodOptions, "app.js", false, http.StatusNoContent, "", "", "", false},
		{"post_not_allowed", http.MethodPost, "app.js", false, http.StatusMethodNotAllowed, "", "", `"status":"error"`, false},
		{"traversal_dotdot", http.MethodGet, "..", false, http.StatusBadRequest, "", "", "", false},
		{"traversal_dotdot_file", http.MethodGet, "../secret.txt", false, http.StatusBadRequest, "", "", "", false},
		{"traversal_escape", http.MethodGet, "../../etc/passwd", false, http.StatusBadRequest, "", "", "", false},
		{"traversal_abs", http.MethodGet, "/etc/passwd", false, http.StatusBadRequest, "", "", "", false},
		{"traversal_win", http.MethodGet, `\windows\system32`, false, http.StatusBadRequest, "", "", "", false},
		{"traversal_dot", http.MethodGet, ".", false, http.StatusBadRequest, "", "", "", false},
		{"traversal_dot_rel", http.MethodGet, "./something", false, http.StatusBadRequest, "", "", "", false},
		{"primary_static", http.MethodGet, "app.js", false, http.StatusOK, "", "public, max-age=0, must-revalidate", "primary", false},
		{"local_fallback", http.MethodGet, "theme.css", true, http.StatusOK, "", "public, max-age=0, must-revalidate", "background: #000", false},
		{"head_method", http.MethodHead, "app.js", false, http.StatusOK, "", "public, max-age=0, must-revalidate", "", true},
		{"missing_file", http.MethodGet, "missing.txt", false, http.StatusNotFound, "", "", `"status":"error"`, false},
		{"cache_ui_app_js", http.MethodGet, "ui/app.js", false, http.StatusOK, "text/javascript; charset=utf-8", "public, max-age=0, must-revalidate", "", false},
		{"cache_ui_app_css", http.MethodGet, "ui/app.css", false, http.StatusOK, "text/css; charset=utf-8", "public, max-age=0, must-revalidate", "", false},
		{"cache_perf_js", http.MethodGet, "js/perf.js", false, http.StatusOK, "text/javascript; charset=utf-8", "public, max-age=0, must-revalidate", "", false},
		{"cache_hashed_chunk", http.MethodGet, "ui/chunks/widget-abc123.js", false, http.StatusOK, "text/javascript; charset=utf-8", "public, max-age=31536000, immutable", "", false},
		{"cache_hashed_font", http.MethodGet, "ui/fonts/inter-def456.woff2", false, http.StatusOK, "font/woff2", "public, max-age=31536000, immutable", "", false},
		{"mime_css", http.MethodGet, "test.css", false, http.StatusOK, "text/css; charset=utf-8", "public, max-age=0, must-revalidate", "", false},
		{"mime_js", http.MethodGet, "test.js", false, http.StatusOK, "text/javascript; charset=utf-8", "public, max-age=0, must-revalidate", "", false},
		{"mime_svg", http.MethodGet, "test.svg", false, http.StatusOK, "image/svg+xml", "public, max-age=0, must-revalidate", "", false},
		{"mime_png", http.MethodGet, "test.png", false, http.StatusOK, "image/png", "public, max-age=0, must-revalidate", "", false},
		{"mime_jpg", http.MethodGet, "test.jpg", false, http.StatusOK, "image/jpeg", "public, max-age=0, must-revalidate", "", false},
		{"mime_woff2", http.MethodGet, "test.woff2", false, http.StatusOK, "font/woff2", "public, max-age=0, must-revalidate", "", false},
		{"mime_html", http.MethodGet, "test.html", false, http.StatusOK, "text/html; charset=utf-8", "public, max-age=0, must-revalidate", "", false},
		{"mime_bin", http.MethodGet, "test.bin", false, http.StatusOK, "application/octet-stream", "public, max-age=0, must-revalidate", "", false},
		{"mime_custom", http.MethodGet, "test.custom", false, http.StatusOK, "application/octet-stream", "public, max-age=0, must-revalidate", "", false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			targetH := h
			if tc.useEmpty {
				targetH = hFallback
			}
			rec := httptest.NewRecorder()
			targetH.GetStatic(rec, httptest.NewRequest(tc.method, "/static/"+tc.path, http.NoBody), tc.path)
			if rec.Code != tc.wantCode {
				t.Fatalf("code: got %d, want %d", rec.Code, tc.wantCode)
			}
			if tc.wantHead && rec.Body.Len() != 0 {
				t.Fatalf("head body: got %d bytes, want 0", rec.Body.Len())
			}
			if tc.wantMime != "" && rec.Header().Get("Content-Type") != tc.wantMime {
				t.Fatalf("mime: got %q, want %q", rec.Header().Get("Content-Type"), tc.wantMime)
			}
			if tc.wantCache != "" && rec.Header().Get("Cache-Control") != tc.wantCache {
				t.Fatalf("cache-control: got %q, want %q", rec.Header().Get("Cache-Control"), tc.wantCache)
			}
			if tc.wantSub != "" && !strings.Contains(rec.Body.String(), tc.wantSub) {
				t.Fatalf("body: got %q, want substring %q", rec.Body.String(), tc.wantSub)
			}
		})
	}
}

func TestVoiceWaveformProvider(t *testing.T) {
	t.Parallel()
	tmpl := []byte(`<body>{{ if and .VoiceWaveform .VoiceWaveform.Enabled }}<wave url="{{ .VoiceWaveform.LevelsURL }}" gain="{{ .VoiceWaveform.Gain }}"></wave>{{ end }}</body>`)
	tmplOpt := writeTemplate(t, tmpl)

	h := display.NewHandler(tmplOpt)
	if h.VoiceWaveform() != nil {
		t.Fatal("voice waveform without provider should be nil")
	}
	rec := httptest.NewRecorder()
	h.GetDisplay(rec, httptest.NewRequest(http.MethodGet, "/display", http.NoBody))
	if strings.Contains(rec.Body.String(), "<wave") {
		t.Fatalf("waveform rendered without provider: %s", rec.Body.String())
	}

	wave := &display.VoiceWaveformTemplateData{Enabled: true, LevelsURL: "http://127.0.0.1:8765/levels", Gain: 2.2}
	h = display.NewHandler(tmplOpt, display.WithVoiceWaveformProvider(func() *display.VoiceWaveformTemplateData { return wave }))
	if h.VoiceWaveform() != wave {
		t.Fatal("voice waveform getter did not return provider value")
	}
	rec = httptest.NewRecorder()
	h.GetDisplay(rec, httptest.NewRequest(http.MethodGet, "/display", http.NoBody))
	body := rec.Body.String()
	if !strings.Contains(body, `url="http://127.0.0.1:8765/levels"`) || !strings.Contains(body, `gain="2.2"`) {
		t.Fatalf("waveform data missing from template: %s", body)
	}

	disabled := &display.VoiceWaveformTemplateData{Enabled: false, LevelsURL: "http://127.0.0.1:8765/levels", Gain: 2.2}
	h = display.NewHandler(tmplOpt, display.WithVoiceWaveformProvider(func() *display.VoiceWaveformTemplateData { return disabled }))
	rec = httptest.NewRecorder()
	h.GetDisplay(rec, httptest.NewRequest(http.MethodGet, "/display", http.NoBody))
	if strings.Contains(rec.Body.String(), "<wave") {
		t.Fatalf("disabled waveform rendered: %s", rec.Body.String())
	}
}

// TestGetDisplay_RepoTemplate checks the shipped display_react.html: provider data lands on the
// body, and the perf instrumentation loads ahead of the React bundle only for ?perf=1 (#779).
// wantSubs must appear in order.
func TestGetDisplay_RepoTemplate(t *testing.T) {
	t.Parallel()
	const faviconLink = `<link rel="icon" href="data:,">`
	const perfScript = `<script defer src="static/js/perf.js"></script>`
	const bundle = `<script type="module" src="static/ui/app.js"></script>`
	providers := []display.HandlerOption{
		display.WithHideCursorProvider(displayBool(true)), display.WithRemoteURLProvider(displayString("http://remote.example/display")),
	}
	nodeProviders := []display.HandlerOption{
		display.WithGridForNodeProvider(func(nodeID string) string {
			if nodeID == "apolosign" {
				return "3x6"
			}
			return "6x2"
		}),
		display.WithHideCursorForNodeProvider(func(nodeID string) bool { return nodeID == "apolosign" }),
		display.WithHeaderVideoForNodeProvider(func(nodeID string) *display.HeaderVideoTemplateData {
			if nodeID == "apolosign" {
				return &display.HeaderVideoTemplateData{Enabled: true, StreamID: "apolo-cam", StreamURL: "http://apolo.example/stream", Type: "hls"}
			}
			return nil
		}),
	}
	tests := []struct {
		name, path           string
		opts                 []display.HandlerOption
		wantSubs, wantNoSubs []string
	}{
		{name: "shell_with_providers", path: "/display", opts: providers, wantSubs: []string{
			`<html lang="en" data-ssr-theme="day" class="light" data-glass="off" data-cursor="none">`, `<meta name="color-scheme" content="dark light">`, faviconLink, `<base href="./">`, `data-hide-cursor="true"`, `data-remote-url="http://remote.example/display"`, `<div id="root"></div>`, bundle,
		}, wantNoSubs: []string{perfScript, `data-node=`, `class="mm-touch-display"`, `<html lang="en" data-theme=`}},
		{name: "night_theme_html_class", path: "/display", opts: []display.HandlerOption{display.WithThemeProvider(displayString("night"))}, wantSubs: []string{
			`<html lang="en" data-ssr-theme="night" class="dark" data-glass="off">`, `<body data-timezone="UTC" data-grid="6x2" data-hide-cursor="false">`, bundle,
		}, wantNoSubs: []string{`<body data-timezone="UTC" data-theme=`, `data-cursor="none"`, `<html lang="en" data-theme=`}},
		{name: "node_portrait_shell", path: "/display?node=%20apolosign%20", opts: nodeProviders, wantSubs: []string{
			`data-cursor="none"`, `data-grid="3x6"`, `data-node="apolosign"`, `data-hide-cursor="true"`, `data-header-video="true"`, `data-stream-id="apolo-cam"`, bundle,
		}, wantNoSubs: []string{perfScript, `class="mm-touch-display"`}},
		{name: "node_default_shell", path: "/display?node=cockpit", opts: nodeProviders, wantSubs: []string{
			`data-grid="6x2"`, `data-node="cockpit"`, `data-hide-cursor="false"`, bundle,
		}, wantNoSubs: []string{perfScript, `data-header-video="true"`, `data-cursor="none"`, `class="mm-touch-display"`}},
		{name: "perf_zero", path: "/display?perf=0", wantSubs: []string{bundle}, wantNoSubs: []string{perfScript}},
		{name: "perf_one", path: "/display?perf=1", wantSubs: []string{perfScript, bundle}},
		{name: "perf_one_with_other_params", path: "/display?hide_cursor=true&perf=1", wantSubs: []string{perfScript, bundle}},
		{name: "perf_provider_default", path: "/display", opts: []display.HandlerOption{display.WithPerfProvider(displayBool(true))}, wantSubs: []string{perfScript, bundle}},
		{name: "perf_query_zero_overrides_provider", path: "/display?perf=0", opts: []display.HandlerOption{display.WithPerfProvider(displayBool(true))}, wantSubs: []string{bundle}, wantNoSubs: []string{perfScript}},
		{name: "perf_node_provider_enables", path: "/display?node=kiosk-a", opts: []display.HandlerOption{display.WithPerfForNodeProvider(func(id string) bool { return id == "kiosk-a" })}, wantSubs: []string{perfScript, bundle}},
		{name: "perf_node_provider_disables", path: "/display?node=kiosk-b", opts: []display.HandlerOption{display.WithPerfProvider(displayBool(true)), display.WithPerfForNodeProvider(func(id string) bool { return id == "kiosk-a" })}, wantSubs: []string{bundle}, wantNoSubs: []string{perfScript}},
		{name: "perf_query_one_overrides_node_false", path: "/display?node=kiosk-b&perf=1", opts: []display.HandlerOption{display.WithPerfForNodeProvider(func(id string) bool { return id == "kiosk-a" })}, wantSubs: []string{perfScript, bundle}},
		{
			name: "power_policy_rendered_when_non_nil",
			path: "/display?node=apolosign",
			opts: []display.HandlerOption{
				display.WithPowerForNodeProvider(func(id string) *config.DisplayPowerConfig {
					if id != "apolosign" {
						return nil
					}
					dim := 0.15
					opacity := 0.0
					return &config.DisplayPowerConfig{
						Mode:           "dim",
						DimBrightness:  &dim,
						OverlayOpacity: &opacity,
						AmbientLight:   &config.AmbientLightConfig{Enabled: true},
					}
				}),
			},
			wantSubs: []string{`data-power-policy="{&#34;mode&#34;:&#34;dim&#34;,&#34;dim_brightness&#34;:0.15,&#34;overlay_opacity&#34;:0,&#34;ambient_light&#34;:{&#34;enabled&#34;:true}}"`, bundle},
		},
		{
			name: "power_policy_omitted_when_nil",
			path: "/display?node=other",
			opts: []display.HandlerOption{
				display.WithPowerForNodeProvider(func(string) *config.DisplayPowerConfig { return nil }),
			},
			wantSubs:   []string{bundle},
			wantNoSubs: []string{`data-power-policy=`},
		},
		{
			name: "power_policy_omitted_when_marshal_fails",
			path: "/display?node=bad",
			opts: []display.HandlerOption{
				display.WithPowerForNodeProvider(func(string) *config.DisplayPowerConfig {
					nan := math.NaN()
					return &config.DisplayPowerConfig{DimBrightness: &nan}
				}),
			},
			wantSubs:   []string{bundle},
			wantNoSubs: []string{`data-power-policy=`},
		},
		{
			name:       "ember_ota_omitted_by_default",
			path:       "/display",
			wantSubs:   []string{bundle},
			wantNoSubs: []string{`data-ember-ota=`},
		},
		{
			name:       "ember_ota_omitted_when_false",
			path:       "/display",
			opts:       []display.HandlerOption{display.WithEmberOTAProvider(displayBool(false))},
			wantSubs:   []string{bundle},
			wantNoSubs: []string{`data-ember-ota=`},
		},
		{
			name:     "ember_ota_rendered_when_true",
			path:     "/display",
			opts:     []display.HandlerOption{display.WithEmberOTAProvider(displayBool(true))},
			wantSubs: []string{`data-ember-ota="true"`, bundle},
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			opts := append([]display.HandlerOption{display.WithTemplatePath("../../web/templates/display_react.html"), display.WithLocalTemplatePath("")}, tc.opts...)
			rec := httptest.NewRecorder()
			display.NewHandler(opts...).GetDisplay(rec, httptest.NewRequest(http.MethodGet, tc.path, http.NoBody))
			if rec.Code != http.StatusOK {
				t.Fatalf("code: got %d, want 200", rec.Code)
			}
			rest := rec.Body.String()
			for _, want := range tc.wantSubs {
				i := strings.Index(rest, want)
				if i < 0 {
					t.Fatalf("body missing %q after the previous match: %s", want, rec.Body.String())
				}
				rest = rest[i+len(want):]
			}
			for _, unwanted := range tc.wantNoSubs {
				if strings.Contains(rec.Body.String(), unwanted) {
					t.Fatalf("body contains %q", unwanted)
				}
			}
		})
	}
}

func TestGetDisplay_NodeAwareProvidersAndFallback(t *testing.T) {
	t.Parallel()
	tmpl := []byte(`<body data-node="{{ .NodeID }}" data-grid="{{ .Grid }}" data-hide="{{ .HideCursor }}" data-perf="{{ .Perf }}">{{ if .HeaderVideo }}<video id="{{ .HeaderVideo.StreamID }}"></video>{{ end }}</body>`)
	baseVideo := &display.HeaderVideoTemplateData{Enabled: true, StreamID: "base-cam"}
	nodeVideo := &display.HeaderVideoTemplateData{Enabled: true, StreamID: "node-cam"}

	tests := []struct {
		name       string
		path       string
		opts       []display.HandlerOption
		wantSub    string
		wantNotSub string
	}{
		{
			name: "fallback_to_zero_arg_providers",
			path: "/display?node=apolosign",
			opts: []display.HandlerOption{
				display.WithGridProvider(displayString("3x6")),
				display.WithHideCursorProvider(displayBool(true)),
				display.WithPerfProvider(displayBool(true)),
				display.WithHeaderVideoProvider(displayVideo(baseVideo)),
			},
			wantSub: `data-node="apolosign" data-grid="3x6" data-hide="true" data-perf="true"><video id="base-cam"></video>`,
		},
		{
			name: "node_providers_override_zero_arg",
			path: "/display?node=apolosign",
			opts: []display.HandlerOption{
				display.WithGridProvider(displayString("6x2")),
				display.WithHideCursorProvider(displayBool(false)),
				display.WithPerfProvider(displayBool(false)),
				display.WithHeaderVideoProvider(displayVideo(baseVideo)),
				display.WithGridForNodeProvider(func(nodeID string) string {
					if nodeID == "apolosign" {
						return "3x6"
					}
					return "6x2"
				}),
				display.WithHideCursorForNodeProvider(func(nodeID string) bool { return nodeID == "apolosign" }),
				display.WithPerfForNodeProvider(func(nodeID string) bool { return nodeID == "apolosign" }),
				display.WithHeaderVideoForNodeProvider(func(nodeID string) *display.HeaderVideoTemplateData {
					if nodeID == "apolosign" {
						return nodeVideo
					}
					return nil
				}),
			},
			wantSub: `data-node="apolosign" data-grid="3x6" data-hide="true" data-perf="true"><video id="node-cam"></video>`,
		},
		{
			name: "node_grid_invalid_defaults_to_6x2",
			path: "/display?node=bad",
			opts: []display.HandlerOption{
				display.WithGridProvider(displayString("3x6")),
				display.WithGridForNodeProvider(func(string) string { return "4x4" }),
			},
			wantSub: `data-grid="6x2"`,
		},
		{
			name: "query_hide_cursor_overrides_node_provider",
			path: "/display?node=apolosign&hide_cursor=false",
			opts: []display.HandlerOption{
				display.WithHideCursorForNodeProvider(func(string) bool { return true }),
			},
			wantSub: `data-hide="false"`,
		},
		{
			name: "query_perf_overrides_node_provider",
			path: "/display?node=apolosign&perf=0",
			opts: []display.HandlerOption{
				display.WithPerfForNodeProvider(func(string) bool { return true }),
			},
			wantSub: `data-perf="false"`,
		},
		{
			name: "empty_node_falls_back_to_perf_for_node_provider",
			path: "/display?node=%20%20",
			opts: []display.HandlerOption{
				display.WithPerfForNodeProvider(func(nodeID string) bool { return nodeID == "" }),
			},
			wantSub: `data-node=""`,
		},
		{
			name: "empty_node_omits_node_id",
			path: "/display?node=%20%20",
			opts: []display.HandlerOption{
				display.WithGridForNodeProvider(func(nodeID string) string {
					if nodeID == "" {
						return "6x2"
					}
					return "3x6"
				}),
			},
			wantSub:    `data-node="" data-grid="6x2"`,
			wantNotSub: `data-grid="3x6"`,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			h := display.NewHandler(append([]display.HandlerOption{writeTemplate(t, tmpl)}, tc.opts...)...)
			rec := httptest.NewRecorder()
			h.GetDisplay(rec, httptest.NewRequest(http.MethodGet, tc.path, http.NoBody))
			if rec.Code != http.StatusOK {
				t.Fatalf("code: got %d, want 200", rec.Code)
			}
			body := rec.Body.String()
			if tc.wantSub != "" && !strings.Contains(body, tc.wantSub) {
				t.Fatalf("body missing %q: %s", tc.wantSub, body)
			}
			if tc.wantNotSub != "" && strings.Contains(body, tc.wantNotSub) {
				t.Fatalf("body contains unwanted %q: %s", tc.wantNotSub, body)
			}
		})
	}
}
