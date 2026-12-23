package provider_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/azylman/mirrormere/internal/provider"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return fn(req)
}

func fixedCastClock() time.Time {
	return time.Date(2026, 12, 22, 17, 20, 0, 0, time.UTC)
}

func newTestCastProvider(t *testing.T, baseURL, token string, devices any, extraOpts ...provider.CastControlOption) *provider.CastControlProvider {
	t.Helper()
	opts := append([]provider.CastControlOption{
		provider.WithCastControlNowFunc(fixedCastClock),
		provider.WithCastControlLogger(slog.New(slog.DiscardHandler)),
		provider.WithCastControlBackoff(10*time.Millisecond, 20*time.Millisecond),
	}, extraOpts...)
	p := provider.NewCastControlProvider(opts...)
	cfg := map[string]any{
		"url":     baseURL,
		"devices": devices,
	}
	initOpts := provider.InitOptions{
		ID:    "cast-main",
		Token: token,
	}
	if err := p.Init(t.Context(), cfg, initOpts); err != nil {
		t.Fatalf("Init failed: %v", err)
	}
	t.Cleanup(func() {
		if err := p.Shutdown(context.Background()); err != nil {
			t.Errorf("Shutdown failed: %v", err)
		}
	})
	return p
}

func TestCastControlProvider_RegistryBuiltin(t *testing.T) {
	t.Parallel()
	reg := provider.NewRegistry()
	p, err := reg.Create("cast-control")
	if err != nil {
		t.Fatalf("expected built-in cast-control provider, got err: %v", err)
	}
	if _, ok := p.(*provider.CastControlProvider); !ok {
		t.Fatalf("expected *CastControlProvider, got %T", p)
	}
}

func TestCastControlProvider_Init(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name    string
		cfg     map[string]any
		opts    provider.InitOptions
		wantErr string
	}{
		{
			name: "valid string and object devices",
			cfg: map[string]any{
				"url":            "http://ha.example:8123/",
				"title":          "Speakers",
				"default_entity": "media_player.office",
				"devices": []any{
					"media_player.living_room",
					map[string]any{"entity_id": "media_player.office", "label": "Office"},
					"media_player.living_room", // duplicate ignored
				},
			},
			opts: provider.InitOptions{ID: "cast-1", Token: "secret"},
		},
		{
			name: "valid string slice devices via endpoint and base_url",
			cfg: map[string]any{
				"base_url": "https://ha.example",
				"devices":  []string{"media_player.kitchen"},
			},
			opts: provider.InitOptions{Token: "secret"},
		},
		{
			name:    "missing url",
			cfg:     map[string]any{"devices": []any{"media_player.one"}},
			opts:    provider.InitOptions{Token: "secret"},
			wantErr: "requires a valid URL",
		},
		{
			name:    "invalid url scheme",
			cfg:     map[string]any{"url": "ftp://ha.example", "devices": []any{"media_player.one"}},
			opts:    provider.InitOptions{Token: "secret"},
			wantErr: "valid http or https URL",
		},
		{
			name:    "missing token",
			cfg:     map[string]any{"url": "http://ha.example", "devices": []any{"media_player.one"}},
			wantErr: "requires a valid access token",
		},
		{
			name:    "missing devices",
			cfg:     map[string]any{"url": "http://ha.example"},
			opts:    provider.InitOptions{Token: "secret"},
			wantErr: "non-empty 'devices' list",
		},
		{
			name:    "empty devices",
			cfg:     map[string]any{"url": "http://ha.example", "devices": []any{}},
			opts:    provider.InitOptions{Token: "secret"},
			wantErr: "non-empty 'devices' list",
		},
		{
			name:    "invalid device entry type",
			cfg:     map[string]any{"url": "http://ha.example", "devices": []any{123}},
			opts:    provider.InitOptions{Token: "secret"},
			wantErr: "strings or objects",
		},
		{
			name:    "non media_player entity",
			cfg:     map[string]any{"url": "http://ha.example", "devices": []any{"light.kitchen"}},
			opts:    provider.InitOptions{Token: "secret"},
			wantErr: "invalid media_player entity_id",
		},
		{
			name:    "invalid media_player object id",
			cfg:     map[string]any{"url": "http://ha.example", "devices": []any{"media_player.Bad-Id"}},
			opts:    provider.InitOptions{Token: "secret"},
			wantErr: "invalid media_player entity_id",
		},
		{
			name: "default_entity not in allowlist",
			cfg: map[string]any{
				"url":            "http://ha.example",
				"default_entity": "media_player.other",
				"devices":        []any{"media_player.kitchen"},
			},
			opts:    provider.InitOptions{Token: "secret"},
			wantErr: "default_entity",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			p := provider.NewCastControlProvider()
			err := p.Init(t.Context(), tc.cfg, tc.opts)
			if (err != nil) != (tc.wantErr != "") {
				t.Fatalf("Init() err = %v, wantErr %q", err, tc.wantErr)
			}
			if tc.wantErr != "" && !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("Init() err = %q, want substring %q", err.Error(), tc.wantErr)
			}
		})
	}
}

func TestCastControlProvider_Fetch(t *testing.T) {
	t.Parallel()
	const tok = "ha-super-secret-token"
	var gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `[
			{"entity_id":"media_player.ignored","state":"playing","attributes":{"media_title":"Secret"}},
			{"entity_id":"media_player.two","state":"idle","attributes":{"friendly_name":"Room Two","entity_picture":"//evil.example/pic.jpg","volume_level":0,"is_volume_muted":false,"supported_features":0}},
			{"entity_id":"media_player.one","state":"playing","attributes":{
				"media_title":"Track One",
				"media_artist":"Artist One",
				"media_album_name":"Album One",
				"app_name":"Spotify",
				"entity_picture":"/api/media_player_proxy/media_player.one?token=secret-pic-token",
				"volume_level":0.65,
				"is_volume_muted":false,
				"media_duration":223.3,
				"media_position":45.0,
				"media_position_updated_at":"2026-12-22T17:19:50Z",
				"supported_features":152499
			}}
		]`)
	}))
	t.Cleanup(srv.Close)

	devices := []any{
		map[string]any{"entity_id": "media_player.one", "label": "Kiosk"},
		"media_player.two",
		"media_player.three",
	}
	p := newTestCastProvider(t, srv.URL, tok, devices, provider.WithCastControlHTTPClient(srv.Client()))
	raw, err := p.Fetch(t.Context())
	if err != nil {
		t.Fatalf("Fetch failed: %v", err)
	}
	snap, ok := raw.(provider.CastControlSnapshot)
	if !ok {
		t.Fatalf("expected CastControlSnapshot, got %T", raw)
	}
	assertCastFetchSnapshot(t, srv.URL, snap, gotAuth, tok)
}

func assertCastFetchSnapshot(t *testing.T, srvURL string, snap provider.CastControlSnapshot, gotAuth, tok string) {
	t.Helper()
	if gotAuth != "Bearer "+tok {
		t.Fatalf("Authorization = %q, want Bearer token", gotAuth)
	}
	if snap.Title != "Cast Control" || snap.LastUpdated != "2026-12-22T17:20:00Z" || len(snap.Devices) != 3 {
		t.Fatalf("unexpected snapshot: %+v", snap)
	}
	assertCastFetchDeviceOne(t, srvURL, snap.Devices[0])
	assertCastFetchDeviceTwo(t, snap.Devices[1])
	assertCastFetchDeviceThree(t, snap.Devices[2])
}

func assertCastFetchDeviceOne(t *testing.T, srvURL string, d1 provider.CastDeviceState) {
	t.Helper()
	if d1.EntityID != "media_player.one" || d1.Label != "Kiosk" || d1.State != "playing" || d1.MediaTitle != "Track One" || d1.MediaAlbum != "Album One" {
		t.Fatalf("unexpected device 1: %+v", d1)
	}
	if !strings.HasPrefix(d1.ArtworkURL, "api/widgets/cast-main/artwork?entity_id=media_player.one&v=") || strings.Contains(d1.ArtworkURL, "secret-pic-token") || strings.Contains(d1.ArtworkURL, srvURL) {
		t.Fatalf("unsafe or malformed artwork_url: %q", d1.ArtworkURL)
	}
}

func assertCastFetchDeviceTwo(t *testing.T, d2 provider.CastDeviceState) {
	t.Helper()
	if d2.EntityID != "media_player.two" || d2.Label != "Room Two" || d2.ArtworkURL != "" {
		t.Fatalf("unexpected device 2 (protocol-relative picture must be rejected): %+v", d2)
	}
	if d2.VolumeLevel == nil || *d2.VolumeLevel != 0 || d2.IsVolumeMuted == nil || *d2.IsVolumeMuted {
		t.Fatalf("expected zero volume_level and false mute preserved on device 2: %+v", d2)
	}
}

func assertCastFetchDeviceThree(t *testing.T, d3 provider.CastDeviceState) {
	t.Helper()
	if d3.EntityID != "media_player.three" || d3.Label != "three" || d3.State != "unavailable" {
		t.Fatalf("unexpected missing device 3: %+v", d3)
	}
	encoded, err := json.Marshal(d3)
	if err != nil {
		t.Fatalf("marshal device 3: %v", err)
	}
	if strings.Contains(string(encoded), "volume_level") || strings.Contains(string(encoded), "artwork_url") {
		t.Fatalf("expected optional fields omitted in JSON, got %s", string(encoded))
	}
}

func TestCastControlProvider_FetchErrors(t *testing.T) {
	t.Parallel()
	uninit := provider.NewCastControlProvider()
	if _, err := uninit.Fetch(t.Context()); !errors.Is(err, provider.ErrUpstreamUnavailable) {
		t.Fatalf("expected ErrUpstreamUnavailable for uninitialized provider, got %v", err)
	}

	tests := []struct {
		name    string
		status  int
		body    string
		wantErr error
	}{
		{"unauthorized", http.StatusUnauthorized, "nope", provider.ErrUpstreamUnauthorized},
		{"server_error", http.StatusInternalServerError, "boom", provider.ErrUpstreamStatus},
		{"bad_json", http.StatusOK, "{invalid", nil},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			t.Cleanup(srv.Close)
			p := newTestCastProvider(t, srv.URL, "tok", []any{"media_player.one"}, provider.WithCastControlHTTPClient(srv.Client()))
			_, err := p.Fetch(t.Context())
			if err == nil {
				t.Fatal("expected error, got nil")
			}
			if tc.wantErr != nil && !errors.Is(err, tc.wantErr) {
				t.Fatalf("got err %v, want %v", err, tc.wantErr)
			}
		})
	}
}

func writeTestWS(ctx context.Context, conn *websocket.Conn, payload string) bool {
	return conn.Write(ctx, websocket.MessageText, []byte(payload)) == nil
}

func handshakeFakeHAWS(ctx context.Context, conn *websocket.Conn) (string, bool) {
	if !writeTestWS(ctx, conn, `{"type":"auth_required"}`) {
		return "", false
	}
	_, authBytes, err := conn.Read(ctx)
	if err != nil {
		return "", false
	}
	var authMsg struct {
		AccessToken string `json:"access_token"`
	}
	if unmarshalErr := json.Unmarshal(authBytes, &authMsg); unmarshalErr != nil {
		return "", false
	}
	if !writeTestWS(ctx, conn, `{"type":"auth_ok"}`) {
		return "", false
	}
	if _, _, err = conn.Read(ctx); err != nil {
		return "", false
	}
	if !writeTestWS(ctx, conn, `{"id":1,"type":"result","success":true}`) {
		return "", false
	}
	return authMsg.AccessToken, true
}

func runFakeHAWSServer(t *testing.T, sessionNum *atomic.Int32, mu *sync.Mutex, authTokens *[]string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/websocket" {
			http.NotFound(w, r)
			return
		}
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer func() {
			if closeErr := conn.CloseNow(); closeErr != nil {
				return
			}
		}()
		n := sessionNum.Add(1)
		ctx := r.Context()
		authTok, ok := handshakeFakeHAWS(ctx, conn)
		if !ok {
			return
		}
		mu.Lock()
		*authTokens = append(*authTokens, authTok)
		mu.Unlock()
		if n == 1 {
			writeTestWS(ctx, conn, `{"type":"event","event":{"event_type":"state_changed","data":{"entity_id":"media_player.other","new_state":{"entity_id":"media_player.other","state":"playing"}}}}`)
			writeTestWS(ctx, conn, `{"type":"event","event":{"event_type":"state_changed","data":{"entity_id":"media_player.one","new_state":{"entity_id":"media_player.one","state":"playing","attributes":{"media_title":"Live Track"}}}}}`)
			if closeErr := conn.Close(websocket.StatusInternalError, "simulated drop"); closeErr != nil {
				return
			}
			return
		}
		if !writeTestWS(ctx, conn, `{"type":"event","event":{"event_type":"state_changed","data":{"entity_id":"media_player.one","new_state":null}}}`) {
			return
		}
		if _, _, err = conn.Read(ctx); err != nil {
			return
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func waitForCastSnapshot(t *testing.T, sink <-chan provider.WidgetPayload, pred func(provider.CastControlSnapshot) bool, desc string) {
	t.Helper()
	timer := time.NewTimer(3 * time.Second)
	defer timer.Stop()
	for {
		select {
		case payload := <-sink:
			snap, ok := payload.Data.(provider.CastControlSnapshot)
			if ok && pred(snap) {
				return
			}
		case <-timer.C:
			t.Fatalf("timeout waiting for snapshot: %s", desc)
		}
	}
}

func TestCastControlProvider_SubscribeLifecycleAndReconnect(t *testing.T) {
	t.Parallel()
	const tok = "ws-secret-token"
	var sessionNum atomic.Int32
	var mu sync.Mutex
	var authTokens []string

	srv := runFakeHAWSServer(t, &sessionNum, &mu, &authTokens)
	p := newTestCastProvider(t, srv.URL, tok, []any{"media_player.one"}, provider.WithCastControlHTTPClient(srv.Client()))
	sink := make(chan provider.WidgetPayload, 16)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() {
		done <- p.Subscribe(ctx, sink)
	}()

	waitForCastSnapshot(t, sink, func(s provider.CastControlSnapshot) bool {
		return s.WSConnected && len(s.Devices) == 1 && s.Devices[0].MediaTitle == "Live Track"
	}, "session 1 live track")
	waitForCastSnapshot(t, sink, func(s provider.CastControlSnapshot) bool {
		return !s.WSConnected
	}, "disconnect transition")
	waitForCastSnapshot(t, sink, func(s provider.CastControlSnapshot) bool {
		return s.WSConnected && len(s.Devices) == 1 && s.Devices[0].State == "unavailable"
	}, "session 2 reconnect and cleared state")

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Subscribe returned unexpected error on cancel: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Subscribe did not exit promptly on cancel")
	}

	mu.Lock()
	defer mu.Unlock()
	if len(authTokens) < 2 || authTokens[0] != tok || authTokens[1] != tok {
		t.Fatalf("expected auth tokens sent across reconnect, got %d tokens", len(authTokens))
	}
}

func TestCastControlProvider_SubscribeAuthInvalidAndBadURL(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer func() {
			if closeErr := conn.CloseNow(); closeErr != nil {
				return
			}
		}()
		if !writeTestWS(r.Context(), conn, `{"type":"auth_required"}`) {
			return
		}
		if _, _, err = conn.Read(r.Context()); err != nil {
			return
		}
		if !writeTestWS(r.Context(), conn, `{"type":"auth_invalid","message":"bad token"}`) {
			return
		}
		if closeErr := conn.Close(websocket.StatusNormalClosure, "bye"); closeErr != nil {
			return
		}
	}))
	t.Cleanup(srv.Close)

	p := newTestCastProvider(t, srv.URL, "bad-tok", []any{"media_player.one"}, provider.WithCastControlHTTPClient(srv.Client()))
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	if err := p.Subscribe(ctx, nil); err != nil {
		t.Fatalf("expected nil on context stop after auth_invalid, got %v", err)
	}

	uninit := provider.NewCastControlProvider()
	if err := uninit.Subscribe(t.Context(), nil); err == nil {
		t.Fatal("expected error for invalid empty baseURL in Subscribe")
	}
}

func TestCastControlProvider_CallServiceWithResponse(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name      string
		domain    string
		service   string
		data      map[string]any
		wantErrIs error
		wantPath  string
		wantSub   string
	}{
		{
			name: "play_pause allowed", domain: "media_player", service: "media_play_pause",
			data: map[string]any{"entity_id": "media_player.one"}, wantPath: "/api/services/media_player/media_play_pause", wantSub: `"entity_id":"media_player.one"`,
		},
		{
			name: "volume_set valid float", domain: "media_player", service: "volume_set",
			data: map[string]any{"entity_id": "media_player.one", "volume_level": 0.5}, wantPath: "/api/services/media_player/volume_set", wantSub: `"volume_level":0.5`,
		},
		{
			name: "volume_set valid int 1", domain: "media_player", service: "volume_set",
			data: map[string]any{"entity_id": "media_player.one", "volume_level": 1}, wantPath: "/api/services/media_player/volume_set",
		},
		{
			name: "wrong domain rejected", domain: "light", service: "turn_on",
			data: map[string]any{"entity_id": "media_player.one"}, wantErrIs: provider.ErrActionValidation,
		},
		{
			name: "disallowed service rejected", domain: "media_player", service: "play_media",
			data: map[string]any{"entity_id": "media_player.one"}, wantErrIs: provider.ErrActionValidation,
		},
		{
			name: "missing entity_id rejected", domain: "media_player", service: "media_play",
			data: map[string]any{}, wantErrIs: provider.ErrActionValidation,
		},
		{
			name: "non-allowlisted entity rejected", domain: "media_player", service: "media_play",
			data: map[string]any{"entity_id": "media_player.other"}, wantErrIs: provider.ErrEntityNotAllowed,
		},
		{
			name: "volume_set missing level rejected", domain: "media_player", service: "volume_set",
			data: map[string]any{"entity_id": "media_player.one"}, wantErrIs: provider.ErrActionValidation,
		},
		{
			name: "volume_set out of range rejected", domain: "media_player", service: "volume_set",
			data: map[string]any{"entity_id": "media_player.one", "volume_level": 1.2}, wantErrIs: provider.ErrActionValidation,
		},
		{
			name: "volume_set NaN rejected", domain: "media_player", service: "volume_set",
			data: map[string]any{"entity_id": "media_player.one", "volume_level": math.NaN()}, wantErrIs: provider.ErrActionValidation,
		},
		{
			name: "upstream 500 error", domain: "media_player", service: "turn_off",
			data: map[string]any{"entity_id": "media_player.one"}, wantErrIs: provider.ErrUpstreamStatus,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var lastPath, lastBody string
			var mu sync.Mutex
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				b, readErr := io.ReadAll(r.Body)
				if readErr != nil {
					http.Error(w, readErr.Error(), http.StatusInternalServerError)
					return
				}
				mu.Lock()
				lastPath, lastBody = r.URL.Path, string(b)
				mu.Unlock()
				if strings.HasSuffix(r.URL.Path, "/turn_off") {
					w.WriteHeader(http.StatusInternalServerError)
					_, _ = io.WriteString(w, "ha error")
					return
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, `[{"entity_id":"media_player.one","state":"paused"}]`)
			}))
			t.Cleanup(srv.Close)

			p := newTestCastProvider(t, srv.URL, "tok", []any{"media_player.one"}, provider.WithCastControlHTTPClient(srv.Client()))
			states, err := p.CallServiceWithResponse(t.Context(), tc.domain, tc.service, tc.data)
			if tc.wantErrIs != nil {
				if !errors.Is(err, tc.wantErrIs) {
					t.Fatalf("err = %v, want %v", err, tc.wantErrIs)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected err: %v", err)
			}
			if len(states) != 1 || states[0].State != "paused" {
				t.Fatalf("unexpected states: %+v", states)
			}
			mu.Lock()
			gotPath, gotBody := lastPath, lastBody
			mu.Unlock()
			if gotPath != tc.wantPath || !strings.Contains(gotBody, tc.wantSub) {
				t.Fatalf("upstream got %s %s, want %s containing %s", gotPath, gotBody, tc.wantPath, tc.wantSub)
			}
		})
	}
}

func TestCastControlProvider_FetchArtwork(t *testing.T) {
	t.Parallel()
	const tok = "ha-art-secret"
	var gotRelAuth, gotExtAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/states":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `[
				{"entity_id":"media_player.rel","state":"playing","attributes":{"entity_picture":"/api/media_player_proxy/rel?token=abc"}},
				{"entity_id":"media_player.ext","state":"playing","attributes":{"entity_picture":"https://cdn.example.com/cover.png"}},
				{"entity_id":"media_player.html","state":"playing","attributes":{"entity_picture":"/api/bad-html"}},
				{"entity_id":"media_player.big","state":"playing","attributes":{"entity_picture":"/api/too-big"}},
				{"entity_id":"media_player.gone","state":"playing","attributes":{"entity_picture":"/api/missing"}},
				{"entity_id":"media_player.redir","state":"playing","attributes":{"entity_picture":"/api/redirect"}},
				{"entity_id":"media_player.empty","state":"idle","attributes":{}}
			]`)
		case "/api/media_player_proxy/rel":
			gotRelAuth = r.Header.Get("Authorization")
			w.Header().Set("Content-Type", "image/jpeg; charset=utf-8")
			_, _ = w.Write([]byte("jpeg-bytes"))
		case "/api/bad-html":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html>nope</html>"))
		case "/api/too-big":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(bytes.Repeat([]byte("a"), 5*1024*1024+1))
		case "/api/missing":
			w.WriteHeader(http.StatusNotFound)
		case "/api/redirect":
			http.Redirect(w, r, "https://evil.example/steal", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	extRT := roundTripFunc(func(req *http.Request) (*http.Response, error) {
		gotExtAuth = req.Header.Get("Authorization")
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": []string{"image/png"}},
			Body:       io.NopCloser(strings.NewReader("png-bytes")),
		}, nil
	})

	devices := []any{
		"media_player.rel", "media_player.ext", "media_player.html",
		"media_player.big", "media_player.gone", "media_player.redir", "media_player.empty",
	}
	haClient := srv.Client()
	haClient.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}
	p := newTestCastProvider(t, srv.URL, tok, devices,
		provider.WithCastControlHTTPClient(haClient),
		provider.WithCastControlArtworkTransport(extRT),
	)
	if _, err := p.Fetch(t.Context()); err != nil {
		t.Fatalf("Fetch failed: %v", err)
	}

	ct, body, err := p.FetchArtwork(t.Context(), "media_player.rel")
	if err != nil || ct != "image/jpeg" || string(body) != "jpeg-bytes" || gotRelAuth != "Bearer "+tok {
		t.Fatalf("relative artwork failed: ct=%q body=%q auth=%q err=%v", ct, string(body), gotRelAuth, err)
	}

	ct, body, err = p.FetchArtwork(t.Context(), "media_player.ext")
	if err != nil || ct != "image/png" || string(body) != "png-bytes" || gotExtAuth != "" {
		t.Fatalf("external artwork failed: ct=%q body=%q auth=%q err=%v", ct, string(body), gotExtAuth, err)
	}

	errCases := []struct {
		entity  string
		wantErr error
	}{
		{"media_player.not_listed", provider.ErrEntityNotAllowed},
		{"media_player.empty", provider.ErrArtworkNotFound},
		{"media_player.gone", provider.ErrArtworkNotFound},
		{"media_player.html", provider.ErrArtworkInvalid},
		{"media_player.big", provider.ErrArtworkInvalid},
		{"media_player.redir", provider.ErrArtworkInvalid},
	}
	for _, tc := range errCases {
		if _, _, err := p.FetchArtwork(t.Context(), tc.entity); !errors.Is(err, tc.wantErr) {
			t.Fatalf("FetchArtwork(%q) err = %v, want %v", tc.entity, err, tc.wantErr)
		}
	}
}

func TestCastControlProvider_ArtworkSSRFGuards(t *testing.T) {
	t.Parallel()
	blockedAddrs := []string{
		"127.0.0.1:443",
		netip.AddrFrom4([4]byte{10, 0, 0, 5}).String() + ":443",
		netip.AddrFrom4([4]byte{192, 168, 1, 1}).String() + ":443",
		"169.254.169.254:443",
		"[::1]:443",
		"0.0.0.0:443",
		"not-a-host-port",
	}
	for _, addr := range blockedAddrs {
		req := httptest.NewRequest(http.MethodGet, "https://example.com/pic.png", http.NoBody)
		if _, err := provider.DialPublicOnlyForTest(req, addr); !errors.Is(err, provider.ErrArtworkBlocked) {
			t.Fatalf("DialPublicOnly(%q) err = %v, want ErrArtworkBlocked", addr, err)
		}
	}

	redirCases := []struct {
		name    string
		url     string
		viaLen  int
		wantErr error
	}{
		{"http downgrade", "http://example.com/a.png", 1, provider.ErrArtworkBlocked},
		{"userinfo present", "https://user:pass@example.com/a.png", 1, provider.ErrArtworkBlocked},
		{"loopback ip", "https://127.0.0.1/a.png", 1, provider.ErrArtworkBlocked},
		{"too many redirects", "https://example.com/a.png", 3, provider.ErrArtworkInvalid},
	}
	for _, tc := range redirCases {
		req := httptest.NewRequest(http.MethodGet, tc.url, http.NoBody)
		via := make([]*http.Request, tc.viaLen)
		if err := provider.CheckExternalArtworkRedirectForTest(req, via); !errors.Is(err, tc.wantErr) {
			t.Fatalf("redirect %s: err = %v, want %v", tc.name, err, tc.wantErr)
		}
	}
}

func TestCastControlProvider_IsPublicAddr(t *testing.T) {
	t.Parallel()
	makeNAT64 := func(v4 [4]byte) netip.Addr {
		return netip.AddrFrom16([16]byte{0x00, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0, v4[0], v4[1], v4[2], v4[3]})
	}
	make6to4 := func(v4 [4]byte) netip.Addr {
		return netip.AddrFrom16([16]byte{0x20, 0x02, v4[0], v4[1], v4[2], v4[3]})
	}
	tests := []struct {
		name string
		addr netip.Addr
		want bool
	}{
		{"invalid", netip.Addr{}, false},
		{"unspecified_v4", netip.AddrFrom4([4]byte{0, 0, 0, 0}), false},
		{"this_network_v4", netip.AddrFrom4([4]byte{0, 1, 2, 3}), false},
		{"loopback_v4", netip.AddrFrom4([4]byte{127, 0, 0, 1}), false},
		{"private_10", netip.AddrFrom4([4]byte{10, 0, 0, 1}), false},
		{"private_172", netip.AddrFrom4([4]byte{172, 16, 0, 1}), false},
		{"private_192", netip.AddrFrom4([4]byte{192, 168, 1, 1}), false},
		{"cgnat_start", netip.AddrFrom4([4]byte{100, 64, 0, 1}), false},
		{"cgnat_end", netip.AddrFrom4([4]byte{100, 127, 255, 254}), false},
		{"cgnat_below_public", netip.AddrFrom4([4]byte{100, 63, 255, 255}), true},
		{"cgnat_above_public", netip.AddrFrom4([4]byte{100, 128, 0, 1}), true},
		{"link_local_v4", netip.AddrFrom4([4]byte{169, 254, 169, 254}), false},
		{"ietf_protocol_192_0_0", netip.AddrFrom4([4]byte{192, 0, 0, 1}), false},
		{"benchmark_198_18", netip.AddrFrom4([4]byte{198, 18, 0, 1}), false},
		{"benchmark_198_19", netip.AddrFrom4([4]byte{198, 19, 255, 254}), false},
		{"reserved_240", netip.AddrFrom4([4]byte{240, 0, 0, 1}), false},
		{"broadcast_255", netip.AddrFrom4([4]byte{255, 255, 255, 255}), false},
		{"public_1_1_1_1", netip.AddrFrom4([4]byte{1, 1, 1, 1}), true},
		{"public_8_8_8_8", netip.AddrFrom4([4]byte{8, 8, 8, 8}), true},
		{"public_93_184_216_34", netip.AddrFrom4([4]byte{93, 184, 216, 34}), true},
		{"loopback_v6", netip.IPv6Loopback(), false},
		{"ula_v6", netip.MustParseAddr("fd00::1"), false},
		{"link_local_v6", netip.MustParseAddr("fe80::1"), false},
		{"nat64_local_use", netip.MustParseAddr("64:ff9b:1::1"), false},
		{"nat64_loopback", makeNAT64([4]byte{127, 0, 0, 1}), false},
		{"nat64_cgnat", makeNAT64([4]byte{100, 64, 0, 10}), false},
		{"nat64_public", makeNAT64([4]byte{8, 8, 8, 8}), true},
		{"sixtofour_private", make6to4([4]byte{10, 0, 0, 1}), false},
		{"sixtofour_cgnat", make6to4([4]byte{100, 64, 0, 1}), false},
		{"sixtofour_public", make6to4([4]byte{8, 8, 8, 8}), true},
		{"public_v6", netip.MustParseAddr("2606:2800:220:1:248:1893:25c8:1946"), true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if got := provider.IsPublicAddrForTest(tc.addr); got != tc.want {
				t.Fatalf("isPublicAddr(%v) = %v, want %v", tc.addr, got, tc.want)
			}
		})
	}
}
