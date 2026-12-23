package config_test

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/domain"
	"github.com/azylman/mirrormere/internal/testutil"
)

func mkTestPkg(t, src, prov string, c, r, refresh int, schema, respSchema map[string]any, supported ...domain.Dimension) *domain.Package {
	return &domain.Package{
		Type: t, Source: src,
		Manifest: domain.WidgetManifest{
			Name: t, Version: "1.0.0", Provider: prov, DefaultDimensions: domain.Dimension{Cols: c, Rows: r},
			Refresh: domain.ManifestRefresh{IntervalSeconds: refresh}, ConfigSchema: schema,
			ResponseSchema: respSchema, SupportedDimensions: supported,
		},
	}
}

func createStandardPackages() map[string]*domain.Package {
	cal := map[string]any{"type": "object", "required": []string{"calendars"}, "properties": map[string]any{"calendars": map[string]any{"type": "array"}}}
	tasks := map[string]any{"type": "object", "properties": map[string]any{"list_id": map[string]any{"type": "string"}, "source": map[string]any{"type": "string"}}}
	return map[string]*domain.Package{
		"calendar-feed":    mkTestPkg("calendar-feed", "builtin", "calendar-feed", 4, 2, 300, cal, nil),
		"calendar-grid":    mkTestPkg("calendar-grid", "builtin", "calendar-feed", 6, 2, 300, nil, nil, domain.Dimension{Cols: 4, Rows: 2}, domain.Dimension{Cols: 6, Rows: 2}),
		"weather-forecast": mkTestPkg("weather-forecast", "builtin", "weather-forecast", 2, 1, 600, nil, nil),
		"tasks":            mkTestPkg("tasks", "builtin", "tasks", 2, 1, 120, tasks, nil),
		"spacer":           mkTestPkg("spacer", "builtin", "spacer", 2, 1, 0, nil, nil),
		"sensor-http":      mkTestPkg("sensor-http", "custom", "http", 2, 1, 0, nil, map[string]any{"type": "object"}),
	}
}

const validBaseYAML = "timezone: America/New_York\ndisplay:\n  grid:\n    columns: 6\n    rows: 2\n  rotation:\n    interval_seconds: 30\n  widgets:\n    - id: cal-hero\n      type: calendar-feed\n      dimensions: [4, 2]\n      pinned: true\n      config: {calendars: [{name: Family}]}\n    - id: weather-1\n      type: weather-forecast\n    - id: tasks-1\n      type: tasks\n      dimensions: [2, 1]\n      config: {list_id: chores, source: gtasks, gtasks: {tasklist_id: list-1}}\n"

func buildFamilyYAML(membersBlock string) string { return buildFamilyWithHoursYAML("", membersBlock) }

func buildFamilyWithHoursYAML(hours, membersBlock string) string {
	h := ""
	if hours != "" {
		h = "        hours: " + hours + "\n"
	}
	return "timezone: America/New_York\ndisplay:\n  widgets:\n    - id: family-cal\n      type: calendar-grid\n      dimensions: [6, 2]\n      config:\n" + h + "        shared_color: \"#3D405B\"\n        calendars:\n          - {name: alpha-personal, url: \"https://example.org/alpha.ics\"}\n          - {name: school, url: \"https://example.org/school.ics\"}\n        members:\n" + membersBlock + "\n"
}

func mkMemberYAML(name, color, pattern, cals string) string {
	if name == "" && color == "" && pattern == "" && cals == "" {
		return "          - {}\n"
	}
	var sb strings.Builder
	sb.WriteString("          - name: " + name + "\n")
	for _, kv := range [][2]string{{color, `color: "` + color + `"`}, {pattern, "pattern: " + pattern}, {cals, "calendars: " + cals}} {
		if kv[0] != "" {
			sb.WriteString("            " + kv[1] + "\n")
		}
	}
	return sb.String()
}

func makeNineMembers() string {
	var sb strings.Builder
	for i := range 9 {
		sb.WriteString(mkMemberYAML(fmt.Sprintf("Member%c", 'A'+i), "#E07A5F", "solid", "[alpha-personal]"))
	}
	return sb.String()
}

func mkTaskYAML(id, dims, listID, source, extra string) string {
	y := fmt.Sprintf("    - id: %s\n      type: tasks\n      dimensions: %s\n", id, dims)
	if listID == "" && source == "" && extra == "" {
		return y
	}
	y += "      config:\n"
	if listID != "" {
		y += "        list_id: " + listID + "\n"
	}
	if source != "" {
		y += "        source: " + source + "\n"
	}
	if extra != "" {
		y += strings.TrimRight(extra, "\n") + "\n"
	}
	return y
}

func mkWYAML(id, wType, dims, extra string) string {
	return fmt.Sprintf("    - id: %s\n      type: %s\n      dimensions: %s\n%s", id, wType, dims, extra)
}

func withLKGCWidgets(y string) string {
	return "timezone: America/New_York\ndisplay:\n  widgets:\n" + y + "\n"
}

func withPkg(pkgType string, p *domain.Package) map[string]*domain.Package {
	pkgs := createStandardPackages()
	pkgs[pkgType] = p
	return pkgs
}

func mkShellCfg(tz string, hideCursor bool, remoteURL string, video *config.HeaderVideoConfig) *config.Config {
	return &config.Config{Timezone: tz, Display: config.DisplayConfig{HideCursor: hideCursor, RemoteURL: remoteURL, Header: config.HeaderConfig{Video: video}}}
}

func mkVideoCfg(enabled *bool, streamID, streamURL string) *config.HeaderVideoConfig {
	return &config.HeaderVideoConfig{Enabled: enabled, StreamID: streamID, StreamURL: streamURL}
}

func mkW(id, wType string, c, r int, pinned bool, endpoint string, refresh *int, cfg map[string]any) config.WidgetConfig {
	return config.WidgetConfig{ID: id, Type: wType, Dimensions: []int{c, r}, Pinned: pinned, Endpoint: endpoint, RefreshIntervalSeconds: refresh, Config: cfg}
}

func mkCfg(ws ...config.WidgetConfig) *config.Config {
	return &config.Config{Display: config.DisplayConfig{Widgets: ws}}
}

func verifyManagerLifecycleStep(t *testing.T, m *config.Manager) {
	t.Helper()
	checkStatus := func(want config.ConfigStatus, wantSub string) {
		t.Helper()
		st := m.Status()
		if st.ConfigStatus != want || (wantSub != "" && (st.ConfigError == nil || !strings.Contains(*st.ConfigError, wantSub))) || (want == config.ConfigStatusOK && st.ConfigError != nil) {
			t.Fatalf("checkStatus failed: want (%v, sub %q), got (%v, err %v)", want, wantSub, st.ConfigStatus, st.ConfigError)
		}
	}

	checkStatus(config.ConfigStatusOK, "")
	origSuccess := m.Status().LastSuccess

	if _, _, err := m.Reload([]byte("syntax: [error")); err == nil {
		t.Fatal("expected reload error")
	}
	checkStatus(config.ConfigStatusError, "")
	if st := m.Status(); st.LastSuccess != origSuccess {
		t.Errorf("expected LastSuccess preserved on error, got %v != %v", st.LastSuccess, origSuccess)
	}

	validYAML2 := strings.Replace(validBaseYAML, "America/New_York", "America/Chicago", 1)
	if snap2, _, err := m.Reload([]byte(validYAML2)); err != nil || snap2.Config.Timezone != "America/Chicago" {
		t.Fatalf("recovery reload failed: %v", err)
	}
	checkStatus(config.ConfigStatusOK, "")
	if m.Status().LastSuccess.Before(origSuccess) {
		t.Errorf("expected !LastSuccess.Before(origSuccess)")
	}
}

func verifyManagerPackageErrors(t *testing.T, m *config.Manager) {
	t.Helper()
	checkStatus := func(want config.ConfigStatus, wantSub string) {
		t.Helper()
		st := m.Status()
		if st.ConfigStatus != want || (wantSub != "" && (st.ConfigError == nil || !strings.Contains(*st.ConfigError, wantSub))) || (want == config.ConfigStatusOK && st.ConfigError != nil) {
			t.Fatalf("checkStatus failed: want (%v, sub %q), got (%v, err %v)", want, wantSub, st.ConfigStatus, st.ConfigError)
		}
	}

	m.SetPackageError("pkg-a", nil)
	checkStatus(config.ConfigStatusOK, "")
	m.SetPackageError("pkg-a", fmt.Errorf("manifest.yaml missing"))
	checkStatus(config.ConfigStatusError, "manifest.yaml missing")
	m.SetPackageError("pkg-b", fmt.Errorf("views/widget.html missing"))
	beforeNoOp := m.Status()
	if m.ClearPackageError("pkg-nonexistent") {
		t.Error("expected false when clearing nonexistent package error")
	}
	if afterNoOp := m.Status(); !afterNoOp.LastChecked.Equal(beforeNoOp.LastChecked) || !afterNoOp.LastSuccess.Equal(beforeNoOp.LastSuccess) {
		t.Errorf("ClearPackageError on nonexistent key mutated status timestamps: before=%+v after=%+v", beforeNoOp, afterNoOp)
	}
	if !m.ClearPackageError("pkg-a") {
		t.Error("expected true when clearing pkg-a")
	}
	checkStatus(config.ConfigStatusError, "views/widget.html missing")
	if !m.ClearPackageError("pkg-b") {
		t.Error("expected true when clearing pkg-b")
	}
	checkStatus(config.ConfigStatusOK, "")

	m.SetErrorStatus(fmt.Errorf("file read error"))
	checkStatus(config.ConfigStatusError, "file read error")
	m.SetPackageError("pkg-c", fmt.Errorf("pkg-c error"))
	m.ClearPackageError("pkg-c")
	checkStatus(config.ConfigStatusError, "file read error")
	m.SetErrorStatus(nil)
	checkStatus(config.ConfigStatusError, "file read error")

	m.SetPackageError("orphan-widget", fmt.Errorf("views/widget.html missing"))
	checkStatus(config.ConfigStatusError, "")
	if _, _, err := m.Reload([]byte(validBaseYAML)); err != nil {
		t.Fatalf("Reload failed: %v", err)
	}
	checkStatus(config.ConfigStatusOK, "")
}

func TestLKGC_ManagerLifecycleAndStatus(t *testing.T) {
	t.Parallel()
	loader := &testutil.Packages{ByType: createStandardPackages()}

	if _, err := config.NewManager([]byte(validBaseYAML), nil, nil, nil); err == nil || !strings.Contains(err.Error(), "package loader cannot be nil") {
		t.Fatalf("expected nil loader error, got %v", err)
	}
	if _, err := config.NewManager([]byte("invalid: yaml: ["), loader, nil, nil); err == nil || !strings.Contains(err.Error(), "initial configuration validation failed") {
		t.Fatalf("expected initial validation error, got %v", err)
	}
	var emptyManager config.Manager
	if emptyManager.CurrentSnapshot() != nil || emptyManager.Status().ConfigStatus != config.ConfigStatusOK {
		t.Errorf("expected zero-value manager defaults")
	}
	if _, err := config.ValidatePipeline([]byte(validBaseYAML), nil, nil); err == nil || !strings.Contains(err.Error(), "package loader cannot be nil") {
		t.Fatalf("expected nil loader error, got %v", err)
	}
	if snap, err := config.ValidatePipeline([]byte(validBaseYAML), loader, nil); err != nil || snap == nil {
		t.Fatalf("unexpected error with nil getenv: %v", err)
	}

	m, err := config.NewManager([]byte(validBaseYAML), loader, nil, nil)
	if err != nil || m.CurrentSnapshot() == nil {
		t.Fatalf("cold boot failed: %v", err)
	}

	verifyManagerLifecycleStep(t, m)
	verifyManagerPackageErrors(t, m)
}

func TestLKGC_ReloadValidationFailures(t *testing.T) {
	t.Parallel()
	loader := &testutil.Packages{ByType: createStandardPackages()}

	legacyCarouselPkg := withPkg("photo-carousel", mkTestPkg("photo-carousel", "builtin", "photo-carousel", 3, 2, 3600, map[string]any{
		"type":                 "object",
		"required":             []string{"albums"},
		"properties":           map[string]any{"albums": map[string]any{"type": "array", "minItems": 1}},
		"additionalProperties": false,
	}, nil, domain.Dimension{Cols: 3, Rows: 2}))

	tests := []struct {
		name       string
		yamlData   string
		wantErrSub string
		pkgs       map[string]*domain.Package
	}{
		{"Stage 1: syntax error", "display:\n  widgets: [", "syntax error", nil},
		{"Stage 1: root not mapping", "- item1\n- item2\n", "configuration root must be a YAML mapping", nil},
		{"Stage 1: empty configuration", "   \n\t  \n", "configuration file is empty", nil},
		{"Stage 1: prohibited string interpolation", withLKGCWidgets(mkWYAML("w1", "spacer", "[2, 1]", "      endpoint: \"${TZ}\"\n")), "arbitrary '${...}' string interpolation is prohibited", nil},
		{"Stage 1: disallowed root header key", "header:\n  elements: [clock]\n" + withLKGCWidgets(mkWYAML("w1", "spacer", "[2, 1]", "")), "configuration contains disallowed top-level key 'header'", nil},
		{"Stage 1: disallowed providers top-level key", "providers:\n  my-provider:\n    url: http://example.org\n" + withLKGCWidgets(mkWYAML("w1", "spacer", "[2, 1]", "")), "configuration contains disallowed top-level key 'providers'", nil},
		{"Stage 1: disallowed screens top-level key", "screens:\n  - widgets: [w1]\n" + withLKGCWidgets(mkWYAML("w1", "spacer", "[2, 1]", "")), "configuration contains disallowed top-level key 'screens'", nil},
		{"Stage 2: widget missing ID", withLKGCWidgets("    - type: spacer\n      dimensions: [2, 1]\n"), "missing required field 'id'", nil},
		{"Stage 2: duplicate widget ID", withLKGCWidgets(mkWYAML("dupe", "spacer", "[2, 1]", "") + mkWYAML("dupe", "spacer", "[2, 1]", "")), "duplicate widget id 'dupe'", nil},
		{"Stage 2: invalid endpoint URL", withLKGCWidgets(mkWYAML("w1", "sensor-http", "[2, 1]", "      endpoint: \"://not-a-valid-url\"\n")), "invalid endpoint URL", nil},
		{"Stage 2: unset token_env", withLKGCWidgets(mkWYAML("w1", "sensor-http", "[2, 1]", "      endpoint: http://example.org\n      token_env: UNSET_MIRRORMERE_TEST_SECRET_ENV_VAR\n")), "defined in token_env is unset or empty", nil},
		{"Stage 2: conflicting feed and feed_env", withLKGCWidgets(mkWYAML("w1", "sensor-http", "[2, 1]", "      config:\n        feed: \"http://public\"\n        feed_env: FEED_SECRET_xyz\n")), "cannot specify both 'feed' and 'feed_env'", nil},
		{"Stage 3: nonexistent package", withLKGCWidgets(mkWYAML("w1", "nonexistent-type", "[2, 1]", "")), "widget package 'nonexistent-type' error", nil},
		{"Stage 3: invalid package manifest", withLKGCWidgets(mkWYAML("w1", "bad-manifest-pkg", "[2, 1]", "")), "widget package 'bad-manifest-pkg' manifest invalid", withPkg("bad-manifest-pkg", &domain.Package{Type: "bad-manifest-pkg", Manifest: domain.WidgetManifest{Name: ""}})},
		{"Stage 3: omitted dimensions without manifest default", withLKGCWidgets("    - id: w1\n      type: no-default-pkg\n"), "widget 'w1' omits 'dimensions' and package manifest 'no-default-pkg' has no valid default_dimensions", withPkg("no-default-pkg", mkTestPkg("no-default-pkg", "builtin", "no-default-pkg", 0, 0, 60, nil, nil))},
		{"Stage 3: unsupported dimensions [3, 2]", withLKGCWidgets(mkWYAML("family-cal", "calendar-grid", "[3, 2]", "")), "dimensions [3, 2] not supported by package 'calendar-grid'", nil},
		{"Stage 4: missing required property calendars", withLKGCWidgets(mkWYAML("cal-missing", "calendar-feed", "[4, 2]", "      config: {view: month}\n") + mkWYAML("filler", "spacer", "[2, 2]", "")), "manifest config_schema validation error for widget 'cal-missing'", nil},
		{"Stage 4: photo-carousel legacy config rejected", withLKGCWidgets(mkWYAML("photo-1", "photo-carousel", "[3, 2]", "      config: {source: share_url, album_url: \"https://photos.app.goo.gl/test\"}\n") + mkWYAML("filler", "spacer", "[3, 2]", "")), "manifest config_schema validation error for widget 'photo-1'", legacyCarouselPkg},
		{"Stage 4: calendars type mismatch", withLKGCWidgets(mkWYAML("cal-mismatch", "calendar-feed", "[4, 2]", "      config: {calendars: not-an-array}\n") + mkWYAML("filler", "spacer", "[2, 2]", "")), "manifest config_schema validation error for widget 'cal-mismatch'", nil},
		{"Stage 4: nil config when schema requires properties", withLKGCWidgets(mkWYAML("cal-nil", "calendar-feed", "[4, 2]", "") + mkWYAML("filler", "spacer", "[2, 2]", "")), "manifest config_schema validation error for widget 'cal-nil'", nil},
		{"Stage 5: sensor-http missing endpoint", withLKGCWidgets(mkWYAML("http-1", "sensor-http", "[2, 1]", "")), "widget 'http-1': provider 'http' requires non-empty 'endpoint' URL", nil},
		{"Stage 5: sensor-http invalid endpoint", withLKGCWidgets(mkWYAML("http-1", "sensor-http", "[2, 1]", "      endpoint: \"ftp://not-supported\"\n")), "widget 'http-1': invalid endpoint URL", nil},
		{"Stage 5: sensor-http hostless endpoint", withLKGCWidgets(mkWYAML("http-1", "sensor-http", "[2, 1]", "      endpoint: \"http://\"\n")), "widget 'http-1': invalid endpoint URL", nil},
		{"Stage 5: tasks missing source", withLKGCWidgets(mkTaskYAML("tasks-slave", "[2, 1]", "chores", "", "")), "tasks widget 'tasks-slave' requires non-empty 'source'", nil},
		{"Stage 5: tasks invalid source", withLKGCWidgets(mkTaskYAML("tasks-1", "[2, 1]", "chores", "invalid_source_type", "")), "declares invalid source 'invalid_source_type'", nil},
		{"Stage 5: tasks local source rejected", withLKGCWidgets(mkTaskYAML("tasks-1", "[2, 1]", "chores", "local", "")), "declares invalid source 'local'", nil},
		{"Stage 5: tasks http source rejected", withLKGCWidgets(mkTaskYAML("tasks-1", "[2, 1]", "chores", "http", "")), "declares invalid source 'http'", nil},
		{"Stage 5: tasks gtasks missing tasklist_id", withLKGCWidgets(mkTaskYAML("tasks-1", "[2, 1]", "chores", "gtasks", "        gtasks: {refresh_token: dummy}\n")), "tasks widget 'tasks-1' with source 'gtasks' requires non-empty 'gtasks.tasklist_id'", nil},
		{"Stage 5: tasks todoist missing todoist block", withLKGCWidgets(mkTaskYAML("tasks-1", "[2, 1]", "chores", "todoist", "")), "tasks widget 'tasks-1' with source 'todoist' requires 'todoist' config block", nil},
		{"Stage 5: tasks todoist invalid base_url", withLKGCWidgets(mkTaskYAML("tasks-1", "[2, 1]", "chores", "todoist", "        todoist: {base_url: \"not-a-valid-url\"}\n")), "invalid todoist.base_url 'not-a-valid-url'", nil},
		{"Stage 5: family more than 8 members", buildFamilyYAML(makeNineMembers()), "at most 8 members are supported, found 9", nil},
		{"Stage 5: family duplicate member name", buildFamilyYAML(mkMemberYAML("Alpha", "#E07A5F", "solid", "[alpha-personal]") + mkMemberYAML("Alpha", "#81B29A", "stripes", "[alpha-personal]")), "duplicate member name \"Alpha\"", nil},
		{"Stage 5: family duplicate pattern", buildFamilyYAML(mkMemberYAML("Alpha", "#E07A5F", "dots", "[alpha-personal]") + mkMemberYAML("Beta", "#81B29A", "dots", "[alpha-personal]")), "member \"Alpha\" and member \"Beta\" both declare e-ink pattern \"dots\"", nil},
		{"Stage 5: family omitted colliding with explicit solid", buildFamilyYAML(mkMemberYAML("Alpha", "#E07A5F", "", "[alpha-personal]") + mkMemberYAML("Beta", "#81B29A", "solid", "[alpha-personal]")), "both declare e-ink pattern \"solid\"", nil},
		{"Stage 5: family omitted patterns colliding", buildFamilyYAML(mkMemberYAML("Alpha", "#E07A5F", "", "[alpha-personal]") + mkMemberYAML("Beta", "#81B29A", "", "[alpha-personal]")), "both declare e-ink pattern \"solid\"", nil},
		{"Stage 5: family unknown calendar reference", buildFamilyYAML(mkMemberYAML("Alpha", "#E07A5F", "solid", "[unknown-cal]")), "member \"Alpha\" claims unknown calendar \"unknown-cal\"", nil},
		{"Stage 5: family empty calendar reference", buildFamilyYAML(mkMemberYAML("Alpha", "#E07A5F", "solid", "[\"\"]")), "member \"Alpha\" declares an empty calendar reference", nil},
		{"Stage 5: family missing member name", buildFamilyYAML(mkMemberYAML("", "#E07A5F", "solid", "[alpha-personal]")), "requires non-empty 'name'", nil},
		{"Stage 5: family bad hours order", buildFamilyWithHoursYAML("[\"18:00\", \"08:00\"]", mkMemberYAML("Alpha", "#E07A5F", "solid", "[alpha-personal]")), "'hours' start \"18:00\" must be before end \"08:00\"", nil},
		{"Stage 6: layout cell deficit", withLKGCWidgets("    - id: cal-1\n      type: calendar-feed\n      dimensions: [4, 2]\n      config:\n        calendars: []\n    - id: weather-1\n      type: weather-forecast\n      dimensions: [2, 1]"), "Deficit", nil},
		{"Stage 6: layout geometric conflict", withLKGCWidgets(mkWYAML("w1", "calendar-feed", "[4, 2]", "      pinned: true\n      config: {calendars: [{name: c}]}\n") + mkWYAML("w2", "calendar-grid", "[6, 2]", "      pinned: true\n")), "layout solver error", nil},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			loaderToUse := loader
			if tc.pkgs != nil {
				loaderToUse = &testutil.Packages{ByType: tc.pkgs}
			}
			m, err := config.NewManager([]byte(tc.yamlData), loaderToUse, nil, nil)
			if err == nil {
				t.Fatalf("expected NewManager validation error for %s, got nil", tc.name)
			}
			if !strings.Contains(err.Error(), tc.wantErrSub) {
				t.Fatalf("error = %q, want substring %q", err.Error(), tc.wantErrSub)
			}
			if m != nil {
				t.Fatal("expected nil manager on cold boot failure")
			}
		})
	}
}

func TestLKGC_ReloadValidDomainConfigs(t *testing.T) {
	t.Parallel()
	loader := &testutil.Packages{ByType: createStandardPackages()}
	portraitYAML := "timezone: America/New_York\ndisplay:\n  grid:\n    columns: 3\n    rows: 6\n  widgets:\n    - id: cal-1\n      type: calendar-feed\n      config: {calendars: [{name: Family}]}\n    - id: weather-1\n      type: weather-forecast\n    - id: tasks-1\n      type: tasks\n      config: {list_id: chores, source: gtasks, gtasks: {tasklist_id: list-1}}\n"

	tests := []struct {
		name        string
		yamlData    string
		wantGrid    [2]int
		wantScreens int
	}{
		{"valid todoist source", withLKGCWidgets("    - id: my-todo\n      type: tasks\n      dimensions: [6, 2]\n      config:\n        list_id: test\n        source: todoist\n        todoist:\n          project_id: proj-123\n"), [2]int{6, 2}, 1},
		{"matching gtasks source with different show_completed", withLKGCWidgets("    - id: t1\n      type: tasks\n      dimensions: [3, 2]\n      config:\n        list_id: shared\n        source: gtasks\n        gtasks:\n          tasklist_id: list-123\n        show_completed: 5\n    - id: t2\n      type: tasks\n      dimensions: [3, 2]\n      config:\n        list_id: shared\n        source: gtasks\n        gtasks:\n          tasklist_id: list-123\n        show_completed: 1\n"), [2]int{6, 2}, 1},
		{"valid calendar-grid config", buildFamilyWithHoursYAML("[\"08:00\", \"18:00\"]", mkMemberYAML("Alpha", "#E07A5F", "solid", "[alpha-personal]")+mkMemberYAML("Beta", "#81B29A", "dots", "[school]")), [2]int{6, 2}, 1},
		{"calendar-grid with non-string hours elements skipped", buildFamilyWithHoursYAML("[7, 21]", mkMemberYAML("Alpha", "#E07A5F", "solid", "[alpha-personal]")), [2]int{6, 2}, 1},
		{"portrait 3x6 grid auto-transposes default dimensions", portraitYAML, [2]int{3, 6}, 1},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			snap, err := config.ValidatePipeline([]byte(tc.yamlData), loader, nil)
			if err != nil {
				t.Fatalf("expected valid domain config for %s, got: %v", tc.name, err)
			}
			if snap == nil || snap.Config == nil || snap.Layout == nil {
				t.Fatal("expected non-nil snapshot, config and layout")
			}
			if grid := [2]int{snap.Config.Display.Grid.Columns, snap.Config.Display.Grid.Rows}; grid != tc.wantGrid || snap.Layout.TotalScreens != tc.wantScreens {
				t.Fatalf("grid %v screens %d, want %v screens %d", grid, snap.Layout.TotalScreens, tc.wantGrid, tc.wantScreens)
			}
		})
	}
}

func assertModifiedInstanceDiffs(t *testing.T, diff *config.ConfigDiff) {
	t.Helper()
	for _, m := range diff.Modified {
		if (m.ID == "mod-transport" && (m.DomainChange || m.Change != config.ChangeModified)) ||
			(m.ID == "mod-domain" && (!m.DomainChange || m.Change != config.ChangeModified)) ||
			(m.ID == "replaced-1" && m.Change != config.ChangeReplaced) ||
			(m.ID == "resized-only" || m.ID == "pinned-only") {
			t.Errorf("unexpected modified instance diff: %+v", m)
		}
	}
}

func TestLKGC_DiffConfigs(t *testing.T) {
	t.Parallel()
	newInterval := 60
	oldCfg := mkCfg(
		mkW("unchanged-1", "spacer", 2, 1, false, "", nil, nil),
		mkW("removed-1", "spacer", 2, 1, false, "", nil, nil),
		mkW("mod-transport", "spacer", 2, 1, false, "http://old", nil, nil),
		mkW("mod-domain", "tasks", 2, 1, false, "", nil, map[string]any{"list_id": "old"}),
		mkW("replaced-1", "tasks", 2, 1, false, "", nil, nil),
		mkW("resized-only", "spacer", 2, 1, false, "", nil, nil),
		mkW("pinned-only", "spacer", 2, 1, false, "", nil, nil),
	)
	newCfg := mkCfg(
		mkW("unchanged-1", "spacer", 2, 1, false, "", nil, nil),
		mkW("added-1", "spacer", 2, 1, false, "", nil, nil),
		mkW("mod-transport", "spacer", 2, 1, false, "http://new", &newInterval, nil),
		mkW("mod-domain", "tasks", 2, 1, false, "", nil, map[string]any{"list_id": "new"}),
		mkW("replaced-1", "spacer", 2, 1, false, "", nil, nil),
		mkW("resized-only", "spacer", 4, 1, false, "", nil, nil),
		mkW("pinned-only", "spacer", 2, 1, true, "", nil, nil),
	)

	diff := config.DiffConfigs(oldCfg, newCfg)
	if len(diff.Unchanged) != 3 || len(diff.LayoutModified) != 2 || len(diff.Added) != 1 || len(diff.Removed) != 1 || len(diff.Modified) != 3 {
		t.Fatalf("unexpected diff counts: %+v", diff)
	}

	assertModifiedInstanceDiffs(t, diff)

	if config.DiffConfigs(oldCfg, oldCfg).TimezoneChanged || !config.DiffConfigs(&config.Config{Timezone: "America/Los_Angeles"}, &config.Config{Timezone: "America/New_York"}).TimezoneChanged {
		t.Error("unexpected TimezoneChanged result")
	}

	trueVal, falseVal := true, false
	for _, tc := range []struct {
		name           string
		oldCfg, newCfg *config.Config
		want           bool
	}{
		{"nil old", nil, mkShellCfg("", false, "", nil), false},
		{"nil new", mkShellCfg("", false, "", nil), nil, false},
		{"empty identical", mkShellCfg("", false, "", nil), mkShellCfg("", false, "", nil), false},
		{"widget only", mkCfg(config.WidgetConfig{ID: "w1", Type: "clock"}), mkCfg(config.WidgetConfig{ID: "w1", Type: "clock"}, config.WidgetConfig{ID: "w2", Type: "weather"}), false},
		{"tz only", mkShellCfg("America/Los_Angeles", false, "", nil), mkShellCfg("America/New_York", false, "", nil), false},
		{"video enabled added", mkShellCfg("", false, "", nil), mkShellCfg("", false, "", mkVideoCfg(&trueVal, "chromecast", "http://localhost:1984/stream")), true},
		{"video enabled flipped", mkShellCfg("", false, "", mkVideoCfg(&trueVal, "", "")), mkShellCfg("", false, "", mkVideoCfg(&falseVal, "", "")), true},
		{"video stream URL changed", mkShellCfg("", false, "", mkVideoCfg(&trueVal, "", "http://localhost:1984/old")), mkShellCfg("", false, "", mkVideoCfg(&trueVal, "", "http://localhost:1984/new")), true},
		{"hide cursor changed", mkShellCfg("", false, "", nil), mkShellCfg("", true, "", nil), true},
		{"perf changed", &config.Config{Display: config.DisplayConfig{Perf: false}}, &config.Config{Display: config.DisplayConfig{Perf: true}}, true},
		{"power changed", &config.Config{Display: config.DisplayConfig{}}, &config.Config{Display: config.DisplayConfig{Power: &config.DisplayPowerConfig{Mode: "dim"}}}, true},
		{"video policy changed", &config.Config{Display: config.DisplayConfig{}}, &config.Config{Display: config.DisplayConfig{Video: &config.DisplayVideoConfig{TemporaryStreams: &falseVal}}}, true},
		{"ember ota changed", &config.Config{Display: config.DisplayConfig{}}, &config.Config{Display: config.DisplayConfig{EmberOTA: &config.EmberOTAConfig{Enabled: &trueVal, ManifestURL: "https://example.com/latest.json"}}}, true},
		{"grid orientation changed", &config.Config{Display: config.DisplayConfig{Grid: config.GridConfig{Columns: 6, Rows: 2}}}, &config.Config{Display: config.DisplayConfig{Grid: config.GridConfig{Columns: 3, Rows: 6}}}, true},
		{"remote URL changed", mkShellCfg("", false, "", nil), mkShellCfg("", false, "http://192.168.1.50:8080", nil), true},
		{"voice waveform added", mkShellCfg("", false, "", nil), withVoice(mkShellCfg("", false, "", nil), &config.DisplayVoiceConfig{Waveform: &config.VoiceWaveformConfig{Enabled: &trueVal}}), true},
		{"voice waveform URL changed", withVoice(mkShellCfg("", false, "", nil), &config.DisplayVoiceConfig{Waveform: &config.VoiceWaveformConfig{Enabled: &trueVal, LevelsURL: "http://127.0.0.1:8765/levels"}}), withVoice(mkShellCfg("", false, "", nil), &config.DisplayVoiceConfig{Waveform: &config.VoiceWaveformConfig{Enabled: &trueVal, LevelsURL: "http://127.0.0.1:9000/levels"}}), true},
		{"voice waveform identical", withVoice(mkShellCfg("", false, "", nil), &config.DisplayVoiceConfig{Waveform: &config.VoiceWaveformConfig{Enabled: &trueVal}}), withVoice(mkShellCfg("", false, "", nil), &config.DisplayVoiceConfig{Waveform: &config.VoiceWaveformConfig{Enabled: &trueVal}}), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if d := config.DiffConfigs(tc.oldCfg, tc.newCfg); d.ShellChanged != tc.want {
				t.Errorf("got %v, want %v", d.ShellChanged, tc.want)
			}
		})
	}
}

func TestLKGC_ConcurrencyAndRace(t *testing.T) {
	t.Parallel()
	m, err := config.NewManager([]byte(validBaseYAML), &testutil.Packages{ByType: createStandardPackages()}, nil, nil)
	if err != nil {
		t.Fatalf("setup failed: %v", err)
	}

	var wg sync.WaitGroup
	stopChan := make(chan struct{})

	for range 10 {
		wg.Go(func() {
			for {
				select {
				case <-stopChan:
					return
				default:
					if m.CurrentSnapshot() == nil {
						t.Errorf("nil snapshot accessor during concurrent read")
					}
					if st := m.Status(); st.ConfigStatus != config.ConfigStatusOK && st.ConfigStatus != config.ConfigStatusError {
						t.Errorf("invalid status: %v", st.ConfigStatus)
					}
				}
			}
		})
	}

	wg.Go(func() {
		zones := []string{"America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles"}
		for i := range 20 {
			y := "invalid: yaml: ["
			if i%2 == 0 {
				y = strings.Replace(validBaseYAML, "America/New_York", zones[i%len(zones)], 1)
			}
			snap, diff, err := m.Reload([]byte(y))
			_ = snap
			_ = diff
			_ = err
		}
		close(stopChan)
	})
	wg.Wait()
}

func withVoice(c *config.Config, v *config.DisplayVoiceConfig) *config.Config {
	c.Display.Voice = v
	return c
}

func TestResolveWidgetDefaultDimensions_Portrait3x6(t *testing.T) {
	t.Parallel()
	dim := func(c, r int) domain.Dimension { return domain.Dimension{Cols: c, Rows: r} }
	sup := func(d ...domain.Dimension) []domain.Dimension { return d }
	pad := func(dims ...string) string {
		var sb strings.Builder
		for i, d := range dims {
			fmt.Fprintf(&sb, "    - id: pad-%d\n      type: pad-pkg\n      dimensions: %s\n", i+1, d)
		}
		return sb.String()
	}
	cases := []struct {
		name      string
		defDim    domain.Dimension
		supported []domain.Dimension
		wantDim   []int
		extraYAML string
	}{
		{name: "6x2 maps to 3x6", defDim: dim(6, 2), supported: sup(dim(3, 6), dim(6, 2)), wantDim: []int{3, 6}},
		{name: "4x2 maps to 3x4", defDim: dim(4, 2), supported: sup(dim(3, 4), dim(4, 2)), wantDim: []int{3, 4}, extraYAML: pad("[3, 2]")},
		{name: "3x2 maps to 3x3", defDim: dim(3, 2), supported: sup(dim(3, 3), dim(3, 2)), wantDim: []int{3, 3}, extraYAML: pad("[3, 3]")},
		{name: "2x2 maps to 3x2", defDim: dim(2, 2), supported: sup(dim(3, 2), dim(2, 2)), wantDim: []int{3, 2}, extraYAML: pad("[3, 4]")},
		{name: "2x1 maps to 3x1", defDim: dim(2, 1), supported: sup(dim(3, 1), dim(2, 1)), wantDim: []int{3, 1}, extraYAML: pad("[3, 5]")},
		{
			name:      "mapped 3x4 not supported falls back to flipped 2x4",
			defDim:    dim(4, 2),
			supported: sup(dim(4, 2), dim(2, 4)),
			wantDim:   []int{2, 4},
			extraYAML: pad("[1, 4]", "[3, 2]"),
		},
		{name: "empty supported allows mapped 3x4", defDim: dim(4, 2), supported: nil, wantDim: []int{3, 4}, extraYAML: pad("[3, 2]")},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			pkg := &domain.Package{
				Type: "test-pkg",
				Manifest: domain.WidgetManifest{
					Name:                "test-pkg",
					Version:             "1.0.0",
					Provider:            "test-provider",
					DefaultDimensions:   tc.defDim,
					SupportedDimensions: tc.supported,
				},
			}
			padPkg := &domain.Package{
				Type: "pad-pkg",
				Manifest: domain.WidgetManifest{
					Name:              "pad-pkg",
					Version:           "1.0.0",
					Provider:          "test-provider",
					DefaultDimensions: domain.Dimension{Cols: 1, Rows: 1},
				},
			}
			loader := &testutil.Packages{ByType: map[string]*domain.Package{
				"test-pkg": pkg,
				"pad-pkg":  padPkg,
			}}
			yamlData := "timezone: UTC\ndisplay:\n  grid:\n    columns: 3\n    rows: 6\n  widgets:\n    - id: test-w\n      type: test-pkg\n" + tc.extraYAML
			snap, err := config.ValidatePipeline([]byte(yamlData), loader, nil)
			if err != nil {
				t.Fatalf("unexpected ValidatePipeline error: %v", err)
			}
			w := snap.Config.Display.Widgets[0]
			if !slices.Equal(w.Dimensions, tc.wantDim) {
				t.Fatalf("got dimensions %v, want %v", w.Dimensions, tc.wantDim)
			}
		})
	}
}

func verifyLoadedOverride(t *testing.T, loaded *config.LayoutOverrideFile, err error, wantErr error, wantAnyErr bool, wantVer int) {
	t.Helper()
	if wantErr != nil {
		if !errors.Is(err, wantErr) {
			t.Fatalf("err = %v, want %v", err, wantErr)
		}
		return
	}
	if wantAnyErr {
		if err == nil {
			t.Fatal("expected error, got nil")
		}
		return
	}
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if loaded == nil || loaded.Version != wantVer || len(loaded.Widgets) != 1 || loaded.Widgets[0].ID != "w1" {
		t.Fatalf("unexpected loaded override: %+v", loaded)
	}
}

func TestLoadLayoutOverride(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name        string
		emptyPath   bool
		corruptFile bool
		seedOV      *config.LayoutOverrideFile
		wantErr     error
		wantAnyErr  bool
		wantVer     int
	}{
		{name: "missing_file", wantErr: config.ErrOverrideNotFound},
		{name: "empty_path", emptyPath: true, wantErr: config.ErrOverrideNotFound},
		{name: "corrupt_yaml", corruptFile: true, wantAnyErr: true},
		{name: "valid_roundtrip_defaults_version", seedOV: &config.LayoutOverrideFile{Version: 0, Widgets: []config.WidgetOverride{{ID: "w1", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{4, 2}}}}, wantVer: 1},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			path := filepath.Join(dir, "override.yaml")
			if tc.emptyPath {
				path = ""
			}
			if tc.corruptFile {
				if err := os.WriteFile(path, []byte("invalid: [yaml"), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			if tc.seedOV != nil {
				if err := config.SaveLayoutOverrideAtomic(path, tc.seedOV); err != nil {
					t.Fatalf("seed failed: %v", err)
				}
			}

			loaded, err := config.LoadLayoutOverride(path)
			verifyLoadedOverride(t, loaded, err, tc.wantErr, tc.wantAnyErr, tc.wantVer)
		})
	}
}

func TestSaveLayoutOverrideAtomic(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name      string
		emptyPath bool
		dirAsPath bool
		ov        *config.LayoutOverrideFile
		wantErr   bool
	}{
		{name: "empty_path", emptyPath: true, ov: &config.LayoutOverrideFile{}, wantErr: true},
		{name: "nil_override", ov: nil, wantErr: true},
		{name: "dir_as_path", dirAsPath: true, ov: &config.LayoutOverrideFile{}, wantErr: true},
		{name: "valid_save", ov: &config.LayoutOverrideFile{Version: 1, Widgets: []config.WidgetOverride{{ID: "w1", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{4, 2}}}}},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			path := filepath.Join(dir, "override.yaml")
			if tc.emptyPath {
				path = ""
			} else if tc.dirAsPath {
				path = dir
			}

			err := config.SaveLayoutOverrideAtomic(path, tc.ov)
			if (err != nil) != tc.wantErr {
				t.Fatalf("err = %v, wantErr = %v", err, tc.wantErr)
			}
		})
	}
}

func TestRemoveLayoutOverride(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name      string
		emptyPath bool
		seedFirst bool
	}{
		{name: "empty_path", emptyPath: true},
		{name: "existing_file", seedFirst: true},
		{name: "nonexistent_file"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			path := filepath.Join(dir, "override.yaml")
			if tc.emptyPath {
				path = ""
			}
			if tc.seedFirst {
				if err := config.SaveLayoutOverrideAtomic(path, &config.LayoutOverrideFile{Version: 1}); err != nil {
					t.Fatalf("seed failed: %v", err)
				}
			}
			if err := config.RemoveLayoutOverride(path); err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if path != "" {
				if _, statErr := os.Stat(path); !os.IsNotExist(statErr) {
					t.Fatalf("expected file removed, statErr = %v", statErr)
				}
			}
		})
	}
}

func applyAndVerifyOverride(t *testing.T, m *config.Manager, ov *config.LayoutOverrideFile, wantApplyErrSub string, doReset bool, wantResetErr error) bool {
	t.Helper()
	if ov == nil && wantApplyErrSub == "" {
		return true
	}
	_, _, applyErr := m.ApplyLayoutOverride(ov)
	if wantApplyErrSub == "" {
		if applyErr != nil {
			t.Fatalf("ApplyLayoutOverride failed: %v", applyErr)
		}
		return true
	}
	if applyErr == nil || !strings.Contains(applyErr.Error(), wantApplyErrSub) {
		t.Fatalf("ApplyLayoutOverride err = %v, want substring %q", applyErr, wantApplyErrSub)
	}
	if doReset {
		if _, _, resetErr := m.ResetLayoutOverride(); !errors.Is(resetErr, wantResetErr) {
			t.Fatalf("ResetLayoutOverride err = %v, want %v", resetErr, wantResetErr)
		}
	}
	return false
}

func verifySnapshotPostOverride(t *testing.T, snap *config.Snapshot, wantHasOverride, wantAutoSpacer bool, wantMinScreens int, forbidWidgetID string) {
	t.Helper()
	if snap.HasOverride != wantHasOverride {
		t.Fatalf("HasOverride = %v, want %v", snap.HasOverride, wantHasOverride)
	}
	if wantMinScreens > 0 && len(snap.Layout.Screens) < wantMinScreens {
		t.Fatalf("screens = %d, want >= %d", len(snap.Layout.Screens), wantMinScreens)
	}
	if wantAutoSpacer {
		var found bool
		for _, w := range snap.Config.Display.Widgets {
			if strings.HasPrefix(w.ID, "auto-spacer-") && w.Type == "spacer" {
				found = true
			}
		}
		if !found || snap.Packages["spacer"] == nil {
			t.Fatalf("expected auto-spacer widget and spacer package, got widgets=%+v", snap.Config.Display.Widgets)
		}
	}
	if forbidWidgetID != "" {
		for _, pw := range snap.Layout.Screens[0].Widgets {
			if pw.WidgetID == forbidWidgetID {
				t.Fatalf("expected widget %s omitted, found in screen", forbidWidgetID)
			}
		}
	}
}

type layoutOverrideTestCase struct {
	name            string
	baseYAML        string
	useConfigPath   bool
	omitPath        bool
	seedCorrupt     bool
	seedOverlap     bool
	ov              *config.LayoutOverrideFile
	doReload        bool
	doReset         bool
	wantApplyErrSub string
	wantResetErr    error
	wantHasOverride bool
	wantAutoSpacer  bool
	forbidWidgetID  string
	wantMinScreens  int
}

func runLayoutOverrideTestStep(t *testing.T, tc layoutOverrideTestCase) {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "layout-override.yaml")
	loader := &testutil.Packages{ByType: createStandardPackages()}

	yamlText := tc.baseYAML
	var opts []config.ManagerOption
	if tc.useConfigPath {
		yamlText = fmt.Sprintf("timezone: America/New_York\ndisplay:\n  layout_override_path: %q\n  widgets:\n    - id: cal-hero\n      type: calendar-feed\n      dimensions: [4, 2]\n      config: {calendars: [{name: Family}]}\n    - id: weather-1\n      type: weather-forecast\n      dimensions: [2, 1]\n    - id: tasks-1\n      type: tasks\n      dimensions: [2, 1]\n      config: {list_id: chores, source: gtasks, gtasks: {tasklist_id: list-1}}\n", path)
		opts = append(opts, config.WithUseConfigOverridePath())
	} else if !tc.omitPath {
		opts = append(opts, config.WithOverridePath(path))
	}

	if tc.seedCorrupt {
		if err := os.WriteFile(path, []byte("invalid: [yaml"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if tc.seedOverlap {
		if err := config.SaveLayoutOverrideAtomic(path, &config.LayoutOverrideFile{
			Version: 1,
			Widgets: []config.WidgetOverride{
				{ID: "cal-hero", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{4, 2}},
				{ID: "weather-1", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{2, 1}},
			},
		}); err != nil {
			t.Fatal(err)
		}
	}

	m, err := config.NewManager([]byte(yamlText), loader, nil, nil, opts...)
	if err != nil {
		t.Fatalf("NewManager failed: %v", err)
	}

	if !applyAndVerifyOverride(t, m, tc.ov, tc.wantApplyErrSub, tc.doReset, tc.wantResetErr) {
		return
	}

	if tc.doReload {
		if _, _, err := m.Reload([]byte(yamlText)); err != nil {
			t.Fatalf("Reload failed: %v", err)
		}
	}
	if tc.doReset {
		if _, _, err := m.ResetLayoutOverride(); err != nil {
			t.Fatalf("ResetLayoutOverride failed: %v", err)
		}
	}

	verifySnapshotPostOverride(t, m.CurrentSnapshot(), tc.wantHasOverride, tc.wantAutoSpacer, tc.wantMinScreens, tc.forbidWidgetID)
}

func TestLayoutOverride_ManagerLifecycle(t *testing.T) {
	t.Parallel()
	fullOV := &config.LayoutOverrideFile{
		Version: 1,
		Widgets: []config.WidgetOverride{
			{ID: "cal-hero", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{4, 2}},
			{ID: "weather-1", Screen: 0, Origin: [2]int{4, 0}, Dimensions: []int{2, 1}},
			{ID: "tasks-1", Screen: 0, Origin: [2]int{4, 1}, Dimensions: []int{2, 1}},
		},
	}
	disabledYAML := "timezone: America/New_York\ndisplay:\n  allow_layout_edit: false\n  widgets:\n    - id: cal-hero\n      type: calendar-feed\n      dimensions: [4, 2]\n      config: {calendars: [{name: Family}]}\n    - id: weather-1\n      type: weather-forecast\n      dimensions: [2, 1]\n    - id: tasks-1\n      type: tasks\n      dimensions: [2, 1]\n      config: {list_id: chores, source: gtasks, gtasks: {tasklist_id: list-1}}\n"
	gridYAML := "timezone: America/New_York\ndisplay:\n  widgets:\n    - id: family-cal\n      type: calendar-grid\n      dimensions: [6, 2]\n      config: {calendars: [{name: Alpha, url: \"https://example.org/alpha.ics\"}], members: [{name: Alpha, calendars: [Alpha]}]}\n"
	userSpacerYAML := "timezone: America/New_York\ndisplay:\n  widgets:\n    - id: cal-hero\n      type: calendar-feed\n      dimensions: [4, 2]\n      config: {calendars: [{name: Family}]}\n    - id: user-spacer\n      type: spacer\n      dimensions: [2, 2]\n"
	pinnedBaseYAML := "timezone: America/New_York\ndisplay:\n  widgets:\n    - id: cal-hero\n      type: calendar-feed\n      dimensions: [4, 2]\n      pinned: true\n      config: {calendars: [{name: Family}]}\n    - id: weather-1\n      type: weather-forecast\n      dimensions: [2, 1]\n    - id: tasks-1\n      type: tasks\n      dimensions: [2, 1]\n      config: {list_id: chores, source: gtasks, gtasks: {tasklist_id: list-1}}\n"

	tests := []layoutOverrideTestCase{
		{
			name:            "apply_and_reload_retains_override",
			baseYAML:        validBaseYAML,
			ov:              fullOV,
			doReload:        true,
			wantHasOverride: true,
		},
		{
			name:            "apply_then_reset_clears_override",
			baseYAML:        validBaseYAML,
			ov:              fullOV,
			doReset:         true,
			wantHasOverride: false,
		},
		{
			name:            "disabled_layout_edit_rejects_apply_and_reset",
			baseYAML:        disabledYAML,
			ov:              fullOV,
			doReset:         true,
			wantApplyErrSub: "disabled",
			wantResetErr:    config.ErrLayoutEditDisabled,
		},
		{
			name:            "partial_override_places_remaining_widgets",
			baseYAML:        validBaseYAML,
			ov:              &config.LayoutOverrideFile{Version: 1, Widgets: []config.WidgetOverride{{ID: "cal-hero", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{4, 2}}}},
			wantHasOverride: true,
			wantMinScreens:  1,
		},
		{
			name:            "pinned_override_spilling_unplaced_widgets_across_screens",
			baseYAML:        validBaseYAML,
			ov:              &config.LayoutOverrideFile{Version: 1, Widgets: []config.WidgetOverride{{ID: "cal-hero", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{4, 2}, Pinned: true}, {ID: "weather-1", Screen: 0, Origin: [2]int{4, 0}, Dimensions: []int{2, 2}}}},
			wantHasOverride: true,
			wantMinScreens:  2,
		},
		{
			name:            "unplaced_pinned_widget_fits_across_screens",
			baseYAML:        pinnedBaseYAML,
			ov:              &config.LayoutOverrideFile{Version: 1, Widgets: []config.WidgetOverride{{ID: "weather-1", Screen: 0, Origin: [2]int{4, 0}, Dimensions: []int{2, 1}}}},
			wantHasOverride: true,
			wantMinScreens:  1,
		},
		{
			name:            "use_config_override_path_option",
			baseYAML:        validBaseYAML,
			useConfigPath:   true,
			ov:              fullOV,
			wantHasOverride: true,
		},
		{
			name:            "error_when_no_override_path_configured",
			baseYAML:        validBaseYAML,
			omitPath:        true,
			ov:              fullOV,
			wantApplyErrSub: "path not configured",
		},
		{
			name:            "error_when_nil_override",
			baseYAML:        validBaseYAML,
			ov:              nil,
			wantApplyErrSub: "cannot be nil",
		},
		{
			name:            "error_on_invalid_dimensions",
			baseYAML:        validBaseYAML,
			ov:              &config.LayoutOverrideFile{Version: 1, Widgets: []config.WidgetOverride{{ID: "cal-hero", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{99, 99}}}},
			wantApplyErrSub: "violates",
		},
		{
			name:            "error_on_transposed_grid_dimensions",
			baseYAML:        validBaseYAML,
			ov:              &config.LayoutOverrideFile{Version: 1, Widgets: []config.WidgetOverride{{ID: "cal-hero", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{2, 6}}}},
			wantApplyErrSub: "invalid dimensions",
		},
		{
			name:            "error_on_negative_screen_index",
			baseYAML:        validBaseYAML,
			ov:              &config.LayoutOverrideFile{Version: 1, Widgets: []config.WidgetOverride{{ID: "cal-hero", Screen: -1, Origin: [2]int{0, 0}, Dimensions: []int{4, 2}}}},
			wantApplyErrSub: "out of bounds",
		},
		{
			name:            "error_on_negative_origin_coordinate",
			baseYAML:        validBaseYAML,
			ov:              &config.LayoutOverrideFile{Version: 1, Widgets: []config.WidgetOverride{{ID: "cal-hero", Screen: 0, Origin: [2]int{-1, 0}, Dimensions: []int{4, 2}}}},
			wantApplyErrSub: "exceeds",
		},
		{
			name:            "error_on_overlapping_widgets",
			baseYAML:        validBaseYAML,
			ov:              &config.LayoutOverrideFile{Version: 1, Widgets: []config.WidgetOverride{{ID: "cal-hero", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{4, 2}}, {ID: "weather-1", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{2, 1}}}},
			wantApplyErrSub: "overlap",
		},
		{
			name:            "corrupt_override_on_disk_retains_lkgc",
			baseYAML:        validBaseYAML,
			seedCorrupt:     true,
			doReload:        true,
			wantHasOverride: false,
		},
		{
			name:            "overlap_override_on_disk_retains_lkgc",
			baseYAML:        validBaseYAML,
			seedOverlap:     true,
			doReload:        true,
			wantHasOverride: false,
		},
		{
			name:            "multi_screen_generates_auto_spacers_in_snapshot",
			baseYAML:        validBaseYAML,
			ov:              &config.LayoutOverrideFile{Version: 1, Widgets: []config.WidgetOverride{{ID: "cal-hero", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{4, 2}}, {ID: "weather-1", Screen: 0, Origin: [2]int{4, 0}, Dimensions: []int{2, 1}}, {ID: "tasks-1", Screen: 1, Origin: [2]int{0, 0}, Dimensions: []int{2, 1}}}},
			wantHasOverride: true,
			wantAutoSpacer:  true,
		},
		{
			name:            "unsupported_package_manifest_dimensions_rejected",
			baseYAML:        gridYAML,
			ov:              &config.LayoutOverrideFile{Version: 1, Widgets: []config.WidgetOverride{{ID: "family-cal", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{2, 1}}}},
			wantApplyErrSub: "not supported",
		},
		{
			name:            "user_spacer_omitted_from_open_slot_placement",
			baseYAML:        userSpacerYAML,
			ov:              &config.LayoutOverrideFile{Version: 1, Widgets: []config.WidgetOverride{{ID: "cal-hero", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{4, 2}}}},
			wantHasOverride: true,
			forbidWidgetID:  "user-spacer",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			runLayoutOverrideTestStep(t, tc)
		})
	}
}

func createPortraitPackages() map[string]*domain.Package {
	pkgs := createStandardPackages()
	pkgs["calendar-grid"] = mkTestPkg("calendar-grid", "builtin", "calendar-feed", 6, 2, 300, nil, nil,
		domain.Dimension{Cols: 4, Rows: 2}, domain.Dimension{Cols: 6, Rows: 2},
		domain.Dimension{Cols: 3, Rows: 4}, domain.Dimension{Cols: 3, Rows: 6})
	pkgs["weather-forecast"] = mkTestPkg("weather-forecast", "builtin", "weather-forecast", 2, 1, 600, nil, nil,
		domain.Dimension{Cols: 2, Rows: 1}, domain.Dimension{Cols: 3, Rows: 1})
	pkgs["fixed-small"] = mkTestPkg("fixed-small", "builtin", "weather-forecast", 2, 1, 600, nil, nil,
		domain.Dimension{Cols: 2, Rows: 1})
	pkgs["flip-only"] = mkTestPkg("flip-only", "builtin", "weather-forecast", 6, 1, 600, nil, nil,
		domain.Dimension{Cols: 6, Rows: 1}, domain.Dimension{Cols: 1, Rows: 6})
	pkgs["landscape-only"] = mkTestPkg("landscape-only", "builtin", "weather-forecast", 6, 2, 600, nil, nil,
		domain.Dimension{Cols: 6, Rows: 2})
	return pkgs
}

func TestValidatePipeline_PortraitAutoAdaptation(t *testing.T) {
	t.Parallel()
	var nilSnap *config.Snapshot
	if nilSnap.ResolveNode("apolosign") != nil {
		t.Fatal("expected nil ResolveNode on nil Snapshot")
	}

	loader := &testutil.Packages{ByType: createPortraitPackages()}
	yamlData := `timezone: America/New_York
display:
  grid: {columns: 6, rows: 2}
  header:
    enabled: true
    elements: [clock, date]
  rotation:
    interval_seconds: 30
    pause_duration_seconds: 120
  widgets:
    - id: cal
      type: calendar-grid
      dimensions: [6, 2]
      config: {calendars: [{name: A, url: "https://example.org/a.ics"}], members: [{name: A, calendars: [A]}]}
    - id: wx
      type: weather-forecast
      dimensions: [2, 1]
    - id: wx2
      type: weather-forecast
      dimensions: [2, 1]
    - id: pad
      type: spacer
      dimensions: [4, 2]
  nodes:
    apolosign:
      grid: {columns: 3, rows: 6}
      hide_cursor: true
      header:
        enabled: false
      rotation:
        interval_seconds: 60
`
	snap, err := config.ValidatePipeline([]byte(yamlData), loader, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	def := snap.ResolveNode("undeclared")
	if def.Grid.Columns != 6 || def.Grid.Rows != 2 || def.Layout != snap.Layout {
		t.Fatalf("expected undeclared node fallback to default layout, got %+v", def)
	}
	apolo := snap.ResolveNode("apolosign")
	if apolo.NodeID != "apolosign" || apolo.Grid.Columns != 3 || apolo.Grid.Rows != 6 {
		t.Fatalf("unexpected apolosign grid: %+v", apolo)
	}
	if !apolo.HideCursor || apolo.Header.IsEnabled() || len(apolo.Header.Elements) != 2 {
		t.Fatalf("unexpected apolosign header/cursor: hide=%v hdr=%+v", apolo.HideCursor, apolo.Header)
	}
	if apolo.Rotation.GetIntervalSeconds() != 60 || apolo.Rotation.GetPauseDurationSeconds() != 120 {
		t.Fatalf("unexpected apolosign rotation: %+v", apolo.Rotation)
	}
	wantDims := map[string][2]int{"cal": {3, 6}, "wx": {3, 1}, "wx2": {3, 1}, "pad": {3, 4}}
	for _, w := range apolo.Widgets {
		want := wantDims[w.ID]
		if w.Dimensions[0] != want[0] || w.Dimensions[1] != want[1] {
			t.Errorf("widget %s dims = %v, want %v", w.ID, w.Dimensions, want)
		}
	}
	if snap.Config.Display.Widgets[0].Dimensions[0] != 6 {
		t.Fatalf("base widget mutated: %v", snap.Config.Display.Widgets[0].Dimensions)
	}
}

func TestValidatePipeline_PortraitFixedAndFlipped(t *testing.T) {
	t.Parallel()
	loader := &testutil.Packages{ByType: createPortraitPackages()}
	yamlData := `timezone: America/New_York
display:
  grid: {columns: 6, rows: 2}
  widgets:
    - id: flip1
      type: flip-only
      dimensions: [6, 1]
    - id: flip2
      type: flip-only
      dimensions: [6, 1]
    - id: flip3
      type: flip-only
      dimensions: [6, 1]
    - id: flip4
      type: flip-only
      dimensions: [6, 1]
    - id: flip5
      type: flip-only
      dimensions: [6, 1]
    - id: flip6
      type: flip-only
      dimensions: [6, 1]
  nodes:
    apolosign:
      grid: {columns: 3, rows: 6}
`
	snap, err := config.ValidatePipeline([]byte(yamlData), loader, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	for _, w := range snap.ResolveNode("apolosign").Widgets {
		if w.Dimensions[0] != 1 || w.Dimensions[1] != 6 {
			t.Errorf("widget %s dims = %v, want [1 6]", w.ID, w.Dimensions)
		}
	}
}

func TestValidatePipeline_ExplicitNodeWidgetSubset(t *testing.T) {
	t.Parallel()
	loader := &testutil.Packages{ByType: createPortraitPackages()}
	yamlData := `timezone: America/New_York
display:
  grid: {columns: 6, rows: 2}
  widgets:
    - id: cal
      type: calendar-grid
      dimensions: [6, 2]
      refresh_interval_seconds: 180
      config: {calendars: [{name: A, url: "https://example.org/a.ics"}], members: [{name: A, calendars: [A]}]}
    - id: wx
      type: weather-forecast
      dimensions: [2, 1]
    - id: fixed
      type: fixed-small
      dimensions: [2, 1]
    - id: tasks-1
      type: tasks
      dimensions: [2, 1]
      config: {source: gtasks, gtasks: {tasklist_id: list-1}}
    - id: pad
      type: spacer
      dimensions: [2, 2]
    - id: pad2
      type: spacer
      dimensions: [2, 1]
  nodes:
    apolosign:
      grid: {columns: 3, rows: 6}
      header:
        elements: [clock]
        weather:
          units: metric
        video:
          enabled: true
          stream_id: cam
      rotation:
        pause_duration_seconds: 45
      widgets:
        - id: cal
          dimensions: [3, 4]
          pinned: true
        - id: wx
        - id: fixed
        - id: pad
          dimensions: [1, 1]
`
	snap, err := config.ValidatePipeline([]byte(yamlData), loader, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	apolo := snap.ResolveNode("apolosign")
	if len(apolo.Widgets) != 4 {
		t.Fatalf("got %d widgets, want 4", len(apolo.Widgets))
	}
	cal := apolo.Widgets[0]
	if cal.ID != "cal" || cal.Type != "calendar-grid" || !cal.Pinned || cal.Dimensions[0] != 3 || cal.Dimensions[1] != 4 {
		t.Fatalf("unexpected cal node widget: %+v", cal)
	}
	if cal.RefreshIntervalSeconds == nil || *cal.RefreshIntervalSeconds != 180 {
		t.Fatalf("expected inherited refresh_interval_seconds=180, got %v", cal.RefreshIntervalSeconds)
	}
	wx := apolo.Widgets[1]
	if wx.ID != "wx" || wx.Dimensions[0] != 3 || wx.Dimensions[1] != 1 {
		t.Fatalf("unexpected wx node widget: %+v", wx)
	}
	fixed := apolo.Widgets[2]
	if fixed.ID != "fixed" || fixed.Dimensions[0] != 2 || fixed.Dimensions[1] != 1 {
		t.Fatalf("expected fixed widget to keep [2 1], got %v", fixed.Dimensions)
	}
	if len(apolo.Header.Elements) != 1 || apolo.Header.Weather == nil || apolo.Header.Video == nil {
		t.Fatalf("unexpected header override: %+v", apolo.Header)
	}
	if apolo.Rotation.GetPauseDurationSeconds() != 45 {
		t.Fatalf("unexpected pause duration: %d", apolo.Rotation.GetPauseDurationSeconds())
	}
}

func TestValidatePipeline_NodeValidationFailures(t *testing.T) {
	t.Parallel()
	loader := &testutil.Packages{ByType: createPortraitPackages()}
	errCases := []struct {
		name, yaml, wantErr string
	}{
		{
			name:    "inherited_landscape_only_fails_portrait_grid",
			yaml:    "timezone: America/New_York\ndisplay:\n  widgets:\n    - id: l1\n      type: landscape-only\n      dimensions: [6, 2]\n  nodes:\n    apolo:\n      grid: {columns: 3, rows: 6}\n",
			wantErr: "node 'apolo': widget 'l1': invalid dimensions [6, 2]",
		},
		{
			name:    "inherited_unsupported_portrait_dim_error",
			yaml:    "timezone: America/New_York\ndisplay:\n  widgets:\n    - id: c1\n      type: calendar-grid\n      dimensions: [4, 2]\n      config: {calendars: [{name: A, url: \"https://example.org/a.ics\"}], members: [{name: A, calendars: [A]}]}\n    - id: pad\n      type: spacer\n      dimensions: [2, 2]\n  nodes:\n    apolo:\n      grid: {columns: 3, rows: 6}\n      widgets:\n        - id: c1\n          dimensions: [2, 1]\n",
			wantErr: "not supported by package 'calendar-grid'",
		},
		{
			name:    "omitted_node_widgets_unsupported_dim",
			yaml:    "timezone: America/New_York\ndisplay:\n  widgets:\n    - id: c1\n      type: calendar-grid\n      dimensions: [6, 2]\n      config: {calendars: [{name: A, url: \"https://example.org/a.ics\"}], members: [{name: A, calendars: [A]}]}\n  nodes:\n    apolo:\n      grid: {columns: 3, rows: 6}\n",
			wantErr: "invalid dimensions [6, 2]",
		},
	}
	for _, tc := range errCases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			l := loader
			if tc.name == "omitted_node_widgets_unsupported_dim" {
				l = &testutil.Packages{ByType: createStandardPackages()}
			}
			_, err := config.ValidatePipeline([]byte(tc.yaml), l, nil)
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("err = %v, want substring %q", err, tc.wantErr)
			}
		})
	}
}

func TestDiffConfigs_NodeChangesSetShellChanged(t *testing.T) {
	t.Parallel()
	base := &config.Config{
		Timezone: "UTC",
		Display: config.DisplayConfig{
			Grid: config.GridConfig{Columns: 6, Rows: 2},
			Nodes: map[string]config.NodeDisplayConfig{
				"apolosign": {Grid: &config.GridConfig{Columns: 3, Rows: 6}},
			},
		},
	}
	same := &config.Config{
		Timezone: "UTC",
		Display: config.DisplayConfig{
			Grid: config.GridConfig{Columns: 6, Rows: 2},
			Nodes: map[string]config.NodeDisplayConfig{
				"apolosign": {Grid: &config.GridConfig{Columns: 3, Rows: 6}},
			},
		},
	}
	changed := &config.Config{
		Timezone: "UTC",
		Display: config.DisplayConfig{
			Grid: config.GridConfig{Columns: 6, Rows: 2},
			Nodes: map[string]config.NodeDisplayConfig{
				"apolosign": {Grid: &config.GridConfig{Columns: 3, Rows: 6}, HideCursor: new(true)},
			},
		},
	}
	if config.DiffConfigs(base, same).ShellChanged {
		t.Fatal("expected ShellChanged=false for identical nodes")
	}
	if !config.DiffConfigs(base, changed).ShellChanged {
		t.Fatal("expected ShellChanged=true when node config changes")
	}
}

func assertOverrideFlags(t *testing.T, snap *config.Snapshot, wantDef, wantApolo, wantKitchen bool) {
	t.Helper()
	gotDef, gotApolo, gotKitchen := snap.HasOverride, snap.ResolveNode("apolosign").HasOverride, snap.ResolveNode("kitchen").HasOverride
	if gotDef != wantDef || gotApolo != wantApolo || gotKitchen != wantKitchen {
		t.Fatalf("override flags = (def=%v apolo=%v kitchen=%v), want (%v %v %v)", gotDef, gotApolo, gotKitchen, wantDef, wantApolo, wantKitchen)
	}
}

func assertFileExists(t *testing.T, path string) {
	t.Helper()
	if _, statErr := os.Stat(path); statErr != nil {
		t.Fatalf("expected file at %s: %v", path, statErr)
	}
}

func TestLayoutOverride_PerNodeIsolation(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	basePath := filepath.Join(dir, "layout-override.yaml")
	apoloPath := filepath.Join(dir, "layout-override-apolosign.yaml")
	kitchenPath := filepath.Join(dir, "layout-override-kitchen.yaml")
	loader := &testutil.Packages{ByType: createPortraitPackages()}

	yamlData := []byte(`timezone: America/New_York
display:
  grid: {columns: 6, rows: 2}
  widgets:
    - id: cal
      type: calendar-grid
      dimensions: [6, 2]
      config: {calendars: [{name: A, url: "https://example.org/a.ics"}], members: [{name: A, calendars: [A]}]}
    - id: wx
      type: weather-forecast
      dimensions: [2, 1]
    - id: pad
      type: weather-forecast
      dimensions: [2, 1]
    - id: sp
      type: spacer
      dimensions: [4, 2]
  nodes:
    apolosign:
      grid: {columns: 3, rows: 6}
      widgets:
        - id: cal
          dimensions: [3, 4]
        - id: wx
          dimensions: [3, 1]
        - id: pad
          dimensions: [3, 1]
`)

	m, err := config.NewManager(yamlData, loader, nil, nil, config.WithOverridePath(basePath))
	if err != nil {
		t.Fatalf("NewManager failed: %v", err)
	}

	apoloOV := &config.LayoutOverrideFile{
		Version: 1,
		Widgets: []config.WidgetOverride{
			{ID: "cal", Screen: 0, Origin: [2]int{0, 1}, Dimensions: []int{3, 4}},
			{ID: "wx", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{3, 1}},
			{ID: "pad", Screen: 0, Origin: [2]int{0, 5}, Dimensions: []int{3, 1}},
		},
	}

	if _, _, badErr := m.ApplyLayoutOverrideForNode("../evil", apoloOV); badErr == nil {
		t.Fatal("expected error for invalid nodeID")
	}
	if _, _, badErr := m.ResetLayoutOverrideForNode("../evil"); badErr == nil {
		t.Fatal("expected error for invalid nodeID on reset")
	}

	snap, _, err := m.ApplyLayoutOverrideForNode("apolosign", apoloOV)
	if err != nil {
		t.Fatalf("ApplyLayoutOverrideForNode(apolosign) failed: %v", err)
	}
	assertOverrideFlags(t, snap, false, true, false)
	assertFileExists(t, apoloPath)

	kitchenOV := &config.LayoutOverrideFile{
		Version: 1,
		Widgets: []config.WidgetOverride{
			{ID: "cal", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{6, 2}},
			{ID: "wx", Screen: 1, Origin: [2]int{0, 0}, Dimensions: []int{2, 1}},
			{ID: "pad", Screen: 1, Origin: [2]int{2, 0}, Dimensions: []int{2, 1}},
		},
	}
	snap, _, err = m.ApplyLayoutOverrideForNode("kitchen", kitchenOV)
	if err != nil {
		t.Fatalf("ApplyLayoutOverrideForNode(kitchen) failed: %v", err)
	}
	assertOverrideFlags(t, snap, false, true, true)
	assertFileExists(t, kitchenPath)

	defOV := &config.LayoutOverrideFile{
		Version: 1,
		Widgets: []config.WidgetOverride{
			{ID: "cal", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{4, 2}},
			{ID: "wx", Screen: 0, Origin: [2]int{4, 0}, Dimensions: []int{2, 1}},
			{ID: "pad", Screen: 0, Origin: [2]int{4, 1}, Dimensions: []int{2, 1}},
		},
	}
	snap, _, err = m.ApplyLayoutOverride(defOV)
	if err != nil {
		t.Fatalf("ApplyLayoutOverride default failed: %v", err)
	}
	assertOverrideFlags(t, snap, true, true, true)

	restarted, err := config.NewManager(yamlData, loader, nil, nil, config.WithOverridePath(basePath))
	if err != nil {
		t.Fatalf("NewManager restart failed: %v", err)
	}
	assertOverrideFlags(t, restarted.CurrentSnapshot(), true, true, true)

	snap, _, err = restarted.ResetLayoutOverride()
	if err != nil {
		t.Fatalf("ResetLayoutOverride default failed: %v", err)
	}
	assertOverrideFlags(t, snap, false, true, true)

	snap, _, err = restarted.ResetLayoutOverrideForNode("kitchen")
	if err != nil {
		t.Fatalf("ResetLayoutOverrideForNode(kitchen) failed: %v", err)
	}
	if _, exists := snap.Nodes["kitchen"]; exists {
		t.Fatal("expected undeclared node removed from Nodes on reset")
	}

	snap, _, err = restarted.ResetLayoutOverrideForNode("apolosign")
	if err != nil {
		t.Fatalf("ResetLayoutOverrideForNode(apolosign) failed: %v", err)
	}
	if ap := snap.ResolveNode("apolosign"); ap.HasOverride || ap.Grid.Columns != 3 {
		t.Fatalf("expected declared node reverted to base 3x6 snapshot, got %+v", ap)
	}
}

func TestLayoutOverride_PerNodePermissionsAndDiskErrors(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	explicitNodePath := filepath.Join(dir, "custom-apolo.yaml")
	loader := &testutil.Packages{ByType: createPortraitPackages()}

	yamlData := []byte(fmt.Sprintf(`timezone: America/New_York
display:
  allow_layout_edit: false
  layout_override_path: %q
  widgets:
    - id: wx
      type: weather-forecast
      dimensions: [2, 1]
    - id: pad
      type: spacer
      dimensions: [4, 2]
    - id: pad2
      type: spacer
      dimensions: [2, 1]
  nodes:
    allowed:
      grid: {columns: 3, rows: 6}
      allow_layout_edit: true
      layout_override_path: %q
    locked:
      grid: {columns: 3, rows: 6}
`, filepath.Join(dir, "layout-override.yaml"), explicitNodePath))

	// Corrupt node override on disk retains base node snapshot.
	if err := os.WriteFile(explicitNodePath, []byte("bad: [yaml"), 0o644); err != nil {
		t.Fatal(err)
	}
	m, err := config.NewManager(yamlData, loader, nil, nil, config.WithUseConfigOverridePath())
	if err != nil {
		t.Fatalf("NewManager failed: %v", err)
	}
	if m.CurrentSnapshot().ResolveNode("allowed").HasOverride {
		t.Fatal("corrupt node override should retain base node snapshot")
	}

	ov := &config.LayoutOverrideFile{
		Version: 1,
		Widgets: []config.WidgetOverride{{ID: "wx", Screen: 0, Origin: [2]int{0, 0}, Dimensions: []int{3, 1}}},
	}
	if _, _, lockedErr := m.ApplyLayoutOverrideForNode("locked", ov); !errors.Is(lockedErr, config.ErrLayoutEditDisabled) {
		t.Fatalf("expected ErrLayoutEditDisabled for locked node, got %v", lockedErr)
	}
	snap, _, err := m.ApplyLayoutOverrideForNode("allowed", ov)
	if err != nil {
		t.Fatalf("expected allowed node override to succeed despite global false: %v", err)
	}
	if !snap.ResolveNode("allowed").HasOverride {
		t.Fatal("expected allowed node HasOverride=true")
	}
	assertFileExists(t, explicitNodePath)
}

func TestValidatePipeline_PerfInheritanceAndOverride(t *testing.T) {
	t.Parallel()
	loader := &testutil.Packages{ByType: createPortraitPackages()}

	yamlDefault := `timezone: America/New_York
display:
  grid: {columns: 6, rows: 2}
  widgets:
    - id: sp
      type: spacer
      dimensions: [6, 2]
  nodes:
    kiosk-on:
      grid: {columns: 3, rows: 6}
      perf: true
    kiosk-default:
      grid: {columns: 3, rows: 6}
`
	snap, err := config.ValidatePipeline([]byte(yamlDefault), loader, nil)
	if err != nil {
		t.Fatalf("unexpected error (default perf=false): %v", err)
	}
	if snap.ResolveNode("undeclared").Perf {
		t.Fatal("expected undeclared node Perf=false by default")
	}
	if snap.ResolveNode("kiosk-default").Perf {
		t.Fatal("expected kiosk-default Perf=false by default")
	}
	if !snap.ResolveNode("kiosk-on").Perf {
		t.Fatal("expected kiosk-on Perf=true override")
	}

	yamlGlobalOn := `timezone: America/New_York
display:
  perf: true
  grid: {columns: 6, rows: 2}
  widgets:
    - id: sp
      type: spacer
      dimensions: [6, 2]
  nodes:
    kiosk-off:
      grid: {columns: 3, rows: 6}
      perf: false
    kiosk-inherit:
      grid: {columns: 3, rows: 6}
`
	snap, err = config.ValidatePipeline([]byte(yamlGlobalOn), loader, nil)
	if err != nil {
		t.Fatalf("unexpected error (global perf=true): %v", err)
	}
	if !snap.ResolveNode("undeclared").Perf {
		t.Fatal("expected undeclared node to inherit global Perf=true")
	}
	if !snap.ResolveNode("kiosk-inherit").Perf {
		t.Fatal("expected kiosk-inherit to inherit global Perf=true")
	}
	if snap.ResolveNode("kiosk-off").Perf {
		t.Fatal("expected kiosk-off Perf=false override")
	}
}
