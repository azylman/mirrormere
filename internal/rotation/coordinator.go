package rotation

import (
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/events"
	"github.com/azylman/mirrormere/internal/layout"
)

var (
	ErrInvalidScreenIndex = errors.New("invalid screen_index: must be between 0 and total_screens - 1")
	ErrInvalidDirection   = errors.New("invalid direction: must be 'next' or 'prev'")
	ErrNoScreens          = errors.New("no screens available in active layout")
)

// Broadcaster decouples the rotation coordinator from the concrete events.Hub.
type Broadcaster interface {
	Publish(eventType string, data []byte) *events.Event
}

// Config specifies dependencies for Coordinator initialization.
type Config struct {
	Broadcaster Broadcaster
	NowFunc     func() time.Time
	Logger      *slog.Logger
}

type nodeRotationState struct {
	nodeKey       string
	currentScreen int
	paused        bool
	rotateTimer   *time.Timer
	pauseTimer    *time.Timer
	timerGen      uint64
	pauseGen      uint64
}

// Coordinator manages per-node screen layout indexing, automated periodic rotation, and pause/resume lifecycle.
type Coordinator struct {
	mu          sync.RWMutex
	broadcaster Broadcaster
	nowFunc     func() time.Time
	logger      *slog.Logger
	snapshot    *config.Snapshot
	nodes       map[string]*nodeRotationState
	stopped     bool
}

// NewCoordinator constructs and activates a Coordinator instance.
func NewCoordinator(cfg Config, initialSnapshot *config.Snapshot) *Coordinator {
	now, logger := cfg.NowFunc, cfg.Logger
	if now == nil {
		now = time.Now
	}
	if logger == nil {
		logger = slog.Default()
	}
	c := &Coordinator{
		broadcaster: cfg.Broadcaster,
		nowFunc:     now,
		logger:      logger,
		snapshot:    initialSnapshot,
		nodes:       make(map[string]*nodeRotationState),
	}
	c.mu.Lock()
	for _, key := range c.activeNodeKeysLocked() {
		st := c.ensureNodeStateLocked(key)
		if ns := c.nodeSnapshotLocked(key); ns != nil && ns.Layout != nil {
			c.armRotationTimerLocked(st, ns)
		}
	}
	c.mu.Unlock()
	return c
}

// ScreenLayoutSnapshot is the solved rotation layout as currently held by the coordinator.
type ScreenLayoutSnapshot struct {
	CurrentScreen   int
	IntervalSeconds int
	Screens         []layout.Screen
}

func (c *Coordinator) effectiveNodeKeyLocked(nodeID string) string {
	if nodeID == "" || c.snapshot == nil || c.snapshot.Nodes == nil {
		return ""
	}
	if ns, ok := c.snapshot.Nodes[nodeID]; ok && ns != nil {
		return nodeID
	}
	return ""
}

func (c *Coordinator) nodeSnapshotLocked(nodeKey string) *config.NodeSnapshot {
	if c.snapshot == nil {
		return nil
	}
	if nodeKey != "" && c.snapshot.Nodes != nil {
		if ns, ok := c.snapshot.Nodes[nodeKey]; ok && ns != nil {
			return ns
		}
	}
	if c.snapshot.Config != nil {
		return c.snapshot.ResolveNode("")
	}
	if c.snapshot.Layout == nil {
		return nil
	}
	return &config.NodeSnapshot{Layout: c.snapshot.Layout}
}

func (c *Coordinator) activeNodeKeysLocked() []string {
	keys := []string{""}
	if c.snapshot == nil || len(c.snapshot.Nodes) == 0 {
		return keys
	}
	for _, nodeID := range slices.Sorted(maps.Keys(c.snapshot.Nodes)) {
		if c.snapshot.Nodes[nodeID] != nil {
			keys = append(keys, nodeID)
		}
	}
	return keys
}

func (c *Coordinator) ensureNodeStateLocked(nodeKey string) *nodeRotationState {
	if c.nodes == nil {
		c.nodes = make(map[string]*nodeRotationState)
	}
	st, ok := c.nodes[nodeKey]
	if !ok {
		st = &nodeRotationState{nodeKey: nodeKey}
		c.nodes[nodeKey] = st
	}
	return st
}

// ScreenLayout returns the current screen index, the rotation interval and every solved screen of the default layout.
func (c *Coordinator) ScreenLayout() ScreenLayoutSnapshot {
	return c.ScreenLayoutForNode("")
}

// ScreenLayoutForNode returns the current screen index, rotation interval, and solved screens for nodeID.
func (c *Coordinator) ScreenLayoutForNode(nodeID string) ScreenLayoutSnapshot {
	c.mu.RLock()
	defer c.mu.RUnlock()
	key := c.effectiveNodeKeyLocked(nodeID)
	out := ScreenLayoutSnapshot{IntervalSeconds: 30}
	if st, ok := c.nodes[key]; ok {
		out.CurrentScreen = st.currentScreen
	}
	if ns := c.nodeSnapshotLocked(key); ns != nil {
		out.IntervalSeconds = ns.Rotation.GetIntervalSeconds()
		if ns.Layout != nil {
			out.Screens = ns.Layout.Screens
		}
	}
	return out
}

func (c *Coordinator) validateActiveScreensLocked(nodeKey string) (*config.NodeSnapshot, int, error) {
	if c.stopped {
		return nil, 0, errors.New("coordinator stopped")
	}
	ns := c.nodeSnapshotLocked(nodeKey)
	if ns == nil || ns.Layout == nil || ns.Layout.TotalScreens <= 0 {
		return nil, 0, ErrNoScreens
	}
	return ns, ns.Layout.TotalScreens, nil
}

func (c *Coordinator) commitScreenChangeLocked(st *nodeRotationState, ns *config.NodeSnapshot) events.ScreenRotateData {
	c.armRotationTimerLocked(st, ns)
	data := buildRotateData(st.currentScreen, ns)
	c.publishRotateLocked(st.nodeKey, data)
	return data
}

func (c *Coordinator) SelectScreen(index int) (events.ScreenRotateData, error) {
	return c.SelectScreenForNode("", index)
}

func (c *Coordinator) SelectScreenForNode(nodeID string, index int) (events.ScreenRotateData, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	key := c.effectiveNodeKeyLocked(nodeID)
	ns, total, err := c.validateActiveScreensLocked(key)
	if err != nil {
		return events.ScreenRotateData{}, err
	}
	if index < 0 || index >= total {
		return events.ScreenRotateData{}, ErrInvalidScreenIndex
	}
	st := c.ensureNodeStateLocked(key)
	st.currentScreen = index
	return c.commitScreenChangeLocked(st, ns), nil
}

func (c *Coordinator) AdvanceScreen(direction string) (events.ScreenRotateData, error) {
	return c.AdvanceScreenForNode("", direction)
}

func (c *Coordinator) AdvanceScreenForNode(nodeID, direction string) (events.ScreenRotateData, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	key := c.effectiveNodeKeyLocked(nodeID)
	ns, total, err := c.validateActiveScreensLocked(key)
	if err != nil {
		return events.ScreenRotateData{}, err
	}
	st := c.ensureNodeStateLocked(key)
	if total == 1 {
		st.currentScreen = 0
		return c.commitScreenChangeLocked(st, ns), nil
	}
	switch direction {
	case "", "next":
		st.currentScreen = (st.currentScreen + 1) % total
	case "prev":
		st.currentScreen = (st.currentScreen - 1 + total) % total
	default:
		return events.ScreenRotateData{}, ErrInvalidDirection
	}
	return c.commitScreenChangeLocked(st, ns), nil
}

func (c *Coordinator) PauseRotation(duration time.Duration) (int, error) {
	return c.PauseRotationForNode("", duration)
}

func (c *Coordinator) PauseRotationForNode(nodeID string, duration time.Duration) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.stopped {
		return 0, errors.New("coordinator stopped")
	}
	key := c.effectiveNodeKeyLocked(nodeID)
	st := c.ensureNodeStateLocked(key)
	st.paused = true
	st.stopRotationTimer()
	st.stopPauseTimer()
	if duration < 0 {
		defaultSec := 120
		if ns := c.nodeSnapshotLocked(key); ns != nil {
			defaultSec = ns.Rotation.GetPauseDurationSeconds()
		}
		duration = time.Duration(defaultSec) * time.Second
	}
	if duration > 0 {
		st.pauseGen++
		gen := st.pauseGen
		st.pauseTimer = time.AfterFunc(duration, func() { c.onPauseTimeout(key, gen) })
	}
	return st.currentScreen, nil
}

func (c *Coordinator) ResumeRotation() (int, error) {
	return c.ResumeRotationForNode("")
}

func (c *Coordinator) ResumeRotationForNode(nodeID string) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.stopped {
		return 0, errors.New("coordinator stopped")
	}
	key := c.effectiveNodeKeyLocked(nodeID)
	st := c.ensureNodeStateLocked(key)
	st.paused = false
	st.stopPauseTimer()
	c.armRotationTimerLocked(st, c.nodeSnapshotLocked(key))
	return st.currentScreen, nil
}

func (c *Coordinator) UpdateConfig(snap *config.Snapshot) events.ScreenRotateData {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.snapshot = snap

	activeKeys := c.activeNodeKeysLocked()
	activeSet := make(map[string]struct{}, len(activeKeys))
	for _, key := range activeKeys {
		activeSet[key] = struct{}{}
	}
	for key, st := range c.nodes {
		if _, ok := activeSet[key]; !ok {
			st.stopRotationTimer()
			st.stopPauseTimer()
			delete(c.nodes, key)
		}
	}

	var defaultData events.ScreenRotateData
	for _, key := range activeKeys {
		st := c.ensureNodeStateLocked(key)
		ns := c.nodeSnapshotLocked(key)
		if ns == nil || ns.Layout == nil || ns.Layout.TotalScreens <= 0 {
			st.currentScreen = 0
			st.stopRotationTimer()
			continue
		}
		if st.currentScreen >= ns.Layout.TotalScreens {
			st.currentScreen = 0
		}
		data := c.commitScreenChangeLocked(st, ns)
		if key == "" {
			defaultData = data
		}
	}
	return defaultData
}

func (c *Coordinator) Stop() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.stopped = true
	for _, st := range c.nodes {
		st.stopRotationTimer()
		st.stopPauseTimer()
	}
}

func (c *Coordinator) armRotationTimerLocked(st *nodeRotationState, ns *config.NodeSnapshot) {
	st.stopRotationTimer()
	if c.stopped || st.paused || ns == nil || ns.Layout == nil || ns.Layout.TotalScreens <= 1 {
		return
	}
	intervalSec := ns.Rotation.GetIntervalSeconds()
	if intervalSec <= 0 {
		return
	}
	st.timerGen++
	gen := st.timerGen
	nodeKey := st.nodeKey
	st.rotateTimer = time.AfterFunc(time.Duration(intervalSec)*time.Second, func() { c.onRotateTimeout(nodeKey, gen) })
}

func (st *nodeRotationState) stopRotationTimer() {
	st.timerGen++
	if st.rotateTimer != nil {
		st.rotateTimer.Stop()
		st.rotateTimer = nil
	}
}

func (st *nodeRotationState) stopPauseTimer() {
	st.pauseGen++
	if st.pauseTimer != nil {
		st.pauseTimer.Stop()
		st.pauseTimer = nil
	}
}

func (c *Coordinator) onRotateTimeout(nodeKey string, gen uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	st, ok := c.nodes[nodeKey]
	if !ok || c.stopped || st.paused || st.timerGen != gen {
		return
	}
	ns := c.nodeSnapshotLocked(nodeKey)
	if ns != nil && ns.Layout != nil && ns.Layout.TotalScreens > 1 {
		st.currentScreen = (st.currentScreen + 1) % ns.Layout.TotalScreens
		c.commitScreenChangeLocked(st, ns)
	}
}

func (c *Coordinator) onPauseTimeout(nodeKey string, gen uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	st, ok := c.nodes[nodeKey]
	if !ok || c.stopped || !st.paused || st.pauseGen != gen {
		return
	}
	st.paused = false
	c.armRotationTimerLocked(st, c.nodeSnapshotLocked(nodeKey))
}

func buildRotateData(currentScreen int, ns *config.NodeSnapshot) events.ScreenRotateData {
	data := events.ScreenRotateData{CurrentScreen: currentScreen, TotalScreens: 1, IntervalSeconds: 30, Widgets: make([]events.ScreenRotateWidget, 0)}
	if ns == nil {
		return data
	}
	data.IntervalSeconds = ns.Rotation.GetIntervalSeconds()
	if ns.Layout == nil {
		return data
	}
	data.TotalScreens = ns.Layout.TotalScreens
	if currentScreen < len(ns.Layout.Screens) {
		for _, pw := range ns.Layout.Screens[currentScreen].Widgets {
			data.Widgets = append(data.Widgets, events.ScreenRotateWidget{
				WidgetID:   pw.WidgetID,
				Origin:     pw.Origin,
				Dimensions: pw.Dimensions,
			})
		}
	}
	return data
}

func (c *Coordinator) publishRotateLocked(nodeKey string, data events.ScreenRotateData) {
	if c.broadcaster == nil {
		return
	}
	payload, err := json.Marshal(data)
	if err != nil {
		c.logger.Error("failed to marshal screen.rotate event", "node", nodeKey, "error", err)
		return
	}
	if nb, ok := c.broadcaster.(interface {
		PublishForNode(nodeID, eventType string, data []byte) *events.Event
	}); ok {
		nb.PublishForNode(nodeKey, events.EventScreenRotate, payload)
		return
	}
	c.broadcaster.Publish(events.EventScreenRotate, payload)
}
