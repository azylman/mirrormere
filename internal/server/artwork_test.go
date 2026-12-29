package server_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/azylman/mirrormere/internal/provider"
	"github.com/azylman/mirrormere/internal/server"
)

type fakeArtworkFetcher struct {
	ct   string
	body []byte
	err  error
}

func (f fakeArtworkFetcher) FetchWidgetArtwork(_ context.Context, _, _ string) (string, []byte, error) {
	return f.ct, f.body, f.err
}

func TestWidgetArtwork_Handler(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name             string
		method           string
		widgetID         string
		query            string
		noHandler        bool
		fetcher          server.WidgetArtworkFetcher
		wantStatus       int
		wantCT           string
		wantCacheControl string
		wantBody         string
	}{
		{name: "no_handler", method: http.MethodGet, widgetID: "cast-1", query: "entity_id=media_player.one", noHandler: true, wantStatus: http.StatusNotFound},
		{name: "options_preflight", method: http.MethodOptions, widgetID: "cast-1", fetcher: fakeArtworkFetcher{}, wantStatus: http.StatusNoContent},
		{name: "post_not_allowed", method: http.MethodPost, widgetID: "cast-1", fetcher: fakeArtworkFetcher{}, wantStatus: http.StatusMethodNotAllowed},
		{name: "invalid_widget_id", method: http.MethodGet, widgetID: "../bad", query: "entity_id=media_player.one", fetcher: fakeArtworkFetcher{}, wantStatus: http.StatusBadRequest},
		{name: "missing_entity_id", method: http.MethodGet, widgetID: "cast-1", fetcher: fakeArtworkFetcher{}, wantStatus: http.StatusBadRequest},
		{name: "nil_fetcher", method: http.MethodGet, widgetID: "cast-1", query: "entity_id=media_player.one", wantStatus: http.StatusInternalServerError},
		{
			name: "get_success", method: http.MethodGet, widgetID: "cast-1", query: "entity_id=media_player.one&v=a1b2c3d4",
			fetcher: fakeArtworkFetcher{ct: "image/jpeg", body: []byte("imgdata")}, wantStatus: http.StatusOK, wantCT: "image/jpeg",
			wantCacheControl: "private, max-age=3600, immutable", wantBody: "imgdata",
		},
		{
			name: "head_success_empty_body", method: http.MethodHead, widgetID: "cast-1", query: "entity_id=media_player.one",
			fetcher: fakeArtworkFetcher{ct: "image/png", body: []byte("imgdata")}, wantStatus: http.StatusOK, wantCT: "image/png",
			wantCacheControl: "private, max-age=60", wantBody: "",
		},
		{
			name: "entity_not_allowed_403", method: http.MethodGet, widgetID: "cast-1", query: "entity_id=media_player.bad",
			fetcher: fakeArtworkFetcher{err: fmt.Errorf("%w: media_player.bad", provider.ErrEntityNotAllowed)}, wantStatus: http.StatusForbidden,
		},
		{
			name: "artwork_not_found_404", method: http.MethodGet, widgetID: "cast-1", query: "entity_id=media_player.one",
			fetcher: fakeArtworkFetcher{err: provider.ErrArtworkNotFound}, wantStatus: http.StatusNotFound,
		},
		{
			name: "widget_not_found_404", method: http.MethodGet, widgetID: "cast-1", query: "entity_id=media_player.one",
			fetcher: fakeArtworkFetcher{err: provider.ErrWidgetNotFound}, wantStatus: http.StatusNotFound,
		},
		{
			name: "validation_error_400", method: http.MethodGet, widgetID: "cast-1", query: "entity_id=media_player.one",
			fetcher: fakeArtworkFetcher{err: provider.ErrActionValidation}, wantStatus: http.StatusBadRequest,
		},
		{
			name: "blocked_error_403", method: http.MethodGet, widgetID: "cast-1", query: "entity_id=media_player.one",
			fetcher: fakeArtworkFetcher{err: provider.ErrArtworkBlocked}, wantStatus: http.StatusForbidden,
		},
		{
			name: "invalid_upstream_502", method: http.MethodGet, widgetID: "cast-1", query: "entity_id=media_player.one",
			fetcher: fakeArtworkFetcher{err: provider.ErrArtworkInvalid}, wantStatus: http.StatusBadGateway,
		},
		{
			name: "unknown_error_502", method: http.MethodGet, widgetID: "cast-1", query: "entity_id=media_player.one",
			fetcher: fakeArtworkFetcher{err: errors.New("boom")}, wantStatus: http.StatusBadGateway,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var cfg server.Config
			if !tc.noHandler {
				cfg.WidgetArtworkHandler = server.NewDefaultWidgetArtworkHandler(tc.fetcher)
			}
			srv := server.New(cfg)
			target := "/api/widgets/" + url.PathEscape(tc.widgetID) + "/artwork"
			if tc.query != "" {
				target += "?" + tc.query
			}
			req := httptest.NewRequest(tc.method, target, http.NoBody)
			rec := httptest.NewRecorder()
			srv.Routes().ServeHTTP(rec, req)

			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d (%s)", rec.Code, tc.wantStatus, rec.Body.String())
			}
			if tc.wantStatus == http.StatusOK {
				assertArtworkOK(t, rec, tc.wantCT, tc.wantCacheControl, tc.wantBody)
			}
		})
	}
}

func assertArtworkOK(t *testing.T, rec *httptest.ResponseRecorder, wantCT, wantCacheControl, wantBody string) {
	t.Helper()
	if got := rec.Header().Get("Content-Type"); got != wantCT {
		t.Errorf("Content-Type = %q, want %q", got, wantCT)
	}
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("X-Content-Type-Options = %q, want nosniff", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != wantCacheControl {
		t.Errorf("Cache-Control = %q, want %q", got, wantCacheControl)
	}
	if got := rec.Header().Get("ETag"); got == "" || got[0] != '"' || got[len(got)-1] != '"' {
		t.Errorf("ETag = %q, want non-empty quoted ETag", got)
	}
	if got := rec.Body.String(); got != wantBody {
		t.Errorf("body = %q, want %q", got, wantBody)
	}
}

func TestWidgetArtwork_CachingAndETag(t *testing.T) {
	t.Parallel()
	body := []byte("artwork-payload")
	sum := sha256.Sum256(body)
	wantETag := `"` + hex.EncodeToString(sum[:16]) + `"`

	srv := server.New(server.Config{
		WidgetArtworkHandler: server.NewDefaultWidgetArtworkHandler(fakeArtworkFetcher{
			ct:   "image/webp",
			body: body,
		}),
	})
	handler := srv.Routes()

	tests := []struct {
		name             string
		method           string
		query            string
		ifNoneMatch      string
		wantStatus       int
		wantCacheControl string
		wantBody         string
	}{
		{
			name:             "versioned_immutable",
			method:           http.MethodGet,
			query:            "entity_id=media_player.one&v=52c16f4d",
			wantStatus:       http.StatusOK,
			wantCacheControl: "private, max-age=3600, immutable",
			wantBody:         string(body),
		},
		{
			name:             "unversioned_short_cache",
			method:           http.MethodGet,
			query:            "entity_id=media_player.one",
			wantStatus:       http.StatusOK,
			wantCacheControl: "private, max-age=60",
			wantBody:         string(body),
		},
		{
			name:             "whitespace_version_short_cache",
			method:           http.MethodGet,
			query:            "entity_id=media_player.one&v=%20%20",
			wantStatus:       http.StatusOK,
			wantCacheControl: "private, max-age=60",
			wantBody:         string(body),
		},
		{
			name:             "if_none_match_exact_304",
			method:           http.MethodGet,
			query:            "entity_id=media_player.one&v=52c16f4d",
			ifNoneMatch:      wantETag,
			wantStatus:       http.StatusNotModified,
			wantCacheControl: "private, max-age=3600, immutable",
		},
		{
			name:             "if_none_match_weak_list_304",
			method:           http.MethodGet,
			query:            "entity_id=media_player.one&v=52c16f4d",
			ifNoneMatch:      `"other", W/` + wantETag,
			wantStatus:       http.StatusNotModified,
			wantCacheControl: "private, max-age=3600, immutable",
		},
		{
			name:             "if_none_match_wildcard_304",
			method:           http.MethodGet,
			query:            "entity_id=media_player.one",
			ifNoneMatch:      "*",
			wantStatus:       http.StatusNotModified,
			wantCacheControl: "private, max-age=60",
		},
		{
			name:             "if_none_match_head_304",
			method:           http.MethodHead,
			query:            "entity_id=media_player.one&v=52c16f4d",
			ifNoneMatch:      wantETag,
			wantStatus:       http.StatusNotModified,
			wantCacheControl: "private, max-age=3600, immutable",
		},
		{
			name:             "if_none_match_mismatch_200",
			method:           http.MethodGet,
			query:            "entity_id=media_player.one&v=52c16f4d",
			ifNoneMatch:      `"stale"`,
			wantStatus:       http.StatusOK,
			wantCacheControl: "private, max-age=3600, immutable",
			wantBody:         string(body),
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			req := httptest.NewRequest(tc.method, "/api/widgets/cast-1/artwork?"+tc.query, http.NoBody)
			if tc.ifNoneMatch != "" {
				req.Header.Set("If-None-Match", tc.ifNoneMatch)
			}
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)

			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d (%s)", rec.Code, tc.wantStatus, rec.Body.String())
			}
			if got := rec.Header().Get("Cache-Control"); got != tc.wantCacheControl {
				t.Errorf("Cache-Control = %q, want %q", got, tc.wantCacheControl)
			}
			if got := rec.Header().Get("ETag"); got != wantETag {
				t.Errorf("ETag = %q, want %q", got, wantETag)
			}
			if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
				t.Errorf("X-Content-Type-Options = %q, want nosniff", got)
			}
			if got := rec.Body.String(); got != tc.wantBody {
				t.Errorf("body = %q, want %q", got, tc.wantBody)
			}
		})
	}
}
