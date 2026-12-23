package server_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/server"
)

func writeOTATestBody(t *testing.T, w http.ResponseWriter, body string) {
	t.Helper()
	if _, err := w.Write([]byte(body)); err != nil {
		t.Errorf("write test body: %v", err)
	}
}

func newOTAServer(h server.EmberOTAHandler) *server.Server {
	return server.New(server.Config{EmberOTAHandler: h})
}

func TestEmberOTA_DisabledAndMethodGuards(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name       string
		handler    server.EmberOTAHandler
		method     string
		path       string
		wantStatus int
	}{
		{"nil_provider_latest", server.NewDefaultEmberOTAHandler(nil), http.MethodGet, "/ember/latest.json", http.StatusNotFound},
		{"nil_provider_apk", server.NewDefaultEmberOTAHandler(nil), http.MethodGet, "/ember/ember.apk", http.StatusNotFound},
		{"nil_config_latest", server.NewDefaultEmberOTAHandler(func() *config.EmberOTAConfig { return nil }), http.MethodGet, "/ember/latest.json", http.StatusNotFound},
		{"disabled_latest", server.NewDefaultEmberOTAHandler(func() *config.EmberOTAConfig {
			return &config.EmberOTAConfig{Enabled: new(false), ManifestURL: "https://example.com/latest.json"}
		}), http.MethodGet, "/ember/latest.json", http.StatusNotFound},
		{"disabled_apk", server.NewDefaultEmberOTAHandler(func() *config.EmberOTAConfig {
			return &config.EmberOTAConfig{Enabled: new(false), ManifestURL: "https://example.com/latest.json"}
		}), http.MethodGet, "/ember/ember.apk", http.StatusNotFound},
		{"options_latest", server.NewDefaultEmberOTAHandler(nil), http.MethodOptions, "/ember/latest.json", http.StatusNoContent},
		{"options_apk", server.NewDefaultEmberOTAHandler(nil), http.MethodOptions, "/ember/ember.apk", http.StatusNoContent},
		{"post_latest_405", server.NewDefaultEmberOTAHandler(nil), http.MethodPost, "/ember/latest.json", http.StatusMethodNotAllowed},
		{"post_apk_405", server.NewDefaultEmberOTAHandler(nil), http.MethodPost, "/ember/ember.apk", http.StatusMethodNotAllowed},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			rec := doServerReq(newOTAServer(tc.handler), tc.method, tc.path)
			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d (%s)", rec.Code, tc.wantStatus, rec.Body.String())
			}
		})
	}
}

func TestEmberOTA_LatestJSONAndCaching(t *testing.T) {
	t.Parallel()
	var hits atomic.Int32
	const apkURL = "https://releases.example.com/ember-v42.apk"

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		n := hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		writeOTATestBody(t, w, fmt.Sprintf(`{"version_code":%d,"version_name":"1.0.%d","sha256":"abc123","apk_url":%q}`, 40+n, n, apkURL))
	}))
	t.Cleanup(upstream.Close)

	now := time.Date(2026, 12, 23, 8, 0, 0, 0, time.UTC)
	manifestURL := upstream.URL + "/latest.json"
	h := server.NewDefaultEmberOTAHandler(
		func() *config.EmberOTAConfig {
			return &config.EmberOTAConfig{
				Enabled:              new(true),
				ManifestURL:          manifestURL,
				CheckIntervalSeconds: new(60),
			}
		},
	)
	h.SetEmberOTAClientsForTest(upstream.Client(), nil)
	h.SetEmberOTAClockForTest(func() time.Time { return now })
	srv := newOTAServer(h)

	rec := doServerReq(srv, http.MethodGet, "/ember/latest.json")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", rec.Header().Get("Cache-Control"))
	}
	var got server.EmberOTAManifestResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if got.VersionCode != 41 || got.VersionName != "1.0.1" || got.SHA256 != "abc123" || got.APKURL != "/ember/ember.apk" {
		t.Fatalf("unexpected manifest: %+v", got)
	}

	// HEAD returns 200 with empty body and uses cache.
	headRec := doServerReq(srv, http.MethodHead, "/ember/latest.json")
	if headRec.Code != http.StatusOK || headRec.Body.Len() != 0 {
		t.Fatalf("HEAD got code=%d len=%d, want 200 len=0", headRec.Code, headRec.Body.Len())
	}
	if hits.Load() != 1 {
		t.Fatalf("expected cache hit, got %d upstream fetches", hits.Load())
	}

	// Advance past TTL -> refetches.
	now = now.Add(61 * time.Second)
	rec2 := doServerReq(srv, http.MethodGet, "/ember/latest.json")
	if rec2.Code != http.StatusOK || hits.Load() != 2 {
		t.Fatalf("status after TTL = %d hits=%d, want 200 hits=2", rec2.Code, hits.Load())
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal 2: %v", err)
	}
	if got.VersionCode != 42 {
		t.Fatalf("version_code = %d, want 42", got.VersionCode)
	}

	// Changing manifest_url invalidates cache immediately even inside TTL.
	manifestURL = upstream.URL + "/latest-alt.json"
	rec3 := doServerReq(srv, http.MethodGet, "/ember/latest.json")
	if rec3.Code != http.StatusOK || hits.Load() != 3 {
		t.Fatalf("expected refetch on url change, code=%d hits=%d", rec3.Code, hits.Load())
	}
}

func TestEmberOTA_ConcurrentManifestFetchesDoNotSerialize(t *testing.T) {
	t.Parallel()
	entered := make(chan struct{}, 2)
	release := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		entered <- struct{}{}
		<-release
		w.Header().Set("Content-Type", "application/json")
		writeOTATestBody(t, w, `{"version_code":7,"version_name":"1.0.7","sha256":"fff","apk_url":"https://releases.example.com/ember.apk"}`)
	}))
	t.Cleanup(upstream.Close)

	h := server.NewDefaultEmberOTAHandler(
		func() *config.EmberOTAConfig {
			return &config.EmberOTAConfig{
				Enabled:              new(true),
				ManifestURL:          upstream.URL + "/latest.json",
				CheckIntervalSeconds: new(0),
			}
		},
	)
	h.SetEmberOTAClientsForTest(upstream.Client(), nil)
	srv := newOTAServer(h)

	var wg sync.WaitGroup
	codes := make([]int, 2)
	for i := range 2 {
		wg.Go(func() {
			codes[i] = doServerReq(srv, http.MethodGet, "/ember/latest.json").Code
		})
	}

	// Both requests must enter upstream concurrently; holding h.mu across fetch would deadlock here.
	for range 2 {
		select {
		case <-entered:
		case <-time.After(3 * time.Second):
			close(release)
			t.Fatal("timed out waiting for concurrent upstream manifest fetches")
		}
	}
	close(release)
	wg.Wait()
	if codes[0] != http.StatusOK || codes[1] != http.StatusOK {
		t.Fatalf("expected both concurrent fetches to return 200, got %v", codes)
	}
}

func TestEmberOTA_ManifestErrors(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		status int
		body   string
	}{
		{"upstream_500", http.StatusInternalServerError, "oops"},
		{"invalid_json", http.StatusOK, "{not-json"},
		{"zero_version", http.StatusOK, `{"version_code":0,"apk_url":"https://example.com/a.apk"}`},
		{"http_apk_url", http.StatusOK, `{"version_code":1,"apk_url":"http://example.com/a.apk"}`},
		{"empty_apk_url", http.StatusOK, `{"version_code":1,"apk_url":""}`},
		{"userinfo_apk_url", http.StatusOK, `{"version_code":1,"apk_url":"https://user:pass@example.com/a.apk"}`},
		{"padded_apk_url", http.StatusOK, `{"version_code":1,"apk_url":" https://example.com/a.apk "}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.status)
				writeOTATestBody(t, w, tc.body)
			}))
			t.Cleanup(upstream.Close)

			h := server.NewDefaultEmberOTAHandler(
				func() *config.EmberOTAConfig {
					return &config.EmberOTAConfig{Enabled: new(true), ManifestURL: upstream.URL}
				},
			)
			h.SetEmberOTAClientsForTest(upstream.Client(), nil)
			srv := newOTAServer(h)
			if rec := doServerReq(srv, http.MethodGet, "/ember/latest.json"); rec.Code != http.StatusBadGateway {
				t.Fatalf("latest status = %d, want 502 (%s)", rec.Code, rec.Body.String())
			}
			if rec := doServerReq(srv, http.MethodGet, "/ember/ember.apk"); rec.Code != http.StatusBadGateway {
				t.Fatalf("apk status = %d, want 502 (%s)", rec.Code, rec.Body.String())
			}
		})
	}

	t.Run("invalid_manifest_url_bad_gateway", func(t *testing.T) {
		t.Parallel()
		srv := newOTAServer(server.NewDefaultEmberOTAHandler(
			func() *config.EmberOTAConfig {
				return &config.EmberOTAConfig{Enabled: new(true), ManifestURL: "://bad-url"}
			},
		))
		if rec := doServerReq(srv, http.MethodGet, "/ember/latest.json"); rec.Code != http.StatusBadGateway {
			t.Fatalf("expected 502, got %d", rec.Code)
		}
	})
}

const testAPKPayload = "PK\x03\x04fake-ember-apk-bytes"

func newTestAPKUpstream(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ember.apk":
			w.Header().Set("Content-Type", "application/octet-stream")
			writeOTATestBody(t, w, testAPKPayload)
		case "/redirect-ok":
			http.Redirect(w, r, "/ember.apk", http.StatusFound)
		case "/redirect-http":
			http.Redirect(w, r, "http://insecure.example.com/ember.apk", http.StatusFound)
		case "/redirect-loop":
			http.Redirect(w, r, "/redirect-loop", http.StatusFound)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func newTestOTAServerForAPK(t *testing.T, apkServer *httptest.Server, apkPath string, maxBytes int64) *server.Server {
	t.Helper()
	manifestSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		writeOTATestBody(t, w, fmt.Sprintf(`{"version_code":5,"version_name":"1.2.0","sha256":"deadbeef","apk_url":%q}`, apkServer.URL+apkPath))
	}))
	t.Cleanup(manifestSrv.Close)
	h := server.NewDefaultEmberOTAHandler(func() *config.EmberOTAConfig {
		return &config.EmberOTAConfig{Enabled: new(true), ManifestURL: manifestSrv.URL}
	})
	h.SetEmberOTAClientsForTest(manifestSrv.Client(), apkServer.Client())
	if maxBytes > 0 {
		h.SetEmberOTAMaxAPKBytesForTest(maxBytes)
	}
	return newOTAServer(h)
}

func TestEmberOTA_StreamAPK(t *testing.T) {
	t.Parallel()
	apkServer := newTestAPKUpstream(t)

	t.Run("streams_apk_with_headers", func(t *testing.T) {
		t.Parallel()
		srv := newTestOTAServerForAPK(t, apkServer, "/ember.apk", 0)
		// Query param attempting SSRF must be ignored; handler only uses manifest apk_url.
		rec := doServerReq(srv, http.MethodGet, "/ember/ember.apk?url=http://169.254.169.254/latest")
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("Content-Type"); got != "application/vnd.android.package-archive" {
			t.Errorf("Content-Type = %q", got)
		}
		if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
			t.Errorf("X-Content-Type-Options = %q", got)
		}
		if got := rec.Header().Get("Cache-Control"); got != "no-store" {
			t.Errorf("Cache-Control = %q", got)
		}
		if rec.Body.String() != testAPKPayload {
			t.Fatalf("body = %q, want %q", rec.Body.String(), testAPKPayload)
		}
	})

	t.Run("head_apk", func(t *testing.T) {
		t.Parallel()
		rec := doServerReq(newTestOTAServerForAPK(t, apkServer, "/ember.apk", 0), http.MethodHead, "/ember/ember.apk")
		if rec.Code != http.StatusOK || rec.Body.Len() != 0 {
			t.Fatalf("HEAD got code=%d len=%d", rec.Code, rec.Body.Len())
		}
	})
}

func TestEmberOTA_APKRedirectsAndLimits(t *testing.T) {
	t.Parallel()
	apkServer := newTestAPKUpstream(t)
	cases := []struct {
		name       string
		path       string
		maxBytes   int64
		wantStatus int
		wantSub    string
	}{
		{"follows_https_redirect", "/redirect-ok", 0, http.StatusOK, testAPKPayload},
		{"blocks_https_to_http_redirect", "/redirect-http", 0, http.StatusBadGateway, ""},
		{"caps_redirect_count", "/redirect-loop", 0, http.StatusBadGateway, ""},
		{"rejects_upstream_non_200", "/error", 0, http.StatusBadGateway, ""},
		{"rejects_oversized_apk", "/ember.apk", 4, http.StatusBadGateway, "exceeds size limit"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			rec := doServerReq(newTestOTAServerForAPK(t, apkServer, tc.path, tc.maxBytes), http.MethodGet, "/ember/ember.apk")
			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d (%s)", rec.Code, tc.wantStatus, rec.Body.String())
			}
			if tc.wantSub != "" && !strings.Contains(rec.Body.String(), tc.wantSub) {
				t.Fatalf("body = %q, want substring %q", rec.Body.String(), tc.wantSub)
			}
		})
	}

	t.Run("aborts_unknown_length_oversized_stream", func(t *testing.T) {
		t.Parallel()
		chunkedSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusOK)
			flusher, _ := w.(http.Flusher)
			writeOTATestBody(t, w, "1234567890")
			if flusher != nil {
				flusher.Flush()
			}
		}))
		t.Cleanup(chunkedSrv.Close)
		proxySrv := httptest.NewServer(newTestOTAServerForAPK(t, chunkedSrv, "/chunked.apk", 5).Routes())
		t.Cleanup(proxySrv.Close)

		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, proxySrv.URL+"/ember/ember.apk", http.NoBody)
		if err != nil {
			t.Fatalf("build request: %v", err)
		}
		resp, doErr := proxySrv.Client().Do(req)
		if doErr != nil {
			// Expected: http.ErrAbortHandler closed the connection before headers flushed.
			return
		}
		defer func() {
			if closeErr := resp.Body.Close(); closeErr != nil {
				t.Errorf("close body: %v", closeErr)
			}
		}()
		_, readErr := io.ReadAll(resp.Body)
		if readErr == nil {
			t.Fatal("expected aborted stream error for oversized unknown-length apk, got nil")
		}
	})
}
