package config_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/testutil"
)

func TestOverrideInDir_RejectsTraversalAndInvalidTargets(t *testing.T) {
	t.Parallel()
	tmpDir := t.TempDir()
	fileAsDir := filepath.Join(tmpDir, "not-a-dir")
	if err := os.WriteFile(fileAsDir, []byte("file"), 0o644); err != nil {
		t.Fatal(err)
	}
	missingDir := filepath.Join(tmpDir, "missing-dir")

	for _, bad := range []string{"", ".", "..", "../evil.yaml", "sub/file.yaml", `sub\file.yaml`} {
		if err := config.SaveLayoutOverrideInDir(tmpDir, bad, &config.LayoutOverrideFile{Version: 1}); err == nil {
			t.Fatalf("SaveLayoutOverrideInDir(%q) expected error", bad)
		}
		if err := config.RemoveLayoutOverrideInDir(tmpDir, bad); err == nil {
			t.Fatalf("RemoveLayoutOverrideInDir(%q) expected error", bad)
		}
	}
	if err := config.SaveLayoutOverrideInDir(fileAsDir, "override.yaml", &config.LayoutOverrideFile{Version: 1}); err == nil {
		t.Fatal("expected SaveLayoutOverrideInDir error when dir is a file")
	}
	if err := config.RemoveLayoutOverrideInDir(missingDir, "override.yaml"); err != nil {
		t.Fatalf("expected nil for missing dir removal, got %v", err)
	}
	if err := config.RemoveLayoutOverrideInDir(fileAsDir, "override.yaml"); err == nil {
		t.Fatal("expected RemoveLayoutOverrideInDir error when dir is a file")
	}
	nonEmptyDir := filepath.Join(tmpDir, "busy")
	if err := os.MkdirAll(nonEmptyDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(nonEmptyDir, "child"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := config.SaveLayoutOverrideInDir(tmpDir, "busy", &config.LayoutOverrideFile{Version: 1}); err == nil {
		t.Fatal("expected SaveLayoutOverrideInDir error replacing non-empty dir")
	}
	if err := config.RemoveLayoutOverrideInDir(tmpDir, "busy"); err == nil {
		t.Fatal("expected RemoveLayoutOverrideInDir error removing non-empty dir")
	}
}

func TestManager_ResolvesExplicitAndMissingOverrideTargets(t *testing.T) {
	t.Parallel()
	tmpDir := t.TempDir()
	explicitPath := filepath.Join(tmpDir, "custom-node.yaml")
	cfgYAML := []byte("timezone: UTC\ndisplay:\n  grid: {columns: 6, rows: 2}\n  widgets:\n    - id: w1\n      type: spacer\n      dimensions: [6, 2]\n  nodes:\n    custom:\n      layout_override_path: " + explicitPath + "\n")
	loader := &testutil.Packages{ByType: createStandardPackages()}
	mNoPath, err := config.NewManager(cfgYAML, loader, func(string) string { return "" }, nil)
	if err != nil {
		t.Fatalf("NewManager(no path): %v", err)
	}
	ov := &config.LayoutOverrideFile{Version: 1, Widgets: []config.WidgetOverride{{ID: "w1", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{6, 2}}}}
	if _, _, err = mNoPath.ApplyLayoutOverrideForNode("", ov); err == nil {
		t.Fatal("expected error when override path not configured")
	}
	if _, _, err = mNoPath.ApplyLayoutOverrideForNode("undeclared", ov); err == nil {
		t.Fatal("expected error when node override path not configured")
	}
	if _, _, err = mNoPath.ResetLayoutOverrideForNode("undeclared"); err != nil {
		t.Fatalf("expected nil resetting undeclared node with no path, got %v", err)
	}

	mWithBase, err := config.NewManager(cfgYAML, loader, func(string) string { return "" }, nil, config.WithOverridePath(filepath.Join(tmpDir, "base.yaml")))
	if err != nil {
		t.Fatalf("NewManager(base path): %v", err)
	}
	if _, _, err = mWithBase.ApplyLayoutOverrideForNode("custom", ov); err != nil {
		t.Fatalf("ApplyLayoutOverrideForNode(custom): %v", err)
	}
	if _, err = os.Stat(explicitPath); err != nil {
		t.Fatalf("expected explicit override file at %s: %v", explicitPath, err)
	}
	if _, _, err = mWithBase.ResetLayoutOverrideForNode("custom"); err != nil {
		t.Fatalf("ResetLayoutOverrideForNode(custom): %v", err)
	}
	if _, err = os.Stat(explicitPath); !os.IsNotExist(err) {
		t.Fatalf("expected explicit override file removed, err=%v", err)
	}
}

func TestLoadLayoutOverride_DirectoryAndDefaultVersion(t *testing.T) {
	t.Parallel()
	tmpDir := t.TempDir()
	if _, err := config.LoadLayoutOverride(tmpDir); err == nil {
		t.Fatal("expected error reading directory as layout override")
	}
	noVerPath := filepath.Join(tmpDir, "nover.yaml")
	if err := os.WriteFile(noVerPath, []byte("widgets: []\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	ov, err := config.LoadLayoutOverride(noVerPath)
	if err != nil || ov.Version != 1 {
		t.Fatalf("got ov=%+v err=%v, want version=1", ov, err)
	}
}

func TestNodeSnapshot_CarriesVideoPolicyAcrossOverrides(t *testing.T) {
	t.Parallel()
	yamlData := withLKGCWidgets(mkWYAML("w1", "spacer", "[6, 2]", "")) +
		"  video:\n    temporary_streams: false\n" +
		"  nodes:\n" +
		"    apolosign:\n" +
		"      video:\n" +
		"        temporary_streams: true\n" +
		"    kiosk:\n" +
		"      hide_cursor: true\n"
	loader := &testutil.Packages{ByType: createStandardPackages()}
	m, err := config.NewManager([]byte(yamlData), loader, nil, nil, config.WithOverridePath(filepath.Join(t.TempDir(), "layout.yaml")))
	if err != nil {
		t.Fatalf("NewManager failed: %v", err)
	}
	snap := m.CurrentSnapshot()
	if got := snap.ResolveNode("unknown").Video; got == nil || got.AllowsTemporaryStreams() || !got.AllowsPersistentStreams() {
		t.Fatalf("unexpected unknown node video policy: %+v", got)
	}
	if got := snap.ResolveNode("kiosk").Video; got == nil || got.AllowsTemporaryStreams() || !got.AllowsPersistentStreams() {
		t.Fatalf("unexpected kiosk node video policy: %+v", got)
	}
	if got := snap.ResolveNode("apolosign").Video; got == nil || !got.AllowsTemporaryStreams() || !got.AllowsPersistentStreams() {
		t.Fatalf("unexpected apolosign node video policy: %+v", got)
	}
	ov := &config.LayoutOverrideFile{Version: 1, Widgets: []config.WidgetOverride{{ID: "w1", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{6, 2}}}}
	overSnap, _, err := m.ApplyLayoutOverrideForNode("apolosign", ov)
	if err != nil {
		t.Fatalf("ApplyLayoutOverrideForNode failed: %v", err)
	}
	if got := overSnap.ResolveNode("apolosign").Video; got == nil || !got.AllowsTemporaryStreams() || !got.AllowsPersistentStreams() {
		t.Fatalf("expected layout override to preserve apolosign video policy, got %+v", got)
	}
}
