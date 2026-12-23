package events

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/azylman/mirrormere/internal/config"
)

func TestHub(t *testing.T) {
	t.Parallel()
	cfg := HubConfig{RingCapacity: 10, RingTTL: 5 * time.Minute, HeartbeatInterval: 15 * time.Second, SubscriberBuffer: 4, NowFunc: func() time.Time { return time.Date(2026, 9, 25, 20, 0, 0, 0, time.UTC) }}
	cfg.ApplyDefaults()
	hub := NewHub(cfg, nil, nil)
	defer hub.Close()
	if hub.stateProvider != nil || hub.RotationCoordinator() != nil || hub.ProviderCoordinator() != nil || hub.ring == nil || hub.idGen == nil || hub.cfg.RingCapacity != 10 {
		t.Fatal("unexpected initial state")
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ch1, unsub1 := hub.Subscribe(ctx)
	ch2, unsub2 := hub.Subscribe(ctx)
	defer unsub2()
	evt := hub.Publish(EventWidgetUpdate, []byte(`{"status":"ok"}`))

	for _, ch := range []<-chan *Event{ch1, ch2} {
		select {
		case r := <-ch:
			if r.ID != evt.ID || r.Type != EventWidgetUpdate {
				t.Fatalf("unexpected event: %+v", r)
			}
		case <-time.After(time.Second):
			t.Fatal("timeout")
		}
	}
	unsub1()
	hub.Unsubscribe(99999)
	if len(hub.subscribers) != 1 {
		t.Fatalf("expected 1, got %d", len(hub.subscribers))
	}

	if replayed, found := hub.ReplaySince(hub.Publish(EventSystemStatus, []byte("{}")).ID); !found || len(replayed) != 0 {
		t.Fatalf("unexpected replay hit: (%v, %v)", replayed, found)
	}
	if batch := hub.BuildHydration(); len(batch) < 6 {
		t.Fatalf("expected >= 6, got %d", len(batch))
	}
	hub.PublishEvent(nil)
	evtBlank := &Event{Type: "test_blank"}
	hub.PublishEvent(evtBlank)
	if evtBlank.ID == "" || evtBlank.Timestamp.IsZero() {
		t.Fatal("expected populated ID")
	}

	ctxC, cancelC := context.WithCancel(context.Background())
	cancelC()
	hub.Subscribe(ctxC)
	hub.Publish(EventWidgetUpdate, []byte("{}"))
	ch, unsub3 := hub.Subscribe(context.Background())
	defer unsub3()
	hub.Close()
	hub.Close()
	hub.Subscribe(context.Background())
	if len(hub.subscribers) != 0 || (<-ch != nil) {
		t.Fatal("expected closed")
	}
	hub.Publish(EventWidgetUpdate, []byte("{}"))
}

func TestHub_SlowConsumerDrop(t *testing.T) {
	t.Parallel()
	hub := NewHub(HubConfig{SubscriberBuffer: 1}, nil, nil)
	defer hub.Close()
	ch, unsub := hub.Subscribe(context.Background())
	defer unsub()

	if (&subscriber{closed: true}).trySend(&Event{}) != sendClosed {
		t.Fatal("expected sendClosed")
	}
	hub.Publish(EventWidgetUpdate, []byte("1"))
	hub.Publish(EventWidgetUpdate, []byte("2"))
	if len(hub.subscribers) != 0 || string((<-ch).Data) != "1" || (<-ch != nil) {
		t.Fatal("expected evicted and closed")
	}
}

func TestHub_ConcurrentPublishAndSubscribe(t *testing.T) {
	t.Parallel()
	hub := NewHub(HubConfig{RingCapacity: 500, SubscriberBuffer: 100}, nil, nil)
	defer hub.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var wg, pubWg sync.WaitGroup
	for range 5 {
		ch, unsub := hub.Subscribe(ctx)
		wg.Go(func() {
			defer unsub()
			for range ch {
			}
		})
	}
	for range 5 {
		pubWg.Go(func() {
			for range 20 {
				hub.Publish(EventWidgetUpdate, []byte("{}"))
			}
		})
	}
	pubWg.Wait()
	cancel()
	hub.Close()
	wg.Wait()
}

func TestHub_PublishSyncsStateProvider(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name, eventType, payload, wantSub string
	}{
		{"screen_rotate", EventScreenRotate, `{"current_screen":1,"total_screens":2,"interval_seconds":20}`, `"current_screen":1`},
		{"audio_state", EventAudioState, `{"volume":85,"muted":true}`, `"volume":85`},
		{"video_state", EventVideoState, `{"mode":"video","primary":{"id":"cast"}}`, `"mode":"video"`},
		{"voice_state", EventVoiceState, `{"state":"thinking","transcript":"hello"}`, `"state":"thinking"`},
		{"theme_update", EventThemeUpdate, `{"theme":"night"}`, `"theme":"night"`},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			hub := NewHub(HubConfig{}, NewInMemoryStateProvider(nil), nil)
			defer hub.Close()
			hub.Publish(tc.eventType, []byte(tc.payload))
			var frames []string
			for _, evt := range hub.BuildHydration() {
				if evt.Type == tc.eventType {
					frames = append(frames, string(evt.Data))
				}
			}
			if len(frames) != 1 || !strings.Contains(frames[0], tc.wantSub) {
				t.Fatalf("hydration %s frames = %q, want one containing %q", tc.eventType, frames, tc.wantSub)
			}
		})
	}
}

func TestHub_EventMatchesNode(t *testing.T) {
	t.Parallel()
	snap := &config.Snapshot{
		Nodes: map[string]*config.NodeSnapshot{
			"landscape": {NodeID: "landscape"},
			"portrait":  {NodeID: "portrait"},
		},
	}
	tests := []struct {
		name      string
		evt       *Event
		subNodeID string
		snap      *config.Snapshot
		want      bool
	}{
		{"nil_event", nil, "", snap, false},
		{"global_widget_to_node", &Event{Type: EventWidgetUpdate, NodeID: ""}, "portrait", snap, true},
		{"global_widget_to_default", &Event{Type: EventWidgetUpdate, NodeID: ""}, "", snap, true},
		{"default_rotate_to_default", &Event{Type: EventScreenRotate, NodeID: ""}, "", snap, true},
		{"default_rotate_to_undeclared", &Event{Type: EventScreenRotate, NodeID: ""}, "kiosk-unknown", snap, true},
		{"default_rotate_excluded_from_declared", &Event{Type: EventScreenRotate, NodeID: ""}, "portrait", snap, false},
		{"node_rotate_exact_match", &Event{Type: EventScreenRotate, NodeID: "portrait"}, "portrait", snap, true},
		{"node_rotate_other_node", &Event{Type: EventScreenRotate, NodeID: "portrait"}, "landscape", snap, false},
		{"node_rotate_default_sub", &Event{Type: EventScreenRotate, NodeID: "portrait"}, "", snap, false},
		{"node_rotate_nil_snap_exact", &Event{Type: EventScreenRotate, NodeID: "portrait"}, "portrait", nil, true},
		{"node_rotate_nil_snap_other", &Event{Type: EventScreenRotate, NodeID: "portrait"}, "landscape", nil, false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if got := eventMatchesNode(tc.evt, tc.subNodeID, tc.snap); got != tc.want {
				t.Fatalf("eventMatchesNode(%+v, %q) = %v, want %v", tc.evt, tc.subNodeID, got, tc.want)
			}
		})
	}
}

func TestHub_PublishVideoStateFiltersPerNodeWithoutMutation(t *testing.T) {
	t.Parallel()
	falseVal, trueVal := false, true
	provider := NewInMemoryStateProvider(nil)
	provider.SetSnapshot(&config.Snapshot{
		Config: &config.Config{
			Display: config.DisplayConfig{
				Video: &config.DisplayVideoConfig{TemporaryStreams: &falseVal},
				Nodes: map[string]config.NodeDisplayConfig{
					"apolosign": {Video: &config.DisplayVideoConfig{TemporaryStreams: &trueVal}},
				},
			},
		},
	})
	hub := NewHub(HubConfig{SubscriberBuffer: 4}, provider, nil)
	defer hub.Close()

	cockpitCh, unsubCockpit := hub.SubscribeForNode(t.Context(), "touch-kiosk-kitchen")
	defer unsubCockpit()
	apoloCh, unsubApolo := hub.SubscribeForNode(t.Context(), "apolosign")
	defer unsubApolo()

	rawTemp := `{"mode":"video","primary":{"id":"front_door","stream_url":"http://cam","type":"webrtc","priority":"temporary"},"pip":null,"streams":[{"id":"front_door","stream_url":"http://cam","type":"webrtc","priority":"temporary"}]}`
	evt := hub.Publish(EventVideoState, []byte(rawTemp))

	cockpitEvt := <-cockpitCh
	apoloEvt := <-apoloCh
	if cockpitEvt.ID != evt.ID || cockpitEvt.Type != EventVideoState || !cockpitEvt.Timestamp.Equal(evt.Timestamp) {
		t.Fatalf("expected filtered event to preserve envelope, got %+v vs %+v", cockpitEvt, evt)
	}
	if got := string(cockpitEvt.Data); got != `{"mode":"widgets","primary":null,"pip":null}` {
		t.Fatalf("cockpit got %s, want widgets mode", got)
	}
	if got := string(apoloEvt.Data); got != rawTemp {
		t.Fatalf("apolosign got %s, want original %s", got, rawTemp)
	}
	if got := string(evt.Data); got != rawTemp {
		t.Fatalf("shared event mutated: %s", got)
	}
	if provider.GetVideoState().Mode != "video" {
		t.Fatalf("state provider videoState mutated: %+v", provider.GetVideoState())
	}
	replayed, ok := hub.ReplaySince("evt_0_000000")
	if ok || len(replayed) != 0 {
		t.Fatalf("expected miss for bogus anchor")
	}

	rawCastWithPip := `{"mode":"video","primary":{"id":"chromecast","stream_url":"http://cast","type":"webrtc","priority":"persistent"},"pip":{"id":"front_door","stream_url":"http://cam","type":"webrtc","priority":"temporary"}}`
	hub.Publish(EventVideoState, []byte(rawCastWithPip))
	cockpitPip := <-cockpitCh
	apoloPip := <-apoloCh
	if got := string(cockpitPip.Data); !strings.Contains(got, `"mode":"video"`) || !strings.Contains(got, `"id":"chromecast"`) || !strings.Contains(got, `"pip":null`) {
		t.Fatalf("cockpit cast+pip got %s", got)
	}
	if got := string(apoloPip.Data); got != rawCastWithPip {
		t.Fatalf("apolosign cast+pip got %s, want %s", got, rawCastWithPip)
	}
}
