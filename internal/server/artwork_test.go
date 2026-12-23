package server_test

import (
	"context"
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
		name       string
		method     string
		widgetID   string
		query      string
		noHandler  bool
		fetcher    server.WidgetArtworkFetcher
		wantStatus int
		wantCT     string
		wantBody   string
	}{
		{name: "no_handler", method: http.MethodGet, widgetID: "cast-1", query: "entity_id=media_player.one", noHandler: true, wantStatus: http.StatusNotFound},
		{name: "options_preflight", method: http.MethodOptions, widgetID: "cast-1", fetcher: fakeArtworkFetcher{}, wantStatus: http.StatusNoContent},
		{name: "post_not_allowed", method: http.MethodPost, widgetID: "cast-1", fetcher: fakeArtworkFetcher{}, wantStatus: http.StatusMethodNotAllowed},
		{name: "invalid_widget_id", method: http.MethodGet, widgetID: "../bad", query: "entity_id=media_player.one", fetcher: fakeArtworkFetcher{}, wantStatus: http.StatusBadRequest},
		{name: "missing_entity_id", method: http.MethodGet, widgetID: "cast-1", fetcher: fakeArtworkFetcher{}, wantStatus: http.StatusBadRequest},
		{name: "nil_fetcher", method: http.MethodGet, widgetID: "cast-1", query: "entity_id=media_player.one", wantStatus: http.StatusInternalServerError},
		{
			name: "get_success", method: http.MethodGet, widgetID: "cast-1", query: "entity_id=media_player.one&v=a1b2c3d4",
			fetcher: fakeArtworkFetcher{ct: "image/jpeg", body: []byte("imgdata")}, wantStatus: http.StatusOK, wantCT: "image/jpeg", wantBody: "imgdata",
		},
		{
			name: "head_success_empty_body", method: http.MethodHead, widgetID: "cast-1", query: "entity_id=media_player.one",
			fetcher: fakeArtworkFetcher{ct: "image/png", body: []byte("imgdata")}, wantStatus: http.StatusOK, wantCT: "image/png", wantBody: "",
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
				if got := rec.Header().Get("Content-Type"); got != tc.wantCT {
					t.Errorf("Content-Type = %q, want %q", got, tc.wantCT)
				}
				if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
					t.Errorf("X-Content-Type-Options = %q, want nosniff", got)
				}
				if got := rec.Header().Get("Cache-Control"); got != "private, max-age=60" {
					t.Errorf("Cache-Control = %q, want private, max-age=60", got)
				}
				if got := rec.Body.String(); got != tc.wantBody {
					t.Errorf("body = %q, want %q", got, tc.wantBody)
				}
			}
		})
	}
}
