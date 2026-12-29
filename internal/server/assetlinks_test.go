package server_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/azylman/mirrormere/internal/config"
	"github.com/azylman/mirrormere/internal/server"
)

const (
	testEmberCertFingerprint      = "eb:d9:92:22:03:4e:eb:34:2b:3b:5f:9a:5f:c9:e8:f8:01:12:2e:df:f9:ae:ec:60:22:a2:43:d7:13:c1:1a:8d"
	testEmberCertFingerprintUpper = "EB:D9:92:22:03:4E:EB:34:2B:3B:5F:9A:5F:C9:E8:F8:01:12:2E:DF:F9:AE:EC:60:22:A2:43:D7:13:C1:1A:8D"
)

func TestAssetLinks_DisabledReturns404(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name        string
		nilProvider bool
		cfg         *config.EmberTWAConfig
	}{
		{name: "nil provider", nilProvider: true},
		{name: "nil config", cfg: nil},
		{name: "empty fingerprints", cfg: &config.EmberTWAConfig{}},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var provider func() *config.EmberTWAConfig
			if !tc.nilProvider {
				cfg := tc.cfg
				provider = func() *config.EmberTWAConfig { return cfg }
			}
			h := server.NewDefaultAssetLinksHandler(provider)
			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, "/.well-known/assetlinks.json", http.NoBody)
			h.GetAssetLinks(rec, req)
			if rec.Code != http.StatusNotFound {
				t.Fatalf("status = %d, want %d", rec.Code, http.StatusNotFound)
			}
		})
	}
}

func TestAssetLinks_GetAndHeadEnabled(t *testing.T) {
	t.Parallel()

	cfg := &config.EmberTWAConfig{
		SHA256CertFingerprints: []string{testEmberCertFingerprint},
	}
	h := server.NewDefaultAssetLinksHandler(func() *config.EmberTWAConfig { return cfg })

	t.Run("GET returns normalized statement", func(t *testing.T) {
		t.Parallel()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/.well-known/assetlinks.json", http.NoBody)
		h.GetAssetLinks(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
		}
		if !strings.Contains(rec.Header().Get("Content-Type"), "application/json") {
			t.Fatalf("Content-Type = %q, want application/json", rec.Header().Get("Content-Type"))
		}
		if got := rec.Header().Get("Cache-Control"); got != "public, max-age=300" {
			t.Fatalf("Cache-Control = %q, want %q", got, "public, max-age=300")
		}

		var got []server.AssetLinkStatement
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatalf("unmarshal body: %v", err)
		}
		if len(got) != 1 {
			t.Fatalf("len(statements) = %d, want 1", len(got))
		}
		stmt := got[0]
		if len(stmt.Relation) != 1 || stmt.Relation[0] != "delegate_permission/common.handle_all_urls" {
			t.Fatalf("relation = %v, want [delegate_permission/common.handle_all_urls]", stmt.Relation)
		}
		if stmt.Target.Namespace != "android_app" {
			t.Fatalf("namespace = %q, want android_app", stmt.Target.Namespace)
		}
		if stmt.Target.PackageName != "ventures.brock.ember" {
			t.Fatalf("package_name = %q, want ventures.brock.ember", stmt.Target.PackageName)
		}
		if len(stmt.Target.SHA256CertFingerprints) != 1 || stmt.Target.SHA256CertFingerprints[0] != testEmberCertFingerprintUpper {
			t.Fatalf("fingerprints = %v, want [%s]", stmt.Target.SHA256CertFingerprints, testEmberCertFingerprintUpper)
		}
	})

	t.Run("HEAD returns headers with empty body", func(t *testing.T) {
		t.Parallel()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodHead, "/.well-known/assetlinks.json", http.NoBody)
		h.GetAssetLinks(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
		}
		if got := rec.Header().Get("Content-Type"); got != "application/json" {
			t.Fatalf("Content-Type = %q, want %q", got, "application/json")
		}
		if got := rec.Header().Get("Cache-Control"); got != "public, max-age=300" {
			t.Fatalf("Cache-Control = %q, want %q", got, "public, max-age=300")
		}
		if rec.Body.Len() != 0 {
			t.Fatalf("HEAD body len = %d, want 0", rec.Body.Len())
		}
	})
}

func TestAssetLinks_MethodNotAllowed(t *testing.T) {
	t.Parallel()

	h := server.NewDefaultAssetLinksHandler(func() *config.EmberTWAConfig {
		return &config.EmberTWAConfig{SHA256CertFingerprints: []string{testEmberCertFingerprintUpper}}
	})
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/.well-known/assetlinks.json", http.NoBody)
	h.GetAssetLinks(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusMethodNotAllowed)
	}
}
