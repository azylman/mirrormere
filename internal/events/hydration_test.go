package events

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/domain"
	"github.com/azylman/mirrormere/internal/layout"
)

func assertProviderDefaultsAndSnapshot(t *testing.T, provider *InMemoryStateProvider) {
	t.Helper()
	if provider.CurrentSnapshot() != nil || provider.CurrentStatus().ConfigStatus != config.ConfigStatusOK ||
		provider.GetVideoState().Mode != "widgets" || provider.GetAudioState().Volume != 75 || provider.GetAudioState().Muted ||
		provider.GetVoiceState().State != "idle" || provider.GetTheme() != "day" || provider.GetProvidersStatus() != nil ||
		provider.GetScreenRotateData() != nil || provider.BootID() == "" {
		t.Fatal("unexpected default values in provider")
	}
	if _, ok := provider.GetHeaderWeather(); ok {
		t.Fatal("expected ok=false for unset weather")
	}
	if _, _, _, ok := provider.GetWidgetState("w"); ok {
		t.Fatal("expected ok=false for unset widget state")
	}
	if _, ok := provider.GetWidgetTimestamp("w"); ok {
		t.Fatal("expected ok=false for unset widget timestamp")
	}

	snap := &config.Snapshot{}
	provider.SetSnapshot(snap)
	if provider.CurrentSnapshot() != snap {
		t.Fatal("SetSnapshot failed")
	}

	errStr := "err"
	provider.SetStatus(config.Status{ConfigStatus: config.ConfigStatusError, ConfigError: &errStr})
	if provider.CurrentStatus().ConfigStatus != config.ConfigStatusError {
		t.Fatal("SetStatus failed")
	}
}

func assertProviderWidgetAndMedia(t *testing.T, provider *InMemoryStateProvider) {
	t.Helper()
	provider.SetWidgetState("w1", map[string]string{"k": "v"}, "healthy", "2026-09-25T10:00:00Z")
	d, s, ts, ok := provider.GetWidgetState("w1")
	if !ok || s != "healthy" || d == nil || ts != "2026-09-25T10:00:00Z" {
		t.Fatal("SetWidgetState failed")
	}
	if ts, ok := provider.GetWidgetTimestamp("w1"); !ok || ts != "2026-09-25T10:00:00Z" {
		t.Fatal("GetWidgetTimestamp failed")
	}

	provider.SetHeaderWeather(&HeaderWeather{Temperature: 72, Units: "F"})
	if w, ok := provider.GetHeaderWeather(); !ok || w.Temperature != 72 {
		t.Fatal("SetHeaderWeather failed")
	}

	provider.SetVideoState(&VideoStateData{Mode: "cast"})
	if provider.GetVideoState().Mode != "cast" {
		t.Fatal("SetVideoState failed")
	}
	provider.SetVideoState(nil)
	if provider.GetVideoState().Mode != "widgets" {
		t.Fatal("expected fallback video mode widgets")
	}

	provider.SetAudioState(&AudioStateData{Volume: 50, Muted: true})
	if provider.GetAudioState().Volume != 50 || !provider.GetAudioState().Muted {
		t.Fatal("SetAudioState failed")
	}
	provider.SetAudioState(nil)
	if provider.GetAudioState().Volume != 75 {
		t.Fatal("expected fallback audio volume 75")
	}
}

func assertProviderVoiceThemeRotate(t *testing.T, provider *InMemoryStateProvider) {
	t.Helper()
	txt := "hi"
	provider.SetVoiceState(&VoiceStateData{State: "speaking", Transcript: &txt})
	if provider.GetVoiceState().State != "speaking" || *provider.GetVoiceState().Transcript != "hi" {
		t.Fatal("SetVoiceState failed")
	}
	provider.SetVoiceState(nil)
	if provider.GetVoiceState().State != "idle" {
		t.Fatal("expected fallback voice state idle")
	}

	provider.SetTheme("night")
	if provider.GetTheme() != "night" {
		t.Fatal("SetTheme failed")
	}
	provider.SetTheme("")
	if provider.GetTheme() != "day" {
		t.Fatal("expected fallback theme day")
	}

	provider.SetProvidersStatus(map[string]string{"ha": "ok"})
	if ps := provider.GetProvidersStatus(); ps["ha"] != "ok" {
		t.Fatal("SetProvidersStatus failed")
	}

	provider.SetScreenRotateData(&ScreenRotateData{CurrentScreen: 2})
	if rd := provider.GetScreenRotateData(); rd == nil || rd.CurrentScreen != 2 {
		t.Fatal("SetScreenRotateData failed")
	}
}

func TestInMemoryStateProvider(t *testing.T) {
	t.Parallel()
	provider := NewInMemoryStateProvider(nil)
	assertProviderDefaultsAndSnapshot(t, provider)
	assertProviderWidgetAndMedia(t, provider)
	assertProviderVoiceThemeRotate(t, provider)
}

type hydrationTestCase struct {
	name      string
	provider  StateProvider
	wantLen   int
	wantTypes []string
	wantSub   string
}

func verifyHydrationBatchEvents(t *testing.T, batch []*Event, tc hydrationTestCase) {
	t.Helper()
	if len(batch) != tc.wantLen {
		t.Fatalf("expected batch length %d, got %d", tc.wantLen, len(batch))
	}
	for i, wantType := range tc.wantTypes {
		if batch[i].Type != wantType {
			t.Errorf("event %d: expected type %s, got %s", i, wantType, batch[i].Type)
		}
	}
	if tc.wantSub != "" {
		var found bool
		for _, evt := range batch {
			if strings.Contains(string(evt.Data), tc.wantSub) {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("expected batch to contain %q", tc.wantSub)
		}
	}
}

func TestBuildHydrationBatch(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 9, 25, 20, 0, 0, 0, time.UTC)
	idGen := NewIDGenerator()

	if evts := appendHydrationEvent(nil, idGen, now, "bad", make(chan int)); len(evts) != 0 {
		t.Fatal("expected no events appended on marshal failure")
	}
	if sysData := buildSystemStatusData(nil, config.Status{}, "2026-09-25T00:00:00Z"); sysData.ConfigStatus != "ok" {
		t.Fatalf("expected fallback config_status 'ok', got %s", sysData.ConfigStatus)
	}

	makeProvider := func(withRotate bool) *InMemoryStateProvider {
		p := NewInMemoryStateProvider(nil)
		p.SetSnapshot(&config.Snapshot{
			Config: &config.Config{Timezone: "America/New_York", Display: config.DisplayConfig{Widgets: []config.WidgetConfig{{ID: "w1", Type: "clock"}}}},
			Layout: &layout.Layout{TotalScreens: 1, Screens: []layout.Screen{{Index: 0, Widgets: []layout.PlacedWidget{{WidgetID: "w1", Origin: [2]int{0, 0}, Dimensions: domain.Dimension{Cols: 3, Rows: 2}}}}}},
		})
		p.SetWidgetState("w1", map[string]any{"time": "20:00"}, "healthy", "2026-09-25T20:00:00Z")
		p.SetHeaderWeather(&HeaderWeather{Temperature: 68.5, Units: "F"})
		p.SetTheme("night")
		if withRotate {
			p.SetScreenRotateData(&ScreenRotateData{CurrentScreen: 1, TotalScreens: 3, IntervalSeconds: 45})
		}
		return p
	}

	tests := []hydrationTestCase{
		{
			name: "nil_provider", provider: nil, wantLen: 7,
			wantTypes: []string{EventScreenRotate, EventHeaderUpdate, EventVideoState, EventAudioState, EventVoiceState, EventSystemStatus, EventThemeUpdate},
			wantSub:   `"timezone":"UTC"`,
		},
		{
			name: "full_provider_ordering_and_payloads", provider: makeProvider(false), wantLen: 8,
			wantTypes: []string{EventScreenRotate, EventWidgetUpdate, EventHeaderUpdate, EventVideoState, EventAudioState, EventVoiceState, EventSystemStatus, EventThemeUpdate},
			wantSub:   `"timezone":"America/New_York"`,
		},
		{
			name: "with_active_screen_rotate", provider: makeProvider(true), wantLen: 8,
			wantTypes: []string{EventScreenRotate, EventWidgetUpdate, EventHeaderUpdate, EventVideoState, EventAudioState, EventVoiceState, EventSystemStatus, EventThemeUpdate},
			wantSub:   `"current_screen":1`,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			batch := BuildHydrationBatch(tc.provider, idGen, now)
			verifyHydrationBatchEvents(t, batch, tc)
		})
	}
}

func extractHydrationRotateAndWidgets(batch []*Event) (rotate, widgets string) {
	var wb strings.Builder
	for _, evt := range batch {
		if evt.Type == EventScreenRotate {
			rotate = string(evt.Data)
		}
		if evt.Type == EventWidgetUpdate {
			wb.Write(evt.Data)
		}
	}
	return rotate, wb.String()
}

func TestBuildHydrationBatchForNode(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 9, 25, 20, 0, 0, 0, time.UTC)
	idGen := NewIDGenerator()
	intervalLand, intervalPort := 20, 45

	p := NewInMemoryStateProvider(nil)
	p.SetSnapshot(&config.Snapshot{
		Config: &config.Config{
			Timezone: "America/Los_Angeles",
			Display: config.DisplayConfig{
				Rotation: config.RotationConfig{IntervalSeconds: &intervalLand},
				Widgets:  []config.WidgetConfig{{ID: "w-land", Type: "clock"}, {ID: "w-shared", Type: "weather"}},
			},
		},
		Layout: &layout.Layout{TotalScreens: 2, Screens: []layout.Screen{{Index: 0, Widgets: []layout.PlacedWidget{{WidgetID: "w-land", Origin: [2]int{0, 0}, Dimensions: domain.Dimension{Cols: 3, Rows: 2}}}}}},
		Nodes: map[string]*config.NodeSnapshot{
			"portrait": {
				NodeID:   "portrait",
				Rotation: config.RotationConfig{IntervalSeconds: &intervalPort},
				Widgets:  []config.WidgetConfig{{ID: "w-port", Type: "calendar-grid"}, {ID: "w-shared", Type: "weather"}},
				Layout:   &layout.Layout{TotalScreens: 3, Screens: []layout.Screen{{Index: 0, Widgets: []layout.PlacedWidget{{WidgetID: "w-port", Origin: [2]int{0, 0}, Dimensions: domain.Dimension{Cols: 3, Rows: 4}}}}}},
			},
		},
	})
	p.SetScreenRotateData(&ScreenRotateData{CurrentScreen: 1, TotalScreens: 2, IntervalSeconds: 20})
	p.SetScreenRotateDataForNode("portrait", &ScreenRotateData{CurrentScreen: 2, TotalScreens: 3, IntervalSeconds: 45})
	p.SetScreenRotateDataForNode("temp", &ScreenRotateData{CurrentScreen: 1, TotalScreens: 1, IntervalSeconds: 10})
	p.SetScreenRotateDataForNode("temp", nil)
	if p.GetScreenRotateDataForNode("temp") != nil {
		t.Fatal("expected nil after clearing node rotate data")
	}

	portRotate, portWidgets := extractHydrationRotateAndWidgets(BuildHydrationBatchForNode(p, idGen, now, "portrait"))
	if !strings.Contains(portRotate, `"current_screen":2`) || !strings.Contains(portRotate, `"total_screens":3`) || !strings.Contains(portRotate, `"interval_seconds":45`) {
		t.Fatalf("unexpected portrait screen.rotate hydration: %s", portRotate)
	}
	if !strings.Contains(portWidgets, "w-port") || !strings.Contains(portWidgets, "w-shared") || strings.Contains(portWidgets, "w-land") {
		t.Fatalf("unexpected portrait widget hydration: %s", portWidgets)
	}

	unknownRotate, unknownWidgets := extractHydrationRotateAndWidgets(BuildHydrationBatchForNode(p, idGen, now, "unknown"))
	if !strings.Contains(unknownRotate, `"current_screen":1`) || !strings.Contains(unknownRotate, `"total_screens":2`) {
		t.Fatalf("expected undeclared node to fall back to default rotate data, got %s", unknownRotate)
	}
	if !strings.Contains(unknownWidgets, "w-land") || strings.Contains(unknownWidgets, "w-port") {
		t.Fatalf("expected undeclared node to fall back to default widgets, got %s", unknownWidgets)
	}
}

func compileVideoStateSchema(t *testing.T) *jsonschema.Schema {
	t.Helper()
	schemaPath := filepath.Join("..", "..", "api", "schemas", "video.state.json")
	raw, err := os.ReadFile(schemaPath)
	if err != nil {
		t.Fatalf("read %s: %v", schemaPath, err)
	}
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("unmarshal schema: %v", err)
	}
	compiler := jsonschema.NewCompiler()
	compiler.DefaultDraft(jsonschema.Draft2020)
	if err = compiler.AddResource("video.state.json", doc); err != nil {
		t.Fatalf("add schema resource: %v", err)
	}
	schema, err := compiler.Compile("video.state.json")
	if err != nil {
		t.Fatalf("compile schema: %v", err)
	}
	return schema
}

func TestVideoStateData_JSONSchema(t *testing.T) {
	t.Parallel()
	schema := compileVideoStateSchema(t)
	cam := func(id string, muted bool) map[string]any {
		return map[string]any{
			"id": id, "stream_url": "http://" + id, "type": "webrtc",
			"priority": "temporary", "timeout_seconds": 45, "muted": muted,
		}
	}

	tests := []struct {
		name      string
		state     VideoStateData
		wantValid bool
		wantHas   bool
	}{
		{
			name:      "widgets_omits_streams",
			state:     VideoStateData{Mode: "widgets"},
			wantValid: true,
			wantHas:   false,
		},
		{
			name: "persistent_and_pip_omits_streams",
			state: VideoStateData{
				Mode:    "video",
				Primary: map[string]any{"id": "cast", "stream_url": "http://cast", "type": "webrtc", "priority": "persistent"},
				Pip:     cam("doorbell", true),
			},
			wantValid: true,
			wantHas:   false,
		},
		{
			name: "stacked_four_streams_valid",
			state: VideoStateData{
				Mode:    "video",
				Primary: cam("cam1", false),
				Streams: []any{cam("cam1", false), cam("cam2", true), cam("cam3", true), cam("cam4", true)},
			},
			wantValid: true,
			wantHas:   true,
		},
		{
			name: "five_streams_rejected_by_maxItems",
			state: VideoStateData{
				Mode:    "video",
				Primary: cam("cam1", false),
				Streams: []any{cam("cam1", false), cam("cam2", true), cam("cam3", true), cam("cam4", true), cam("cam5", true)},
			},
			wantValid: false,
			wantHas:   true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			payload, err := json.Marshal(tc.state)
			if err != nil {
				t.Fatalf("json.Marshal error: %v", err)
			}
			hasStreams := strings.Contains(string(payload), `"streams"`)
			if hasStreams != tc.wantHas {
				t.Fatalf("payload streams presence=%v, want %v: %s", hasStreams, tc.wantHas, string(payload))
			}
			valDoc, err := jsonschema.UnmarshalJSON(bytes.NewReader(payload))
			if err != nil {
				t.Fatalf("unmarshal payload: %v", err)
			}
			err = schema.Validate(valDoc)
			if (err == nil) != tc.wantValid {
				t.Fatalf("schema.Validate() err=%v, wantValid=%v (payload=%s)", err, tc.wantValid, string(payload))
			}
		})
	}
}

func makeVideoPolicySnapshot() *config.Snapshot {
	falseVal, trueVal := false, true
	return &config.Snapshot{
		Config: &config.Config{
			Timezone: "America/Los_Angeles",
			Display: config.DisplayConfig{
				Video: &config.DisplayVideoConfig{TemporaryStreams: &falseVal},
				Nodes: map[string]config.NodeDisplayConfig{
					"apolosign":  {Video: &config.DisplayVideoConfig{TemporaryStreams: &trueVal}},
					"temp-only":  {Video: &config.DisplayVideoConfig{TemporaryStreams: &trueVal, PersistentStreams: &falseVal}},
					"no-video":   {Video: &config.DisplayVideoConfig{TemporaryStreams: &falseVal, PersistentStreams: &falseVal}},
					"allow-both": {Video: &config.DisplayVideoConfig{TemporaryStreams: &trueVal, PersistentStreams: &trueVal}},
				},
			},
		},
	}
}

func extractVideoStateEvent(t *testing.T, batch []*Event) string {
	t.Helper()
	for _, evt := range batch {
		if evt.Type == EventVideoState {
			return string(evt.Data)
		}
	}
	t.Fatal("missing video.state event in hydration batch")
	return ""
}

func TestBuildHydrationBatchForNode_VideoFiltering(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 9, 25, 20, 0, 0, 0, time.UTC)
	idGen := NewIDGenerator()
	snap := makeVideoPolicySnapshot()

	type streamFixture struct {
		ID        string `json:"id"`
		StreamURL string `json:"stream_url"`
		Type      string `json:"type"`
		Priority  string `json:"priority,omitempty"`
	}
	cam := &streamFixture{ID: "cam1", StreamURL: "http://cam1", Type: "webrtc", Priority: "temporary"}
	cast := &streamFixture{ID: "chromecast", StreamURL: "http://cast", Type: "webrtc", Priority: "persistent"}
	implicitPersist := &streamFixture{ID: "legacy", StreamURL: "http://legacy", Type: "webrtc"}

	tests := []struct {
		name      string
		nodeID    string
		state     *VideoStateData
		wantSub   []string
		wantNoSub []string
	}{
		{
			name:      "temp_only_camera_filtered_on_default_node",
			nodeID:    "cockpit",
			state:     &VideoStateData{Mode: "video", Primary: cam, Streams: []*streamFixture{cam}},
			wantSub:   []string{`"mode":"widgets"`, `"primary":null`, `"pip":null`},
			wantNoSub: []string{`"cam1"`, `"streams"`},
		},
		{
			name:    "temp_only_camera_kept_on_apolosign",
			nodeID:  "apolosign",
			state:   &VideoStateData{Mode: "video", Primary: cam, Streams: []*streamFixture{cam}},
			wantSub: []string{`"mode":"video"`, `"id":"cam1"`, `"streams"`},
		},
		{
			name:      "persistent_with_temp_pip_drops_pip_on_default",
			nodeID:    "cockpit",
			state:     &VideoStateData{Mode: "video", Primary: cast, Pip: cam},
			wantSub:   []string{`"mode":"video"`, `"id":"chromecast"`, `"pip":null`},
			wantNoSub: []string{`"cam1"`},
		},
		{
			name:      "temp_primary_with_persistent_pip_promotes_pip",
			nodeID:    "cockpit",
			state:     &VideoStateData{Mode: "video", Primary: cam, Pip: cast},
			wantSub:   []string{`"mode":"video"`, `"primary":{"id":"chromecast"`, `"pip":null`},
			wantNoSub: []string{`"cam1"`},
		},
		{
			name:      "temp_primary_with_mixed_streams_promotes_first_allowed",
			nodeID:    "cockpit",
			state:     &VideoStateData{Mode: "video", Primary: cam, Streams: []*streamFixture{cam, cast}},
			wantSub:   []string{`"mode":"video"`, `"primary":{"id":"chromecast"`, `"streams":[{"id":"chromecast"`},
			wantNoSub: []string{`"cam1"`},
		},
		{
			name:    "missing_priority_treated_as_persistent_kept_when_persist_allowed",
			nodeID:  "cockpit",
			state:   &VideoStateData{Mode: "video", Primary: implicitPersist},
			wantSub: []string{`"mode":"video"`, `"id":"legacy"`},
		},
		{
			name:      "missing_priority_treated_as_persistent_dropped_on_temp_only",
			nodeID:    "temp-only",
			state:     &VideoStateData{Mode: "video", Primary: implicitPersist},
			wantSub:   []string{`"mode":"widgets"`, `"primary":null`},
			wantNoSub: []string{`"legacy"`},
		},
		{
			name:      "all_disabled_drops_both",
			nodeID:    "no-video",
			state:     &VideoStateData{Mode: "video", Primary: cast, Pip: cam, Streams: []*streamFixture{cam}},
			wantSub:   []string{`"mode":"widgets"`, `"primary":null`, `"pip":null`},
			wantNoSub: []string{`"chromecast"`, `"cam1"`, `"streams"`},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			p := NewInMemoryStateProvider(nil)
			p.SetSnapshot(snap)
			p.SetVideoState(tc.state)
			got := extractVideoStateEvent(t, BuildHydrationBatchForNode(p, idGen, now, tc.nodeID))
			for _, sub := range tc.wantSub {
				if !strings.Contains(got, sub) {
					t.Fatalf("got %s, want substring %q", got, sub)
				}
			}
			for _, noSub := range tc.wantNoSub {
				if strings.Contains(got, noSub) {
					t.Fatalf("got %s, did not want substring %q", got, noSub)
				}
			}
		})
	}
}

func TestFilterVideoHelpers_PreservesInvalidOrUnfilteredInputs(t *testing.T) {
	t.Parallel()
	snap := makeVideoPolicySnapshot()
	if filterVideoStateForNode(nil, "cockpit", snap) != nil {
		t.Fatal("expected nil for nil state")
	}
	unmarshalable := &VideoStateData{Mode: "video", Primary: make(chan int)}
	if got := filterVideoStateForNode(unmarshalable, "cockpit", snap); got != unmarshalable {
		t.Fatal("expected original state returned on marshal error")
	}
	if filterVideoStateEventForNode(nil, "cockpit", snap) != nil {
		t.Fatal("expected nil for nil event")
	}
	nonVideo := &Event{Type: EventAudioState, Data: []byte(`{}`)}
	if filterVideoStateEventForNode(nonVideo, "cockpit", snap) != nonVideo {
		t.Fatal("expected non-video event returned untouched")
	}
	badJSON := &Event{Type: EventVideoState, Data: []byte(`{bad`)}
	if filterVideoStateEventForNode(badJSON, "cockpit", snap) != badJSON {
		t.Fatal("expected invalid JSON event returned untouched")
	}
	validEvt := &Event{Type: EventVideoState, Data: []byte(`{"mode":"video","primary":{"id":"cam","priority":"temporary"}}`)}
	if filterVideoStateEventForNode(validEvt, "allow-both", snap) != validEvt {
		t.Fatal("expected fast-path allow-both to return original event pointer")
	}
	if filterVideoStateEventForNode(validEvt, "cockpit", nil) != validEvt {
		t.Fatal("expected nil snapshot fast-path to return original event pointer")
	}
}
