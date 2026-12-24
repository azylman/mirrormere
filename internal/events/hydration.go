package events

import (
	"encoding/json"
	"maps"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/domain"
)

// Hydration defaults for clients that connect before the video or voice
// subsystem has reported state. They mirror video.ModeWidgets and
// voice.StateIdle, which import this package.
const (
	defaultVideoMode  = "widgets"
	defaultVoiceState = "idle"
)

type ScreenRotateWidget struct {
	WidgetID   string           `json:"widget_id"`
	Origin     [2]int           `json:"origin"`
	Dimensions domain.Dimension `json:"dimensions"`
}

type ScreenRotateData struct {
	CurrentScreen   int                  `json:"current_screen"`
	TotalScreens    int                  `json:"total_screens"`
	IntervalSeconds int                  `json:"interval_seconds"`
	Widgets         []ScreenRotateWidget `json:"widgets"`
}

type WidgetUpdateData struct {
	WidgetID  string `json:"widget_id"`
	Timestamp string `json:"timestamp"`
	State     string `json:"state"`
	Data      any    `json:"data"`
}

type HeaderWeather struct {
	Temperature float64 `json:"temperature"`
	Units       string  `json:"units"`
	WeatherCode int     `json:"weather_code"`
	Icon        string  `json:"icon"`
	Condition   string  `json:"condition,omitempty"`
	Location    string  `json:"location,omitempty"`
}

type HeaderUpdateData struct {
	Timestamp string         `json:"timestamp"`
	Timezone  string         `json:"timezone"`
	Weather   *HeaderWeather `json:"weather,omitempty"`
}

type VideoStateData struct {
	Mode    string `json:"mode"`
	Primary any    `json:"primary"`
	Pip     any    `json:"pip"`
	Streams any    `json:"streams,omitempty"`
}

type AudioStateData struct {
	Volume int  `json:"volume"`
	Muted  bool `json:"muted"`
}

type VoiceStateData struct {
	State      string  `json:"state"`
	Transcript *string `json:"transcript"`
	Reply      *string `json:"reply"`
	TTSEngine  *string `json:"tts_engine"`
	Status     *string `json:"status"`
}

type ThemeUpdateData struct {
	Theme string `json:"theme"`
}

type SystemStatusData struct {
	Online       bool              `json:"online"`
	Time         string            `json:"time"`
	ConfigStatus string            `json:"config_status"`
	ConfigError  *string           `json:"config_error"`
	Providers    map[string]string `json:"providers,omitempty"`
	BootID       string            `json:"boot_id,omitempty"`
}

type StateProvider interface {
	CurrentSnapshot() *config.Snapshot
	CurrentStatus() config.Status
	GetWidgetState(widgetID string) (data any, state string, timestamp string, ok bool)
	GetHeaderWeather() (*HeaderWeather, bool)
	GetVideoState() *VideoStateData
	GetAudioState() *AudioStateData
	GetVoiceState() *VoiceStateData
	GetTheme() string
	GetProvidersStatus() map[string]string
	GetScreenRotateData() *ScreenRotateData
	BootID() string
}

type widgetStateEntry struct {
	data      any
	state     string
	timestamp string
}

type InMemoryStateProvider struct {
	mu               sync.RWMutex
	mgr              *config.Manager
	snapshot         *config.Snapshot
	status           *config.Status
	widgetStates     map[string]widgetStateEntry
	weather          *HeaderWeather
	videoState       *VideoStateData
	audioState       *AudioStateData
	voiceState       *VoiceStateData
	theme            string
	providers        map[string]string
	screenRotate     *ScreenRotateData
	nodeScreenRotate map[string]*ScreenRotateData
	bootID           string
}

func NewInMemoryStateProvider(mgr *config.Manager) *InMemoryStateProvider {
	return &InMemoryStateProvider{
		mgr:              mgr,
		bootID:           strconv.FormatInt(time.Now().UnixNano(), 10),
		widgetStates:     make(map[string]widgetStateEntry),
		providers:        make(map[string]string),
		nodeScreenRotate: make(map[string]*ScreenRotateData),
		theme:            config.ThemeModeDay,
		videoState:       &VideoStateData{Mode: defaultVideoMode},
		audioState:       &AudioStateData{Volume: 75},
		voiceState:       &VoiceStateData{State: defaultVoiceState},
	}
}

func (p *InMemoryStateProvider) SetSnapshot(snap *config.Snapshot) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.snapshot = snap
}

func (p *InMemoryStateProvider) CurrentSnapshot() *config.Snapshot {
	p.mu.RLock()
	defer p.mu.RUnlock()
	if p.mgr != nil {
		return p.mgr.CurrentSnapshot()
	}
	return p.snapshot
}

func (p *InMemoryStateProvider) SetStatus(status config.Status) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.status = &status
}

func (p *InMemoryStateProvider) CurrentStatus() config.Status {
	p.mu.RLock()
	defer p.mu.RUnlock()
	if p.mgr != nil {
		return p.mgr.Status()
	}
	if p.status != nil {
		return *p.status
	}
	return config.Status{ConfigStatus: config.ConfigStatusOK}
}

func (p *InMemoryStateProvider) SetWidgetState(widgetID string, data any, state string, timestamp ...string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	var ts string
	if len(timestamp) > 0 {
		ts = timestamp[0]
	}
	p.widgetStates[widgetID] = widgetStateEntry{data: data, state: state, timestamp: ts}
}

func (p *InMemoryStateProvider) GetWidgetState(widgetID string) (any, string, string, bool) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	entry, ok := p.widgetStates[widgetID]
	if !ok {
		return nil, "", "", false
	}
	return entry.data, entry.state, entry.timestamp, true
}

func (p *InMemoryStateProvider) GetWidgetTimestamp(widgetID string) (string, bool) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	entry, ok := p.widgetStates[widgetID]
	if !ok || entry.timestamp == "" {
		return "", false
	}
	return entry.timestamp, true
}

func (p *InMemoryStateProvider) SetHeaderWeather(weather *HeaderWeather) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.weather = weather
}

func (p *InMemoryStateProvider) GetHeaderWeather() (*HeaderWeather, bool) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.weather, p.weather != nil
}

func (p *InMemoryStateProvider) SetVideoState(state *VideoStateData) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.videoState = state
}

func (p *InMemoryStateProvider) GetVideoState() *VideoStateData {
	p.mu.RLock()
	defer p.mu.RUnlock()
	if p.videoState != nil {
		return p.videoState
	}
	return &VideoStateData{Mode: defaultVideoMode}
}

func (p *InMemoryStateProvider) SetAudioState(state *AudioStateData) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.audioState = state
}

func (p *InMemoryStateProvider) GetAudioState() *AudioStateData {
	p.mu.RLock()
	defer p.mu.RUnlock()
	if p.audioState != nil {
		return p.audioState
	}
	return &AudioStateData{Volume: 75}
}

func (p *InMemoryStateProvider) SetVoiceState(state *VoiceStateData) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.voiceState = state
}

func (p *InMemoryStateProvider) GetVoiceState() *VoiceStateData {
	p.mu.RLock()
	defer p.mu.RUnlock()
	if p.voiceState != nil {
		return p.voiceState
	}
	return &VoiceStateData{State: defaultVoiceState}
}

func (p *InMemoryStateProvider) SetTheme(theme string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.theme = theme
}

func (p *InMemoryStateProvider) GetTheme() string {
	p.mu.RLock()
	defer p.mu.RUnlock()
	if p.theme != "" {
		return p.theme
	}
	return config.ThemeModeDay
}

func (p *InMemoryStateProvider) SetProvidersStatus(providers map[string]string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.providers = providers
}

func (p *InMemoryStateProvider) GetProvidersStatus() map[string]string {
	p.mu.RLock()
	defer p.mu.RUnlock()
	if len(p.providers) == 0 {
		return nil
	}
	copied := make(map[string]string, len(p.providers))
	maps.Copy(copied, p.providers)
	return copied
}

func cloneScreenRotateData(data *ScreenRotateData) *ScreenRotateData {
	if data == nil {
		return nil
	}
	cp := *data
	cp.Widgets = slices.Clone(data.Widgets)
	return &cp
}

func (p *InMemoryStateProvider) SetScreenRotateData(data *ScreenRotateData) {
	p.SetScreenRotateDataForNode("", data)
}

func (p *InMemoryStateProvider) SetScreenRotateDataForNode(nodeID string, data *ScreenRotateData) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if nodeID == "" {
		p.screenRotate = cloneScreenRotateData(data)
		return
	}
	if p.nodeScreenRotate == nil {
		p.nodeScreenRotate = make(map[string]*ScreenRotateData)
	}
	if data == nil {
		delete(p.nodeScreenRotate, nodeID)
		return
	}
	p.nodeScreenRotate[nodeID] = cloneScreenRotateData(data)
}

func (p *InMemoryStateProvider) GetScreenRotateData() *ScreenRotateData {
	return p.GetScreenRotateDataForNode("")
}

func (p *InMemoryStateProvider) GetScreenRotateDataForNode(nodeID string) *ScreenRotateData {
	p.mu.RLock()
	defer p.mu.RUnlock()
	if nodeID == "" {
		return cloneScreenRotateData(p.screenRotate)
	}
	return cloneScreenRotateData(p.nodeScreenRotate[nodeID])
}

func (p *InMemoryStateProvider) BootID() string { return p.bootID }

func appendHydrationEventForNode(events []*Event, idGen *IDGenerator, now time.Time, nodeID, eventType string, payload any) []*Event {
	data, err := json.Marshal(payload)
	if err != nil {
		return events
	}
	return append(events, &Event{ID: idGen.Next(now), Type: eventType, Data: data, Timestamp: now, NodeID: nodeID})
}

func appendHydrationEvent(events []*Event, idGen *IDGenerator, now time.Time, eventType string, payload any) []*Event {
	return appendHydrationEventForNode(events, idGen, now, "", eventType, payload)
}

func buildScreenRotateFromNode(ns *config.NodeSnapshot) ScreenRotateData {
	rd := ScreenRotateData{TotalScreens: 1, IntervalSeconds: 30, Widgets: []ScreenRotateWidget{}}
	if ns == nil {
		return rd
	}
	rd.IntervalSeconds = ns.Rotation.GetIntervalSeconds()
	if ns.Layout == nil || len(ns.Layout.Screens) == 0 {
		return rd
	}
	rd.TotalScreens = ns.Layout.TotalScreens
	for _, pw := range ns.Layout.Screens[0].Widgets {
		rd.Widgets = append(rd.Widgets, ScreenRotateWidget{WidgetID: pw.WidgetID, Origin: pw.Origin, Dimensions: pw.Dimensions})
	}
	return rd
}

func buildSystemStatusData(provider StateProvider, status config.Status, nowStr string) SystemStatusData {
	configStatus := string(status.ConfigStatus)
	if configStatus == "" {
		configStatus = "ok"
	}
	var providers map[string]string
	var bootID string
	if provider != nil {
		providers = provider.GetProvidersStatus()
		bootID = provider.BootID()
	}
	return SystemStatusData{
		Online:       true,
		Time:         nowStr,
		ConfigStatus: configStatus,
		ConfigError:  status.ConfigError,
		Providers:    providers,
		BootID:       bootID,
	}
}

func buildWidgetUpdatePayload(provider StateProvider, widgetID, nowStr string) WidgetUpdateData {
	payload := WidgetUpdateData{WidgetID: widgetID, Timestamp: nowStr, State: "healthy", Data: map[string]any{}}
	if provider == nil {
		return payload
	}
	if d, s, ts, ok := provider.GetWidgetState(widgetID); ok {
		if d != nil {
			payload.Data = d
		}
		if s != "" {
			payload.State = s
		}
		if ts != "" {
			payload.Timestamp = ts
		}
	}
	if tsP, ok := provider.(interface {
		GetWidgetTimestamp(widgetID string) (string, bool)
	}); ok {
		if ts, ok := tsP.GetWidgetTimestamp(widgetID); ok && ts != "" {
			payload.Timestamp = ts
		}
	}
	return payload
}

func appendWidgetHydrationEventsForNode(events []*Event, ns *config.NodeSnapshot, provider StateProvider, idGen *IDGenerator, now time.Time, nowStr string) []*Event {
	if ns == nil {
		return events
	}
	for _, w := range ns.Widgets {
		payload := buildWidgetUpdatePayload(provider, w.ID, nowStr)
		events = appendHydrationEvent(events, idGen, now, EventWidgetUpdate, payload)
	}
	return events
}

// subsystemHydrationState is the per-subsystem snapshot replayed to a newly
// connected client, with defaults filled in for anything the provider lacks.
type subsystemHydrationState struct {
	weather  *HeaderWeather
	timezone string
	video    *VideoStateData
	audio    *AudioStateData
	voice    *VoiceStateData
	status   config.Status
	theme    string
}

func resolveSubsystemHydrationState(provider StateProvider, snap *config.Snapshot) subsystemHydrationState {
	st := subsystemHydrationState{
		timezone: "UTC",
		video:    &VideoStateData{Mode: defaultVideoMode},
		audio:    &AudioStateData{Volume: 75},
		voice:    &VoiceStateData{State: defaultVoiceState},
		theme:    config.ThemeModeDay,
	}

	if provider == nil {
		return st
	}

	if w, ok := provider.GetHeaderWeather(); ok {
		st.weather = w
	}
	if snap != nil && snap.Config != nil && snap.Config.Timezone != "" {
		st.timezone = snap.Config.Timezone
	}
	if v := provider.GetVideoState(); v != nil {
		st.video = v
	}
	if a := provider.GetAudioState(); a != nil {
		st.audio = a
	}
	if v := provider.GetVoiceState(); v != nil {
		st.voice = v
	}
	if t := provider.GetTheme(); t != "" {
		st.theme = t
	}
	st.status = provider.CurrentStatus()

	return st
}

func resolveScreenRotateForHydration(provider StateProvider, ns *config.NodeSnapshot, effectiveKey string) ScreenRotateData {
	rotateData := buildScreenRotateFromNode(ns)
	if provider == nil {
		return rotateData
	}
	if effectiveKey != "" {
		if nrp, ok := provider.(interface {
			GetScreenRotateDataForNode(nodeID string) *ScreenRotateData
		}); ok {
			if rd := nrp.GetScreenRotateDataForNode(effectiveKey); rd != nil {
				return *rd
			}
		}
		return rotateData
	}
	if rd := provider.GetScreenRotateData(); rd != nil {
		return *rd
	}
	return rotateData
}

func BuildHydrationBatch(provider StateProvider, idGen *IDGenerator, now time.Time) []*Event {
	return BuildHydrationBatchForNode(provider, idGen, now, "")
}

func BuildHydrationBatchForNode(provider StateProvider, idGen *IDGenerator, now time.Time, nodeID string) []*Event {
	events := make([]*Event, 0, 8)
	nowStr := now.UTC().Format(time.RFC3339)
	var snap *config.Snapshot
	if provider != nil {
		snap = provider.CurrentSnapshot()
	}
	effectiveKey := effectiveNodeKey(nodeID, snap)
	ns := snap.ResolveNode(nodeID)

	rotateData := resolveScreenRotateForHydration(provider, ns, effectiveKey)
	events = appendHydrationEventForNode(events, idGen, now, effectiveKey, EventScreenRotate, rotateData)

	events = appendWidgetHydrationEventsForNode(events, ns, provider, idGen, now, nowStr)

	st := resolveSubsystemHydrationState(provider, snap)

	events = appendHydrationEvent(events, idGen, now, EventHeaderUpdate, HeaderUpdateData{Timestamp: nowStr, Timezone: st.timezone, Weather: st.weather})
	events = appendHydrationEvent(events, idGen, now, EventVideoState, filterVideoStateForNode(st.video, nodeID, snap))
	events = appendHydrationEvent(events, idGen, now, EventAudioState, st.audio)
	events = appendHydrationEvent(events, idGen, now, EventVoiceState, st.voice)
	events = appendHydrationEvent(events, idGen, now, EventSystemStatus, buildSystemStatusData(provider, st.status, nowStr))
	events = appendHydrationEvent(events, idGen, now, EventThemeUpdate, ThemeUpdateData{Theme: st.theme})
	return events
}

func resolveVideoPolicyForNode(snap *config.Snapshot, nodeID string) *config.DisplayVideoConfig {
	if snap == nil || snap.Config == nil {
		return nil
	}
	return snap.Config.Display.ResolveVideoForNode(nodeID)
}

func streamPriority(stream any) string {
	if m, ok := stream.(map[string]any); ok {
		if p, pOK := m["priority"].(string); pOK && p != "" {
			return p
		}
	}
	return "persistent"
}

func streamAllowedByPolicy(stream any, allowTemp, allowPersist bool) bool {
	if stream == nil {
		return false
	}
	if streamPriority(stream) == "temporary" {
		return allowTemp
	}
	return allowPersist
}

func stampStreamVolumeScale(stream any, policy *config.DisplayVideoConfig) {
	if !policy.HasVolumeScaling() {
		return
	}
	m, ok := stream.(map[string]any)
	if !ok || m == nil {
		return
	}
	var id string
	if s, idOK := m["id"].(string); idOK {
		id = s
	}
	scale := policy.ResolveVolumeScale(id, streamPriority(m))
	if scale != 1.0 {
		m["volume_scale"] = scale
	} else {
		delete(m, "volume_scale")
	}
}

func filterDecodedVideoState(state *VideoStateData, allowTemp, allowPersist bool, policy *config.DisplayVideoConfig) {
	if !streamAllowedByPolicy(state.Primary, allowTemp, allowPersist) {
		state.Primary = nil
	} else {
		stampStreamVolumeScale(state.Primary, policy)
	}
	if !streamAllowedByPolicy(state.Pip, allowTemp, allowPersist) {
		state.Pip = nil
	} else {
		stampStreamVolumeScale(state.Pip, policy)
	}
	if rawStreams, ok := state.Streams.([]any); ok {
		kept := make([]any, 0, len(rawStreams))
		for _, s := range rawStreams {
			if streamAllowedByPolicy(s, allowTemp, allowPersist) {
				stampStreamVolumeScale(s, policy)
				kept = append(kept, s)
			}
		}
		if len(kept) > 0 {
			state.Streams = kept
		} else {
			state.Streams = nil
		}
	} else {
		state.Streams = nil
	}

	if state.Primary == nil && state.Pip != nil {
		state.Primary = state.Pip
		state.Pip = nil
	}
	var streamsLen int
	if kept, ok := state.Streams.([]any); ok {
		streamsLen = len(kept)
		if state.Primary == nil && streamsLen > 0 {
			state.Primary = kept[0]
		}
	}
	if state.Primary == nil && state.Pip == nil && streamsLen == 0 {
		state.Mode = defaultVideoMode
		state.Streams = nil
	} else {
		state.Mode = "video"
	}
}

func filterVideoStateForNode(state *VideoStateData, nodeID string, snap *config.Snapshot) *VideoStateData {
	policy := resolveVideoPolicyForNode(snap, nodeID)
	allowTemp := policy.AllowsTemporaryStreams()
	allowPersist := policy.AllowsPersistentStreams()
	if allowTemp && allowPersist && !policy.HasVolumeScaling() {
		return state
	}
	raw, err := json.Marshal(state)
	if err != nil {
		return state
	}
	var decoded VideoStateData
	if err := json.Unmarshal(raw, &decoded); err != nil {
		return state
	}
	filterDecodedVideoState(&decoded, allowTemp, allowPersist, policy)
	return &decoded
}

func filterVideoStateEventForNode(evt *Event, nodeID string, snap *config.Snapshot) *Event {
	if evt.Type != EventVideoState {
		return evt
	}
	policy := resolveVideoPolicyForNode(snap, nodeID)
	allowTemp := policy.AllowsTemporaryStreams()
	allowPersist := policy.AllowsPersistentStreams()
	if allowTemp && allowPersist && !policy.HasVolumeScaling() {
		return evt
	}
	var state VideoStateData
	if err := json.Unmarshal(evt.Data, &state); err != nil {
		return evt
	}
	filterDecodedVideoState(&state, allowTemp, allowPersist, policy)
	data, err := json.Marshal(state)
	if err != nil {
		return evt
	}
	return &Event{
		ID:        evt.ID,
		Type:      evt.Type,
		Data:      data,
		Timestamp: evt.Timestamp,
		NodeID:    evt.NodeID,
	}
}
