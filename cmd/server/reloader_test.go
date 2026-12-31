package main

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/domain"
	"github.com/azylman/mirrormere/internal/events"
	"github.com/azylman/mirrormere/internal/render"
	"github.com/azylman/mirrormere/internal/widget"
)

type reloaderTestEnv struct {
	customCSSPath, webDir, builtinDir, customDir string
	renderEngine                                 *render.Engine
	configManager                                *config.Manager
	eventCh                                      <-chan *events.Event
	reloader                                     *AssetReloader
}

func setupReloaderTest(t *testing.T, initialCSS bool) *reloaderTestEnv {
	t.Helper()
	tmp := t.TempDir()
	css, wDir, bDir, cDir := filepath.Join(tmp, "c.css"), filepath.Join(tmp, "web"), filepath.Join(tmp, "b"), filepath.Join(tmp, "c")
	if err := os.MkdirAll(filepath.Join(wDir, "static", "ui"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(wDir, "templates"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wDir, "static", "ui", "app.js"), []byte("console.log('v1');"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wDir, "templates", "display_react.html"), []byte("<html>v1</html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(bDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(cDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeWidgetPkg(t, bDir, "test-widget", "default", "<div>Initial View</div>", "", "")
	if initialCSS {
		if err := os.WriteFile(css, []byte("body { background: #000; }"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	loader := widget.NewLoader(bDir, cDir)
	cfgMgr, err := config.NewManager([]byte("timezone: UTC\ndisplay:\n  widgets:\n    - id: test-instance\n      type: test-widget\n      dimensions: [6, 2]\n"), loader, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	sp := events.NewInMemoryStateProvider(cfgMgr)
	hub := events.NewHub(events.HubConfig{}, sp, nil)
	t.Cleanup(func() { hub.Close() })
	ch, unsub := hub.Subscribe(context.Background())
	t.Cleanup(unsub)
	eng := render.NewEngine(loader, sp)
	return &reloaderTestEnv{
		customCSSPath: css, webDir: wDir, builtinDir: bDir, customDir: cDir, renderEngine: eng,
		configManager: cfgMgr, eventCh: ch, reloader: NewAssetReloader(css, loader, bDir, cDir, eng, cfgMgr, hub, nil, WithWebDir(wDir)),
	}
}

func writeWidgetPkg(t *testing.T, dir, name, manifest, view, assetName, assetBody string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if manifest == "default" {
		manifest = "name: " + name + "\nversion: \"1.0.0\"\nprovider: spacer\ndefault_dimensions: [6, 2]\n"
	}
	if manifest != "" {
		if err := os.MkdirAll(p, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(p, "manifest.yaml"), []byte(manifest), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if view != "" {
		if err := os.MkdirAll(filepath.Join(p, "views"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(p, "views", "widget.html"), []byte(view), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if assetName != "" {
		ap := filepath.Join(p, "assets", assetName)
		if err := os.MkdirAll(filepath.Dir(ap), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(ap, []byte(assetBody), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return p
}

func expectEvent(t *testing.T, ch <-chan *events.Event, exp string, timeout time.Duration) *events.Event {
	t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case evt, ok := <-ch:
			if !ok {
				t.Fatalf("channel closed waiting for %s", exp)
			}
			if evt.Type == exp {
				return evt
			}
		case <-deadline:
			t.Fatalf("timeout waiting for %s", exp)
		}
	}
}

func expectNoEvent(t *testing.T, ch <-chan *events.Event) {
	t.Helper()
	select {
	case evt := <-ch:
		t.Fatalf("unexpected %s", evt.Type)
	default:
	}
}

func drainEvents(ch <-chan *events.Event) {
	for {
		select {
		case <-ch:
		default:
			return
		}
	}
}

func TestAssetReloader_ReloadCSS(t *testing.T) {
	tests := []struct {
		name                              string
		initialCSS, deleteCSS, wantReload bool
		modifyCSS                         string
	}{
		{"modified", true, false, true, "body { background: #9b59b6; }"},
		{"unchanged", true, false, false, ""},
		{"created", false, false, true, "body { color: white; }"},
		{"deleted", true, true, true, ""},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			env := setupReloaderTest(t, tc.initialCSS)
			drainEvents(env.eventCh)
			if tc.deleteCSS {
				_ = os.Remove(env.customCSSPath)
			} else if tc.modifyCSS != "" {
				if err := os.WriteFile(env.customCSSPath, []byte(tc.modifyCSS), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			if got := env.reloader.ReloadCSS(); got != tc.wantReload {
				t.Fatalf("ReloadCSS() = %v, want %v", got, tc.wantReload)
			}
			if tc.wantReload {
				evt := expectEvent(t, env.eventCh, events.EventStyleReload, 2*time.Second)
				var payload events.StyleReloadEvent
				if err := json.Unmarshal(evt.Data, &payload); err != nil || payload.File != "c.css" {
					t.Fatalf("unexpected payload: %v, err=%v", payload, err)
				}
			}
			if env.reloader.ReloadCSS() {
				t.Error("expected subsequent false")
			}
			expectNoEvent(t, env.eventCh)
		})
	}
}

func writeTestWebAsset(t *testing.T, webDir, relFile, content string) {
	t.Helper()
	p := filepath.Join(webDir, filepath.FromSlash(relFile))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestAssetReloader_ReloadWeb(t *testing.T) {
	tests := []struct {
		name, relFile, content string
		emptyDir, wantReload   bool
	}{
		{"static_ui_modified", "static/ui/app.js", "console.log('v2');", false, true},
		{"template_modified", "templates/display_react.html", "<html>v2</html>", false, true},
		{"ui_src_ignored", "ui/src/main.tsx", "export default 1;", false, false},
		{"hidden_dir_ignored", ".cache/tmp.js", "x", false, false},
		{"unchanged", "", "", false, false},
		{"empty_web_dir", "", "", true, false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			env := setupReloaderTest(t, false)
			drainEvents(env.eventCh)
			if tc.emptyDir {
				r := NewAssetReloader("", nil, "", "", nil, nil, nil, nil, WithWebDir(filepath.Join(t.TempDir(), "missing")))
				if r.ReloadWeb() {
					t.Fatal("expected false for missing webDir")
				}
				return
			}
			if tc.relFile != "" {
				writeTestWebAsset(t, env.webDir, tc.relFile, tc.content)
			}
			if got := env.reloader.ReloadWeb(); got != tc.wantReload {
				t.Fatalf("ReloadWeb() = %v, want %v", got, tc.wantReload)
			}
			if tc.wantReload {
				evt := expectEvent(t, env.eventCh, events.EventSystemReload, 2*time.Second)
				var payload events.SystemReloadEvent
				if err := json.Unmarshal(evt.Data, &payload); err != nil || payload.Reason != "web_assets" {
					t.Fatalf("unexpected payload: %v, err=%v", payload, err)
				}
			}
			if env.reloader.ReloadWeb() {
				t.Error("expected subsequent false")
			}
			expectNoEvent(t, env.eventCh)
		})
	}
}

func prepareReloaderSetup(t *testing.T, env *reloaderTestEnv, setup, act string) {
	t.Helper()
	if setup == "builtin" {
		if _, err := env.renderEngine.RenderWidgetWithOverrides(context.Background(), "test-instance", "", nil); err != nil {
			t.Fatal(err)
		}
		return
	}
	if setup == "" {
		return
	}
	name, man, view, aName, aBody := "c-pkg", "default", "<div>c</div>", "", ""
	if setup == "custom_incomplete" {
		name, man, view = "bad-pkg", "", "<div>orphan</div>"
	}
	if setup == "custom_assets" {
		name, aName, aBody = "a-pkg", "icons/i.svg", "<svg>1</svg>"
	}
	writeWidgetPkg(t, env.customDir, name, man, view, aName, aBody)
	if act != "none" {
		env.reloader.ReloadWidgets()
		drainEvents(env.eventCh)
	}
}

func applyReloaderAct(t *testing.T, env *reloaderTestEnv, act string) {
	t.Helper()
	pBuiltin := filepath.Join(env.builtinDir, "test-widget")
	pCustom := filepath.Join(env.customDir, "c-pkg")
	var err error
	switch act {
	case "modify_view":
		err = os.WriteFile(filepath.Join(pBuiltin, "views", "widget.html"), []byte("<div>New View</div>"), 0o644)
	case "modify_manifest":
		err = os.WriteFile(filepath.Join(pBuiltin, "manifest.yaml"), []byte("name: test-widget\nversion: \"1.0.1\"\nprovider: spacer\ndefault_dimensions: [6, 2]\n"), 0o644)
	case "modify_asset":
		err = os.WriteFile(filepath.Join(env.customDir, "a-pkg", "assets", "icons", "i.svg"), []byte("<svg>2</svg>"), 0o644)
	case "remove_view":
		err = os.Remove(filepath.Join(pCustom, "views", "widget.html"))
	case "remove_manifest":
		err = os.Remove(filepath.Join(pCustom, "manifest.yaml"))
	case "promote":
		writeWidgetPkg(t, env.customDir, "bad-pkg", "default", "", "", "")
	case "delete_pkg":
		_ = os.RemoveAll(pCustom)
		_ = os.RemoveAll(filepath.Join(env.customDir, "bad-pkg"))
	case "combined":
		if err = os.WriteFile(env.customCSSPath, []byte("body { color: red; }"), 0o644); err == nil {
			err = os.WriteFile(filepath.Join(pBuiltin, "views", "widget.html"), []byte("<div>Combined View</div>"), 0o644)
		}
	}
	if err != nil {
		t.Fatal(err)
	}
}

type reloadWidgetsCase struct {
	name, setup, act, wantEvt string
	wantReload, isComb        bool
	wantSt                    config.ConfigStatus
}

func verifyReloadWidgetsCase(t *testing.T, env *reloaderTestEnv, tc reloadWidgetsCase) {
	t.Helper()
	if tc.isComb {
		if c, w := env.reloader.Reload(); !c || !w {
			t.Fatalf("Reload() = (%v, %v)", c, w)
		}
		expectEvent(t, env.eventCh, events.EventStyleReload, 2*time.Second)
		expectEvent(t, env.eventCh, events.EventWidgetReload, 2*time.Second)
		return
	}
	if got := env.reloader.ReloadWidgets(); got != tc.wantReload {
		t.Fatalf("ReloadWidgets() = %v, want %v", got, tc.wantReload)
	}
	if tc.wantEvt != "" {
		expectEvent(t, env.eventCh, tc.wantEvt, 2*time.Second)
	}
	if tc.wantSt != "" {
		if tc.wantEvt != events.EventSystemStatus {
			expectEvent(t, env.eventCh, events.EventSystemStatus, 2*time.Second)
		}
		if st := env.configManager.Status().ConfigStatus; st != tc.wantSt {
			t.Fatalf("status = %v, want %v", st, tc.wantSt)
		}
	}
	if env.reloader.ReloadWidgets() {
		t.Error("expected subsequent false")
	}
	expectNoEvent(t, env.eventCh)
	if tc.act == "modify_view" {
		h, err := env.renderEngine.RenderWidgetWithOverrides(context.Background(), "test-instance", "", nil)
		if err != nil {
			t.Fatal(err)
		}
		if string(h) != "<div>New View</div>" {
			t.Fatalf("rendered = %s", string(h))
		}
	}
}

func TestAssetReloader_ReloadWidgets(t *testing.T) {
	tests := []reloadWidgetsCase{
		{"view_mod", "builtin", "modify_view", events.EventWidgetReload, true, false, ""},
		{"manifest_mod", "builtin", "modify_manifest", events.EventWidgetReload, true, false, ""},
		{"assets_mod", "custom_assets", "modify_asset", events.EventWidgetReload, true, false, ""},
		{"incomplete_err", "custom_incomplete", "none", events.EventSystemStatus, true, false, config.ConfigStatusError},
		{"promo_ok", "custom_incomplete", "promote", events.EventWidgetReload, true, false, config.ConfigStatusOK},
		{"remove_optional_view", "custom", "remove_view", events.EventWidgetReload, true, false, ""},
		{"complete_to_incomplete", "custom", "remove_manifest", events.EventSystemStatus, true, false, config.ConfigStatusError},
		{"del_pkg", "custom", "delete_pkg", events.EventWidgetReload, true, false, ""},
		{"del_incomplete", "custom_incomplete", "delete_pkg", events.EventSystemStatus, true, false, config.ConfigStatusOK},
		{"combined", "builtin", "combined", events.EventWidgetReload, true, true, ""},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			env := setupReloaderTest(t, tc.isComb)
			drainEvents(env.eventCh)
			prepareReloaderSetup(t, env, tc.setup, tc.act)
			applyReloaderAct(t, env, tc.act)
			verifyReloadWidgetsCase(t, env, tc)
		})
	}
}

func TestAssetReloader_Reload(t *testing.T) {
	tests := []struct {
		name, cssRel, widgetDirRel  string // cssRel "." is the temp dir itself
		widgetDirIsFile, withLoader bool
		wantCSS, wantWidgets        bool
	}{
		{name: "nil_safety"},
		{name: "css_missing_file", cssRel: "missing.css"},
		{name: "css_directory_read_error", cssRel: "."},
		{name: "widgets_missing_dir", widgetDirRel: "missing", withLoader: true},
		{name: "widgets_dir_is_file", widgetDirRel: "file", widgetDirIsFile: true, withLoader: true},
		{name: "css_and_widgets_missing", cssRel: "missing.css", widgetDirRel: "missing", withLoader: true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			tmp := t.TempDir()
			var cssPath, dir string
			if tc.cssRel != "" {
				cssPath = filepath.Join(tmp, tc.cssRel)
			}
			if tc.widgetDirRel != "" {
				dir = filepath.Join(tmp, tc.widgetDirRel)
			}
			if tc.widgetDirIsFile {
				if err := os.WriteFile(dir, []byte("x"), 0o644); err != nil {
					t.Fatalf("write file: %v", err)
				}
			}
			var loader *widget.Loader
			if tc.withLoader {
				loader = widget.NewLoader("", dir)
			}
			r := NewAssetReloader(cssPath, loader, dir, dir, nil, nil, nil, nil)
			if c, w := r.Reload(); c != tc.wantCSS || w != tc.wantWidgets {
				t.Fatalf("Reload() = (%v, %v), want (%v, %v)", c, w, tc.wantCSS, tc.wantWidgets)
			}
		})
	}
}

func TestAssetReloader_ComputePackageHash(t *testing.T) {
	readableManifest := filepath.Join(t.TempDir(), "manifest.yaml")
	if err := os.WriteFile(readableManifest, []byte("name: test\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name           string
		pkg            *domain.Package
		wantZero       bool
		wantLogContain string
		wantLogAbsent  string
	}{
		{
			name: "missing_paths",
			pkg: &domain.Package{
				ManifestPath: "/nonexistent/manifest.yaml",
				ViewPath:     "/nonexistent/widget.html",
				AssetsDir:    "/nonexistent/assets",
			},
			wantZero:       false,
			wantLogContain: "failed to read package view template",
		},
		{
			name: "react_only_empty_view_path",
			pkg: &domain.Package{
				ManifestPath: readableManifest,
			},
			wantZero:      false,
			wantLogAbsent: "failed to read package",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var logs bytes.Buffer
			logger := slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelWarn}))
			r := NewAssetReloader("", nil, "", "", nil, nil, nil, logger)
			h := r.computePackageHash(tc.pkg)
			if (h == "") != tc.wantZero {
				t.Fatalf("computePackageHash() = %q, wantZero = %v", h, tc.wantZero)
			}
			if tc.wantLogContain != "" && !strings.Contains(logs.String(), tc.wantLogContain) {
				t.Fatalf("expected log containing %q, got: %s", tc.wantLogContain, logs.String())
			}
			if tc.wantLogAbsent != "" && strings.Contains(logs.String(), tc.wantLogAbsent) {
				t.Fatalf("unexpected log containing %q: %s", tc.wantLogAbsent, logs.String())
			}
		})
	}
}

func TestAssetReloader_DeduplicatesReadWarnings(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelWarn}))
	// Use a single path across directory -> file -> directory so recovery exercises the same warn key.
	cssPath := filepath.Join(t.TempDir(), "custom.css")
	if err := os.Mkdir(cssPath, 0o755); err != nil {
		t.Fatal(err)
	}
	r := NewAssetReloader(cssPath, nil, "", "", nil, nil, nil, logger)
	const wantWarn = "failed to read custom CSS file"
	if n := strings.Count(logs.String(), wantWarn); n != 1 {
		t.Fatalf("expected 1 warning after initial seed, got %d: %s", n, logs.String())
	}
	r.ReloadCSS()
	r.ReloadCSS()
	if n := strings.Count(logs.String(), wantWarn); n != 1 {
		t.Fatalf("expected warning to stay deduplicated at 1, got %d: %s", n, logs.String())
	}

	if err := os.Remove(cssPath); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cssPath, []byte("body {}"), 0o644); err != nil {
		t.Fatal(err)
	}
	if !r.ReloadCSS() {
		t.Fatal("expected ReloadCSS to report change after recovering to readable file")
	}

	// Re-introduce an unreadable path at the exact same key; the cleared warning state must emit again.
	if err := os.Remove(cssPath); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(cssPath, 0o755); err != nil {
		t.Fatal(err)
	}
	r.ReloadCSS()
	if n := strings.Count(logs.String(), wantWarn); n != 2 {
		t.Fatalf("expected warning count 2 after recurrence at same path, got %d: %s", n, logs.String())
	}
}

func TestAssetReloader_ReloadWidgetsUnchangedPreservesStatus(t *testing.T) {
	env := setupReloaderTest(t, false)
	before := env.configManager.Status()
	if env.reloader.ReloadWidgets() {
		t.Fatal("expected ReloadWidgets() = false for unchanged packages")
	}
	after := env.configManager.Status()
	if !after.LastChecked.Equal(before.LastChecked) || !after.LastSuccess.Equal(before.LastSuccess) {
		t.Fatalf("unchanged ReloadWidgets() mutated status timestamps: before=%+v after=%+v", before, after)
	}
}
