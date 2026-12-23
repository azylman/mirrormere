package voice

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/azylman/mirrormere/internal/chatlog"
	"github.com/azylman/mirrormere/internal/config"
)

type recordingTTS struct {
	mu    sync.Mutex
	texts []string
}

func (r *recordingTTS) Synthesize(_ context.Context, text string, onChunk func(TTSAudioChunk) error) error {
	r.mu.Lock()
	r.texts = append(r.texts, text)
	r.mu.Unlock()
	return onChunk(TTSAudioChunk{Data: make([]byte, 9600), Format: "pcm", SampleRate: 24000, Channels: 1})
}

type fastPathHarness struct {
	hub    *Hub
	brain  *mockBrain
	store  *chatlog.Store
	tts    *recordingTTS
	events []recordedEvent
}

func newFastPathHarness(t *testing.T, fp *config.FastPathConfig) *fastPathHarness {
	t.Helper()
	h := &fastPathHarness{brain: &mockBrain{reply: "brain answer"}, store: chatlog.NewStore(), tts: &recordingTTS{}}
	h.hub = NewHub(&config.VoiceHubConfig{Enabled: true, FastPath: fp}, NewCoordinator(nil),
		WithSTTClient(&mockSTT{text: "pause the music"}), WithBrainClient(h.brain),
		WithTTSClient(h.tts), WithSpeakerIdentifier(fixedSpeaker{name: "sam"}), WithChatLog(h.store, nil))
	return h
}

func (h *fastPathHarness) turn() ([]string, error) {
	err := h.hub.Interact(context.Background(), bytes.NewReader(makeValidWAV(1600)), "kitchen-ear", "turn-1", func(ev string, d any) error {
		h.events = append(h.events, recordedEvent{Event: ev, Data: d})
		return nil
	}, EdgeTimings{})
	var chat []string
	for _, m := range h.store.Messages(func(k string) bool { return k == chatlog.NodeKey("kitchen-ear") }) {
		if m.Role == chatlog.RoleAgent {
			chat = append(chat, m.Text)
		}
	}
	return chat, err
}

func sseHandler(events ...string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		for i := 0; i+1 < len(events); i += 2 {
			_, _ = w.Write([]byte("event: " + events[i] + "\ndata: " + events[i+1] + "\n\n"))
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
		}
	}
}

func statusHandler(code int, ct, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		if ct != "" {
			w.Header().Set("Content-Type", ct)
		}
		w.WriteHeader(code)
		_, _ = w.Write([]byte(body))
	}
}

func TestFastPath_Outcomes(t *testing.T) {
	t.Parallel()
	streamH := func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("Decode error: %v", err)
		}
		if r.Method != http.MethodPost || body["text"] != "pause the music" || body["speaker"] != "sam" || body["node"] != "kitchen-ear" || body["turn_id"] != "turn-1" || body["tts"] != "none" {
			t.Errorf("unexpected req: %+v", body)
		}
		sseHandler("turn", `{"turn_id":"turn-1"}`, "sentence", `{"text":"Paused."}`, "sentence", `{"text":"Anything else?"}`, "reply", `{"reply":"Paused. Anything else?"}`, "done", `{}`)(w, r)
	}
	abortH := func(w http.ResponseWriter, r *http.Request) {
		sseHandler("sentence", `{"text":"Paused."}`)(w, r)
		panic(http.ErrAbortHandler)
	}
	slowH := func(_ http.ResponseWriter, r *http.Request) {
		tm := time.NewTimer(150 * time.Millisecond)
		defer tm.Stop()
		select {
		case <-tm.C:
		case <-r.Context().Done():
		}
	}
	bAns := []string{"brain answer"}
	for _, tc := range []struct {
		name                 string
		handler              http.HandlerFunc
		timeout              time.Duration
		wantBrain            bool
		wantSpoken, wantChat []string
	}{
		{"streamed", streamH, time.Second, false, []string{"Paused.", "Anything else?"}, []string{"Paused. Anything else?"}},
		{"abort", abortH, time.Second, false, []string{"Paused."}, []string{"Paused."}},
		{"reply_only", sseHandler("reply", `{"reply":"It is 3 PM."}`, "done", `{}`), time.Second, false, []string{"It is 3 PM."}, []string{"It is 3 PM."}},
		{"204_no_match", statusHandler(http.StatusNoContent, "", ""), time.Second, true, bAns, bAns},
		{"500_error", statusHandler(http.StatusInternalServerError, "", "boom"), time.Second, true, bAns, bAns},
		{"404_not_found", statusHandler(http.StatusNotFound, "", ""), time.Second, true, bAns, bAns},
		{"not_sse", statusHandler(http.StatusOK, "application/json", `{"reply":"json"}`), time.Second, true, bAns, bAns},
		{"empty_stream", sseHandler("turn", `{}`, "done", `{}`), time.Second, true, bAns, bAns},
		{"malformed_stream", statusHandler(http.StatusOK, "text/event-stream", "event: sentence\ndata: {bad\n\n"), time.Second, true, bAns, bAns},
		{"timeout", slowH, 50 * time.Millisecond, true, bAns, bAns},
		{"connection_error", nil, time.Second, true, bAns, bAns},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			h := newFastPathHarness(t, nil)
			url := "http://127.0.0.1:1"
			if tc.handler != nil {
				srv := httptest.NewServer(tc.handler)
				defer srv.Close()
				url = srv.URL
			}
			h.hub.fastPath = NewDefaultFastPathClient(url, tc.timeout)
			chat, err := h.turn()
			if err != nil || (h.brain.calledWith != "") != tc.wantBrain || !slices.Equal(h.tts.texts, tc.wantSpoken) || !slices.Equal(chat, tc.wantChat) {
				t.Fatalf("err=%v brain=%q spoken=%v chat=%v", err, h.brain.calledWith, h.tts.texts, chat)
			}
			if names := eventNames(h.events); len(names) == 0 || names[len(names)-1] != "done" || !slices.Contains(names, "reply") || !slices.Contains(names, "audio_chunk") {
				t.Errorf("events: %v", names)
			}
		})
	}
}

type streamingBrainStub struct{ called bool }

func (s *streamingBrainStub) AskStreaming(_ context.Context, _ AskRequest, _ func(string), onAudio func(BrainAudioChunk)) (string, error) {
	s.called = true
	onAudio(BrainAudioChunk{Text: "From the brain."})
	return "From the brain.", nil
}

type stubFastPath struct{ res FastPathResult }

func (s stubFastPath) Try(context.Context, AskRequest, func(BrainAudioChunk)) FastPathResult {
	return s.res
}

func assertBrainStageSeconds(t *testing.T) {
	t.Helper()
	d0, ok0 := brainStageSeconds(nil, 2*time.Second)
	d1, ok1 := brainStageSeconds(&fastPathBrain{elapsed: 500 * time.Millisecond}, 2*time.Second)
	d2, ok2 := brainStageSeconds(&fastPathBrain{elapsed: 500 * time.Millisecond}, 100*time.Millisecond)
	_, okHit := brainStageSeconds(&fastPathBrain{handled: true, elapsed: 40 * time.Millisecond}, 50*time.Millisecond)
	if !ok0 || d0 != 2 || !ok1 || d1 != 1.5 || !ok2 || d2 != 0 || okHit {
		t.Fatalf("brainStageSeconds failed: (%v,%v) (%v,%v) (%v,%v) hit=%v", d0, ok0, d1, ok1, d2, ok2, okHit)
	}
}

func TestFastPath_ConfigAndBrainIntegration(t *testing.T) {
	t.Parallel()
	for _, cfg := range []*config.FastPathConfig{nil, {URL: "  "}} {
		h := newFastPathHarness(t, cfg)
		if _, err := h.turn(); h.hub.fastPath != nil || err != nil || h.brain.calledWith == "" {
			t.Fatalf("unset fastPath failed: %+v err=%v", cfg, err)
		}
	}
	ms := 250
	h := newFastPathHarness(t, &config.FastPathConfig{URL: "http://127.0.0.1:1/intent", TimeoutMS: &ms})
	c, ok := h.hub.fastPath.(*DefaultFastPathClient)
	if _, err := h.turn(); !ok || c.timeout != 250*time.Millisecond || c.url != "http://127.0.0.1:1/intent" || err != nil || h.brain.calledWith == "" {
		t.Fatalf("configured fastPath failed: %+v err=%v", h.hub.fastPath, err)
	}

	brain, tts := &streamingBrainStub{}, &recordingTTS{}
	hub := NewHub(&config.VoiceHubConfig{Enabled: true}, NewCoordinator(nil),
		WithSTTClient(&mockSTT{text: "tell me a story"}), WithBrainClient(brain), WithTTSClient(tts),
		WithFastPathClient(stubFastPath{res: FastPathResult{Outcome: fastPathMiss, Reason: "no_match"}}))
	if err := hub.Interact(context.Background(), bytes.NewReader(makeValidWAV(1600)), "kitchen-ear", "s", func(string, any) error { return nil }, EdgeTimings{}); err != nil || !brain.called || !slices.Equal(tts.texts, []string{"From the brain."}) {
		t.Fatalf("miss streaming brain: err=%v spoken=%v", err, tts.texts)
	}
	if _, err := (&fastPathBrain{fp: stubFastPath{res: FastPathResult{Outcome: fastPathMiss}}, metrics: DefaultMetrics()}).AskStreaming(context.Background(), AskRequest{}, nil, nil); err == nil {
		t.Error("expected nil brain error on miss")
	}

	assertBrainStageSeconds(t)
}

func fastPathStageCount(t *testing.T, reg *prometheus.Registry, nodeID, status string) uint64 {
	t.Helper()
	mfs, err := reg.Gather()
	if err != nil {
		t.Fatalf("Gather error: %v", err)
	}
	for _, mf := range mfs {
		if mf.GetName() != "mirrormere_voice_stage_duration_seconds" {
			continue
		}
		for _, m := range mf.GetMetric() {
			var gotNode, gotStage, gotStatus string
			for _, lp := range m.GetLabel() {
				switch lp.GetName() {
				case "node_id":
					gotNode = lp.GetValue()
				case "stage":
					gotStage = lp.GetValue()
				case "status":
					gotStatus = lp.GetValue()
				}
			}
			if gotNode == nodeID && gotStage == "fast_path" && gotStatus == status {
				return m.GetHistogram().GetSampleCount()
			}
		}
	}
	return 0
}

func TestStripWakeWordPrefix(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		in   string
		want string
	}{
		{"ariel_period", "Ariel. Turn on the kitchen lights", "Turn on the kitchen lights"},
		{"hey_aerial_comma", "Hey Aerial, what time is it?", "what time is it?"},
		{"hey_ariel_colon", "hey ariel: pause the music", "pause the music"},
		{"hey_comma_aerial", "Hey, Aerial, dim the bedroom", "dim the bedroom"},
		{"aerial_bang", "AERIAL! turn off the lamps", "turn off the lamps"},
		{"ariel_dash", "Ariel - play jazz", "play jazz"},
		{"ariel_em_dash", "Ariel — play jazz", "play jazz"},
		{"multi_punct", "Hey Aerial,... lights on", "lights on"},
		{"only_ariel_period", "Ariel.", ""},
		{"only_hey_aerial_comma", "Hey Aerial, ", ""},
		{"only_aerial", "aerial", ""},
		{"whitespace_only", "   ", ""},
		{"word_boundary_plural", "aerials are cool", "aerials are cool"},
		{"word_boundary_possessive", "Ariel's lights", "Ariel's lights"},
		{"no_prefix", "turn on the kitchen lights", "turn on the kitchen lights"},
		{"trim_plain", "  pause the music  ", "pause the music"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if got := stripWakeWordPrefix(tc.in); got != tc.want {
				t.Fatalf("stripWakeWordPrefix(%q) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}

func TestFastPath_EmptyAfterStripSkipsIntent(t *testing.T) {
	t.Parallel()
	var intentCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		intentCalls.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(srv.Close)

	client := NewDefaultFastPathClient(srv.URL, time.Second)
	for _, tc := range []struct {
		name   string
		prompt string
	}{
		{"ariel_period", "Ariel."},
		{"hey_aerial_comma", "Hey Aerial, "},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			res := client.Try(context.Background(), AskRequest{Prompt: tc.prompt, NodeID: "kitchen-ear", SessionID: "t1"}, nil)
			if res.Handled || res.Outcome != fastPathMiss || res.Reason != "empty_prompt" {
				t.Fatalf("Try(%q) = %+v, want miss empty_prompt", tc.prompt, res)
			}
			reg := prometheus.NewRegistry()
			brain := &streamingBrainStub{}
			fpb := &fastPathBrain{inner: brain, fp: client, metrics: newMetrics(reg), nodeID: "kitchen-ear"}
			var chunks []string
			reply, err := fpb.AskStreaming(context.Background(), AskRequest{Prompt: tc.prompt, NodeID: "kitchen-ear", SessionID: "t1"}, nil, func(c BrainAudioChunk) {
				chunks = append(chunks, c.Text)
			})
			if err != nil || reply != "From the brain." || !brain.called || fpb.handled {
				t.Fatalf("AskStreaming(%q): err=%v reply=%q brain=%v handled=%v", tc.prompt, err, reply, brain.called, fpb.handled)
			}
			if !slices.Equal(chunks, []string{"From the brain."}) {
				t.Fatalf("chunks=%v", chunks)
			}
			if got := fastPathStageCount(t, reg, "kitchen-ear", fastPathMiss); got != 1 {
				t.Fatalf("miss metric count = %d, want 1", got)
			}
		})
	}
	t.Cleanup(func() {
		if calls := intentCalls.Load(); calls != 0 {
			t.Errorf("expected 0 intent HTTP calls, got %d", calls)
		}
	})
}

func TestFastPath_LocalClockAndDateHits(t *testing.T) {
	t.Parallel()
	var intentCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		intentCalls.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(srv.Close)

	pst := time.FixedZone("PST", -8*3600)
	// 2026-12-23T06:05:00Z is Tuesday 2026-12-22 10:05 PM in PST (both time and date differ from UTC).
	fixed := time.Date(2026, time.December, 23, 6, 5, 0, 0, time.UTC).In(pst)
	wantTime := "It's 10:05 PM."
	wantDate := "Today is Tuesday, December 22, 2026."

	tests := []struct {
		name   string
		prompt string
		want   string
	}{
		{"what_time", "what time is it", wantTime},
		{"what_time_wake_punct", "Hey Aerial, what time is it?", wantTime},
		{"whats_the_time", "Ariel. What\u2019s the time?!", wantTime},
		{"what_is_the_time", "  what is  the   time.  ", wantTime},
		{"current_time", "What's the current time?", wantTime},
		{"what_day", "what day is it", wantDate},
		{"what_day_wake", "Hey Ariel, what day is it today?", wantDate},
		{"whats_todays_date", "what's today's date?", wantDate},
		{"what_is_the_date", "Aerial: What is the date?!", wantDate},
		{"todays_date", "today's date", wantDate},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			reg := prometheus.NewRegistry()
			brain := &streamingBrainStub{}
			fpb := &fastPathBrain{
				inner:   brain,
				fp:      NewDefaultFastPathClient(srv.URL, time.Second),
				metrics: newMetrics(reg),
				nodeID:  "kitchen-ear",
				now:     func() time.Time { return fixed },
			}
			var chunks []string
			reply, err := fpb.AskStreaming(context.Background(), AskRequest{Prompt: tc.prompt, NodeID: "kitchen-ear", SessionID: "t1"}, nil, func(c BrainAudioChunk) {
				chunks = append(chunks, c.Text)
			})
			if err != nil || reply != tc.want || !fpb.handled || brain.called {
				t.Fatalf("AskStreaming(%q): err=%v reply=%q handled=%v brain=%v", tc.prompt, err, reply, fpb.handled, brain.called)
			}
			if !slices.Equal(chunks, []string{tc.want}) {
				t.Fatalf("chunks=%v, want [%q]", chunks, tc.want)
			}
			if got := fastPathStageCount(t, reg, "kitchen-ear", fastPathHit); got != 1 {
				t.Fatalf("hit metric count = %d, want 1", got)
			}
		})
	}
	t.Cleanup(func() {
		if calls := intentCalls.Load(); calls != 0 {
			t.Errorf("expected 0 intent HTTP calls, got %d", calls)
		}
	})
}

func TestFastPath_LocalClockNilNowFallsThrough(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name           string
		prompt         string
		wantIntentText string
	}{
		{"time_query", "Hey Aerial, what time is it?", "what time is it?"},
		{"date_query", "what day is it?", "what day is it?"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var intentCalls atomic.Int32
			var gotText string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				intentCalls.Add(1)
				var body map[string]string
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Errorf("Decode error: %v", err)
				}
				gotText = body["text"]
				w.WriteHeader(http.StatusNoContent)
			}))
			defer srv.Close()

			reg := prometheus.NewRegistry()
			brain := &streamingBrainStub{}
			fpb := &fastPathBrain{
				inner:   brain,
				fp:      NewDefaultFastPathClient(srv.URL, time.Second),
				metrics: newMetrics(reg),
				nodeID:  "kitchen-ear",
			}
			var chunks []string
			reply, err := fpb.AskStreaming(context.Background(), AskRequest{Prompt: tc.prompt, NodeID: "kitchen-ear", SessionID: "t1"}, nil, func(c BrainAudioChunk) {
				chunks = append(chunks, c.Text)
			})
			if err != nil || reply != "From the brain." || !brain.called || fpb.handled {
				t.Fatalf("AskStreaming(%q): err=%v reply=%q brain=%v handled=%v", tc.prompt, err, reply, brain.called, fpb.handled)
			}
			if !slices.Equal(chunks, []string{"From the brain."}) {
				t.Fatalf("chunks=%v", chunks)
			}
			if intentCalls.Load() != 1 || gotText != tc.wantIntentText {
				t.Fatalf("intentCalls=%d gotText=%q want=%q", intentCalls.Load(), gotText, tc.wantIntentText)
			}
			if got := fastPathStageCount(t, reg, "kitchen-ear", fastPathMiss); got != 1 {
				t.Fatalf("miss metric count = %d, want 1", got)
			}
		})
	}
}

func TestFastPath_HubWithNowFuncUsesHouseholdLocation(t *testing.T) {
	t.Parallel()
	var intentCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		intentCalls.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer srv.Close()

	pst := time.FixedZone("PST", -8*3600)
	fixed := time.Date(2026, time.December, 23, 6, 5, 0, 0, time.UTC).In(pst)
	brain, tts := &mockBrain{reply: "brain answer"}, &recordingTTS{}
	hub := NewHub(&config.VoiceHubConfig{Enabled: true}, NewCoordinator(nil),
		WithSTTClient(&mockSTT{text: "Hey Aerial, what time is it?"}),
		WithBrainClient(brain),
		WithTTSClient(tts),
		WithFastPathClient(NewDefaultFastPathClient(srv.URL, time.Second)),
		WithNowFunc(func() time.Time { return fixed }),
	)
	err := hub.Interact(context.Background(), bytes.NewReader(makeValidWAV(1600)), "kitchen-ear", "turn-1", func(string, any) error { return nil }, EdgeTimings{})
	if err != nil {
		t.Fatalf("Interact error: %v", err)
	}
	if brain.calledWith != "" || intentCalls.Load() != 0 {
		t.Fatalf("expected local hit without brain or intent calls, brain=%q intentCalls=%d", brain.calledWith, intentCalls.Load())
	}
	if !slices.Equal(tts.texts, []string{"It's 10:05 PM."}) {
		t.Fatalf("spoken = %v, want [\"It's 10:05 PM.\"]", tts.texts)
	}
}

func TestFastPath_StrippedPromptSentToIntentAndFallbacks(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name           string
		prompt         string
		intentStatus   int
		wantIntentText string
		wantBrain      bool
		wantReply      string
		wantMetric     string
	}{
		{
			name:           "ha_hit_strips_ariel_period",
			prompt:         "Ariel. Turn on the kitchen lights",
			intentStatus:   http.StatusOK,
			wantIntentText: "Turn on the kitchen lights",
			wantBrain:      false,
			wantReply:      "Turned on the lights.",
			wantMetric:     fastPathHit,
		},
		{
			name:           "tokyo_time_misses_local_and_falls_back",
			prompt:         "Hey Aerial, what time is it in Tokyo?",
			intentStatus:   http.StatusNoContent,
			wantIntentText: "what time is it in Tokyo?",
			wantBrain:      true,
			wantReply:      "From the brain.",
			wantMetric:     fastPathMiss,
		},
		{
			name:           "appointment_day_misses_local_and_falls_back",
			prompt:         "what day is my dentist appointment",
			intentStatus:   http.StatusNoContent,
			wantIntentText: "what day is my dentist appointment",
			wantBrain:      true,
			wantReply:      "From the brain.",
			wantMetric:     fastPathMiss,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var gotText string
			var intentCalls atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				intentCalls.Add(1)
				var body map[string]string
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Errorf("Decode error: %v", err)
				}
				gotText = body["text"]
				if tc.intentStatus == http.StatusOK {
					sseHandler("sentence", `{"text":"Turned on the lights."}`, "done", `{}`)(w, r)
					return
				}
				w.WriteHeader(tc.intentStatus)
			}))
			defer srv.Close()

			reg := prometheus.NewRegistry()
			brain := &streamingBrainStub{}
			fpb := &fastPathBrain{
				inner:   brain,
				fp:      NewDefaultFastPathClient(srv.URL, time.Second),
				metrics: newMetrics(reg),
				nodeID:  "kitchen-ear",
			}
			var chunks []string
			reply, err := fpb.AskStreaming(context.Background(), AskRequest{Prompt: tc.prompt, NodeID: "kitchen-ear", SessionID: "t1"}, nil, func(c BrainAudioChunk) {
				chunks = append(chunks, c.Text)
			})
			if err != nil || reply != tc.wantReply || brain.called != tc.wantBrain || fpb.handled == tc.wantBrain {
				t.Fatalf("err=%v reply=%q brain=%v handled=%v", err, reply, brain.called, fpb.handled)
			}
			if !slices.Equal(chunks, []string{tc.wantReply}) {
				t.Fatalf("chunks=%v, want [%q]", chunks, tc.wantReply)
			}
			if intentCalls.Load() != 1 || gotText != tc.wantIntentText {
				t.Fatalf("intentCalls=%d gotText=%q want=%q", intentCalls.Load(), gotText, tc.wantIntentText)
			}
			if got := fastPathStageCount(t, reg, "kitchen-ear", tc.wantMetric); got != 1 {
				t.Fatalf("%s metric count = %d, want 1", tc.wantMetric, got)
			}
		})
	}
}
