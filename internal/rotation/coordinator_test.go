package rotation

import (
	"encoding/json"
	"errors"
	"runtime"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/domain"
	"github.com/azylman/mirrormere/internal/events"
	"github.com/azylman/mirrormere/internal/layout"
	"github.com/azylman/mirrormere/internal/testutil/eventstest"
)

func makeTestSnapshot(totalScreens, intervalSec, pauseDurationSec int) *config.Snapshot {
	screens := make([]layout.Screen, totalScreens)
	for i := range totalScreens {
		screens[i] = layout.Screen{Index: i, Widgets: []layout.PlacedWidget{{WidgetID: "widget-screen", Dimensions: domain.Dimension{Cols: 3, Rows: 2}}}}
	}
	return &config.Snapshot{
		Config: &config.Config{Display: config.DisplayConfig{Rotation: config.RotationConfig{IntervalSeconds: &intervalSec, PauseDurationSeconds: &pauseDurationSec}}},
		Layout: &layout.Layout{TotalScreens: totalScreens, Screens: screens},
	}
}

func TestCoordinator_LifecycleAndUpdateConfig(t *testing.T) {
	t.Parallel()
	mb := &eventstest.Broadcaster{}
	snap := makeTestSnapshot(3, 30, 120)
	coord := NewCoordinator(Config{Broadcaster: mb}, snap)
	defer coord.Stop()

	if data := coord.ScreenRotateData(); coord.CurrentScreen() != 0 || coord.defaultState().paused || data.CurrentScreen != 0 || data.TotalScreens != 3 || data.IntervalSeconds != 30 || len(data.Widgets) != 1 {
		t.Fatalf("unexpected initial state or screen rotate data")
	}

	if _, err := coord.SelectScreen(2); err != nil {
		t.Fatalf("unexpected select screen error: %v", err)
	}
	d2 := coord.UpdateConfig(makeTestSnapshot(2, 15, 60))
	if coord.CurrentScreen() != 0 || d2.TotalScreens != 2 || d2.IntervalSeconds != 15 {
		t.Fatalf("expected clamped screen 0 and 2 screens, got cur=%d total=%d", coord.CurrentScreen(), d2.TotalScreens)
	}
	if dNil := coord.UpdateConfig(nil); dNil.TotalScreens != 0 {
		t.Fatalf("expected 0 total screens on nil update")
	}

	NewCoordinator(Config{Broadcaster: nil}, snap).publishRotateLocked("", events.ScreenRotateData{})
	coord.Stop()
	for _, fn := range []func() error{
		func() error {
			_, err := coord.SelectScreen(0)
			return err
		},
		func() error {
			_, err := coord.AdvanceScreen("next")
			return err
		},
		func() error {
			_, err := coord.PauseRotation(10)
			return err
		},
		func() error {
			_, err := coord.ResumeRotation()
			return err
		},
	} {
		if err := fn(); err == nil {
			t.Fatal("expected error on stopped coordinator")
		}
	}
}

func TestCoordinator_Navigation(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name       string
		total      int
		selectIdx  int
		advanceDir string
		isSelect   bool
		wantErr    error
		wantScreen int
	}{
		{"nil_snap_select", 0, 0, "", true, ErrNoScreens, 0},
		{"nil_snap_advance", 0, 0, "next", false, ErrNoScreens, 0},
		{"select_negative", 3, -1, "", true, ErrInvalidScreenIndex, 0},
		{"select_out_of_range", 3, 3, "", true, ErrInvalidScreenIndex, 0},
		{"select_valid_1", 3, 1, "", true, nil, 1},
		{"select_valid_2", 3, 2, "", true, nil, 2},
		{"advance_default_next", 3, 0, "", false, nil, 1},
		{"advance_explicit_next", 3, 0, "next", false, nil, 1},
		{"advance_prev_wrap", 3, 0, "prev", false, nil, 2},
		{"advance_invalid_dir", 3, 0, "up", false, ErrInvalidDirection, 0},
		{"single_screen_noop", 1, 0, "next", false, nil, 0},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var snap *config.Snapshot
			if tc.total > 0 {
				snap = makeTestSnapshot(tc.total, 30, 120)
			}
			coord := NewCoordinator(Config{Broadcaster: &eventstest.Broadcaster{}}, snap)
			defer coord.Stop()
			action := coord.AdvanceScreen
			if tc.isSelect {
				action = func(string) (events.ScreenRotateData, error) { return coord.SelectScreen(tc.selectIdx) }
			}
			data, err := action(tc.advanceDir)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("got error %v, want %v", err, tc.wantErr)
			}
			if tc.wantErr == nil && (data.CurrentScreen != tc.wantScreen || coord.CurrentScreen() != tc.wantScreen) {
				t.Fatalf("got screen %d, want %d", data.CurrentScreen, tc.wantScreen)
			}
		})
	}
}

func TestCoordinator_AutoRotateAndPauseTimers(t *testing.T) {
	t.Parallel()
	coord := NewCoordinator(Config{Broadcaster: &eventstest.Broadcaster{}}, makeTestSnapshot(2, 1, 120))
	defer coord.Stop()

	if cur, err := coord.PauseRotation(-1); err != nil || cur != 0 || !coord.defaultState().paused {
		t.Fatal("unexpected PauseRotation(-1)")
	}
	if cur, err := coord.PauseRotation(0); err != nil || cur != 0 || !coord.defaultState().paused {
		t.Fatal("unexpected PauseRotation(0)")
	}
	if cur, err := coord.ResumeRotation(); err != nil || cur != 0 || coord.defaultState().paused {
		t.Fatal("unexpected ResumeRotation")
	}
	if _, err := coord.ResumeRotation(); err != nil || coord.defaultState().paused {
		t.Fatal("expected idempotent resume")
	}

	if _, err := coord.PauseRotation(time.Hour); err != nil {
		t.Fatalf("unexpected pause rotation error: %v", err)
	}
	coord.mu.Lock()
	pGen := coord.ensureNodeStateLocked("").pauseGen
	coord.mu.Unlock()
	coord.onPauseTimeout("", pGen)
	if coord.defaultState().paused {
		t.Fatal("expected auto-resume to clear paused flag")
	}

	coord.onPauseTimeout("", pGen-1)
	coord.onPauseTimeout("", pGen)
	coord.Stop()
	coord.onPauseTimeout("", pGen)

	coord2 := NewCoordinator(Config{Broadcaster: &eventstest.Broadcaster{}}, makeTestSnapshot(2, 1, 120))
	defer coord2.Stop()
	coord2.mu.Lock()
	rGen := coord2.ensureNodeStateLocked("").timerGen
	coord2.mu.Unlock()
	coord2.onRotateTimeout("", rGen)
	if coord2.CurrentScreen() != 1 {
		t.Fatalf("expected screen 1, got %d", coord2.CurrentScreen())
	}
	coord2.mu.Lock()
	tGen1 := coord2.ensureNodeStateLocked("").timerGen
	coord2.mu.Unlock()
	coord2.onRotateTimeout("", tGen1)
	if coord2.CurrentScreen() != 0 {
		t.Fatalf("expected screen 0, got %d", coord2.CurrentScreen())
	}

	coord2.onRotateTimeout("", rGen)
	coord2.mu.Lock()
	st2 := coord2.ensureNodeStateLocked("")
	st2.paused = true
	tGen2 := st2.timerGen
	coord2.mu.Unlock()
	coord2.onRotateTimeout("", tGen2)
	coord2.Stop()
	coord2.mu.Lock()
	tGen3 := coord2.ensureNodeStateLocked("").timerGen
	coord2.mu.Unlock()
	coord2.onRotateTimeout("", tGen3)
	coord2.mu.Lock()
	coord2.stopped, coord2.snapshot = false, nil
	tGen4 := coord2.ensureNodeStateLocked("").timerGen
	coord2.mu.Unlock()
	coord2.onRotateTimeout("", tGen4)

	NewCoordinator(Config{}, makeTestSnapshot(2, 0, 120)).Stop()
}

func runCoordinatorConcurrencyWorker(t *testing.T, coord *Coordinator, id int) {
	t.Helper()
	if id%2 == 0 {
		if _, err := coord.AdvanceScreen("next"); err != nil && err.Error() != "coordinator stopped" {
			t.Errorf("AdvanceScreen failed: %v", err)
		}
		return
	}
	total := 4
	coord.mu.Lock()
	if coord.snapshot != nil && coord.snapshot.Layout != nil && coord.snapshot.Layout.TotalScreens > 0 {
		total = coord.snapshot.Layout.TotalScreens
	}
	coord.mu.Unlock()
	if _, err := coord.SelectScreen(id % total); err != nil && err.Error() != "coordinator stopped" {
		t.Errorf("SelectScreen failed: %v", err)
	}
	if _, err := coord.PauseRotation(10 * time.Millisecond); err != nil && err.Error() != "coordinator stopped" {
		t.Errorf("PauseRotation failed: %v", err)
	}
	if _, err := coord.ResumeRotation(); err != nil && err.Error() != "coordinator stopped" {
		t.Errorf("ResumeRotation failed: %v", err)
	}
}

func assertScreenRotateEventEmitted(t *testing.T, mb *eventstest.Broadcaster, wantScreen int) {
	t.Helper()
	for _, evt := range slices.Backward(mb.Events()) {
		if evt.Type == events.EventScreenRotate {
			var lastRotate events.ScreenRotateData
			if err := json.Unmarshal(evt.Data, &lastRotate); err == nil && lastRotate.CurrentScreen == wantScreen {
				return
			}
		}
	}
	t.Fatal("expected matching screen.rotate event")
}

func TestCoordinator_Concurrency(t *testing.T) {
	t.Parallel()
	mb := &eventstest.Broadcaster{}
	coord := NewCoordinator(Config{Broadcaster: mb}, makeTestSnapshot(4, 30, 120))
	defer coord.Stop()

	var wg sync.WaitGroup
	for i := range 20 {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			runCoordinatorConcurrencyWorker(t, coord, id)
			runtime.Gosched()
		}(i)
	}
	wg.Wait()

	if coord.CurrentScreen() < 0 || coord.CurrentScreen() >= 4 {
		t.Fatalf("currentScreen out of bounds: %d", coord.CurrentScreen())
	}

	runWorker := func(fn func()) {
		wg.Go(func() {
			for range 50 {
				fn()
				runtime.Gosched()
			}
		})
	}
	runWorker(func() {
		coord.mu.Lock()
		gen := coord.ensureNodeStateLocked("").timerGen
		coord.mu.Unlock()
		coord.onRotateTimeout("", gen)
	})
	runWorker(func() {
		if _, err := coord.AdvanceScreen("next"); err != nil && err.Error() != "coordinator stopped" {
			t.Errorf("AdvanceScreen failed: %v", err)
		}
	})
	runWorker(func() {
		if _, err := coord.SelectScreen(1); err != nil {
			t.Errorf("SelectScreen failed: %v", err)
		}
	})
	wg.Wait()

	assertScreenRotateEventEmitted(t, mb, coord.CurrentScreen())
}

func TestCoordinator_ScreenLayout(t *testing.T) {
	t.Parallel()
	coord := NewCoordinator(Config{Broadcaster: &eventstest.Broadcaster{}}, makeTestSnapshot(3, 45, 120))
	if _, err := coord.SelectScreen(2); err != nil {
		t.Fatalf("SelectScreen: %v", err)
	}
	got := coord.ScreenLayout()
	if got.CurrentScreen != 2 || got.IntervalSeconds != 45 || len(got.Screens) != 3 {
		t.Fatalf("ScreenLayout = %+v, want current 2, interval 45, 3 screens", got)
	}
	if got.Screens[0].Widgets[0].WidgetID != "widget-screen" {
		t.Errorf("screen widgets not carried through: %+v", got.Screens[0])
	}

	empty := NewCoordinator(Config{}, nil).ScreenLayout()
	if empty.CurrentScreen != 0 || empty.IntervalSeconds != 30 || empty.Screens != nil {
		t.Errorf("nil snapshot ScreenLayout = %+v, want defaults", empty)
	}

	noConfig := NewCoordinator(Config{}, &config.Snapshot{Layout: &layout.Layout{TotalScreens: 1, Screens: []layout.Screen{{Index: 0}}}}).ScreenLayout()
	if noConfig.IntervalSeconds != 30 || len(noConfig.Screens) != 1 {
		t.Errorf("layout without config ScreenLayout = %+v", noConfig)
	}
}

type nodeRecordingBroadcaster struct {
	mu     sync.Mutex
	events []*events.Event
}

func (b *nodeRecordingBroadcaster) Publish(eventType string, data []byte) *events.Event {
	return b.PublishForNode("", eventType, data)
}

func (b *nodeRecordingBroadcaster) PublishForNode(nodeID, eventType string, data []byte) *events.Event {
	b.mu.Lock()
	defer b.mu.Unlock()
	evt := &events.Event{Type: eventType, Data: data, NodeID: nodeID}
	b.events = append(b.events, evt)
	return evt
}

func (b *nodeRecordingBroadcaster) Events() []*events.Event {
	b.mu.Lock()
	defer b.mu.Unlock()
	return slices.Clone(b.events)
}

func makeNodeSnapshot(nodeID string, totalScreens, intervalSec, pauseSec int, widgetPrefix string) *config.NodeSnapshot {
	screens := make([]layout.Screen, totalScreens)
	for i := range totalScreens {
		screens[i] = layout.Screen{Index: i, Widgets: []layout.PlacedWidget{{WidgetID: widgetPrefix, Dimensions: domain.Dimension{Cols: 3, Rows: 2}}}}
	}
	return &config.NodeSnapshot{
		NodeID:   nodeID,
		Rotation: config.RotationConfig{IntervalSeconds: &intervalSec, PauseDurationSeconds: &pauseSec},
		Layout:   &layout.Layout{TotalScreens: totalScreens, Screens: screens},
	}
}

func assertNodeEventsPresent(t *testing.T, nb *nodeRecordingBroadcaster, wantNodes ...string) {
	t.Helper()
	seen := make(map[string]bool)
	for _, evt := range nb.Events() {
		seen[evt.NodeID] = true
	}
	for _, node := range wantNodes {
		if !seen[node] {
			t.Fatalf("expected screen.rotate event for node %q", node)
		}
	}
}

func assertReconciledNodes(t *testing.T, coord *Coordinator, nb *nodeRecordingBroadcaster) {
	t.Helper()
	updated := makeTestSnapshot(2, 30, 120)
	updated.Nodes = map[string]*config.NodeSnapshot{
		"portrait": makeNodeSnapshot("portrait", 2, 15, 60, "w-port"),
		"kiosk-c":  makeNodeSnapshot("kiosk-c", 3, 25, 60, "w-c"),
	}
	coord.UpdateConfig(updated)
	if coord.CurrentScreenForNode("portrait") != 0 {
		t.Fatalf("expected portrait screen clamped to 0, got %d", coord.CurrentScreenForNode("portrait"))
	}
	coord.mu.RLock()
	_, landExists := coord.nodes["landscape"]
	_, cExists := coord.nodes["kiosk-c"]
	coord.mu.RUnlock()
	if landExists || !cExists {
		t.Fatalf("reconcile mismatch: landExists=%v cExists=%v", landExists, cExists)
	}
	assertNodeEventsPresent(t, nb, "portrait", "kiosk-c")
}

func TestCoordinator_PerNodeIsolationAndReconcile(t *testing.T) {
	t.Parallel()
	snap := makeTestSnapshot(2, 30, 120)
	snap.Nodes = map[string]*config.NodeSnapshot{
		"landscape": makeNodeSnapshot("landscape", 2, 20, 60, "w-land"),
		"portrait":  makeNodeSnapshot("portrait", 4, 45, 90, "w-port"),
	}
	nb := &nodeRecordingBroadcaster{}
	coord := NewCoordinator(Config{Broadcaster: nb}, snap)
	defer coord.Stop()

	if _, err := coord.SelectScreenForNode("portrait", 3); err != nil {
		t.Fatalf("SelectScreenForNode(portrait, 3): %v", err)
	}
	if _, err := coord.AdvanceScreenForNode("landscape", "next"); err != nil {
		t.Fatalf("AdvanceScreenForNode(landscape, next): %v", err)
	}
	if cur, err := coord.PauseRotationForNode("portrait", time.Hour); err != nil || cur != 3 {
		t.Fatalf("PauseRotationForNode(portrait) = (%d, %v), want (3, nil)", cur, err)
	}
	if coord.CurrentScreen() != 0 || coord.CurrentScreenForNode("landscape") != 1 || coord.CurrentScreenForNode("portrait") != 3 {
		t.Fatalf("unexpected screens: default=%d landscape=%d portrait=%d",
			coord.CurrentScreen(), coord.CurrentScreenForNode("landscape"), coord.CurrentScreenForNode("portrait"))
	}
	if coord.CurrentScreenForNode("undeclared") != 0 {
		t.Fatalf("undeclared node should map to default screen 0, got %d", coord.CurrentScreenForNode("undeclared"))
	}
	if portLayout := coord.ScreenLayoutForNode("portrait"); portLayout.CurrentScreen != 3 || portLayout.IntervalSeconds != 45 || len(portLayout.Screens) != 4 {
		t.Fatalf("unexpected portrait ScreenLayout: %+v", portLayout)
	}
	if landLayout := coord.ScreenLayoutForNode("landscape"); landLayout.CurrentScreen != 1 || landLayout.IntervalSeconds != 20 || len(landLayout.Screens) != 2 {
		t.Fatalf("unexpected landscape ScreenLayout: %+v", landLayout)
	}

	coord.mu.Lock()
	landGen := coord.nodes["landscape"].timerGen
	portGen := coord.nodes["portrait"].timerGen
	portPauseGen := coord.nodes["portrait"].pauseGen
	coord.mu.Unlock()
	coord.onRotateTimeout("landscape", landGen)
	coord.onRotateTimeout("portrait", portGen)
	if coord.CurrentScreenForNode("landscape") != 0 || coord.CurrentScreenForNode("portrait") != 3 {
		t.Fatalf("expected only landscape to auto-rotate: landscape=%d portrait=%d",
			coord.CurrentScreenForNode("landscape"), coord.CurrentScreenForNode("portrait"))
	}
	coord.onPauseTimeout("portrait", portPauseGen)
	if _, err := coord.ResumeRotationForNode("portrait"); err != nil {
		t.Fatalf("ResumeRotationForNode(portrait): %v", err)
	}
	assertReconciledNodes(t, coord, nb)
}
